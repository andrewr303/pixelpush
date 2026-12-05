#!/usr/bin/env node
// Pixelpush Local CLI Agent Bridge
// Loopback-only HTTP + SSE daemon (127.0.0.1:58932) that connects the Pixelpush
// Chrome extension to locally installed CLI agents (Claude Code, Codex, OpenCode,
// AndrewCode, Pi, Cursor Agent, Gemini, or custom binaries).
//
// Zero external dependencies — Node.js >=22 built-ins only.
import { randomBytes, randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { discoverAgents, runCliAgent } from "./agents.mjs"
import { captureJobDiff, inspectRepo, revertJob, snapshotWorkingTree } from "./git-diff.mjs"
import { buildEditPrompt, buildSystemPrompt } from "./prompt.mjs"

const VERSION = "1.0.0"
const DEFAULT_PORT = 58932
const MAX_BODY_BYTES = 2 * 1024 * 1024 // 2 MiB
const MAX_HISTORY = 40

function isAllowedOrigin(origin) {
  if (!origin) return true // Non-browser local clients & extension service workers
  return (
    origin.startsWith("chrome-extension://") ||
    origin.startsWith("moz-extension://") ||
    /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(origin)
  )
}

function isAllowedHost(hostHeader) {
  if (!hostHeader) return true
  const cleaned = String(hostHeader).trim().toLowerCase()
  return /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(cleaned)
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin)
    res.setHeader("Vary", "Origin")
  }
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type")
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = []
    let total = 0
    req.on("data", (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        rejectBody(Object.assign(new Error("Request body too large."), { statusCode: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim()
      if (!raw) {
        resolveBody({})
        return
      }
      try {
        resolveBody(JSON.parse(raw))
      } catch {
        rejectBody(Object.assign(new Error("Invalid JSON body."), { statusCode: 400 }))
      }
    })
    req.on("error", rejectBody)
  })
}

function buildLegacyAiPrompt(job) {
  const parts = []
  if (job?.input?.system) parts.push(String(job.input.system))
  parts.push(`Task kind: ${job?.kind || "completion"}`)
  if (job?.pack) parts.push(`Context pack JSON:\n${JSON.stringify(job.pack)}`)
  if (job?.input) {
    const rest = { ...job.input }
    delete rest.system
    if (Object.keys(rest).length) parts.push(`Input JSON:\n${JSON.stringify(rest)}`)
  }
  parts.push("Respond ONLY with a valid JSON object matching the expected schema for this task.")
  return parts.join("\n\n")
}

function sanitizeJobPublic(job) {
  return {
    id: job.id,
    status: job.status,
    agent: job.agent,
    model: job.model || null,
    mode: job.mode,
    cwd: job.cwd,
    pageUrl: job.pageUrl || null,
    frame: job.frame || null,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    durationMs: job.finishedAt && job.startedAt ? job.finishedAt - job.startedAt : null,
    promptPreview: job.promptPreview,
    steps: job.steps.slice(-40),
    output: job.output.slice(-24_000),
    summary: job.summary,
    error: job.error || null,
    filesChanged: job.filesChanged,
    diffs: job.diffs,
    canRevert: Boolean(job.revertPlan && !job.reverted),
    reverted: Boolean(job.reverted)
  }
}

export function createBridgeServer(options = {}) {
  const host = "127.0.0.1"
  const requestedPort = Number.isInteger(options.port) ? options.port : DEFAULT_PORT
  const defaultCwd = resolve(String(options.cwd || process.cwd()))
  const token = options.token || randomBytes(24).toString("hex")
  const runner = options.runCliAgent || runCliAgent
  const agentDiscovery = options.discoverAgents || discoverAgents

  const jobs = new Map()
  const jobOrder = []
  const cwdChains = new Map()
  const sseSubscribers = new Map() // jobId -> Set<res>
  let activePort = requestedPort

  function emitJobEvent(jobId, eventName, payload) {
    const subs = sseSubscribers.get(jobId)
    if (!subs || subs.size === 0) return
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
    for (const res of subs) {
      try { res.write(frame) } catch {}
    }
  }

  function closeJobStreams(jobId) {
    const subs = sseSubscribers.get(jobId)
    if (!subs) return
    for (const res of subs) {
      try { res.end() } catch {}
    }
    sseSubscribers.delete(jobId)
  }

  function enqueueForCwd(cwd, fn) {
    const prev = cwdChains.get(cwd) || Promise.resolve()
    const next = prev.then(fn, fn)
    cwdChains.set(cwd, next.finally(() => {
      if (cwdChains.get(cwd) === next) cwdChains.delete(cwd)
    }))
    return next
  }

  function trimJobs() {
    while (jobOrder.length > MAX_HISTORY) {
      const oldest = jobOrder.pop()
      const job = jobs.get(oldest)
      if (job && (job.status === "running" || job.status === "queued")) {
        jobOrder.unshift(oldest)
        break
      }
      jobs.delete(oldest)
    }
  }

  function checkAuth(req) {
    const auth = String(req.headers.authorization || "")
    return auth === `Bearer ${token}`
  }

  const server = createServer(async (req, res) => {
    if (!isAllowedHost(req.headers.host)) {
      sendJson(res, 403, { ok: false, error: "Forbidden host." })
      return
    }
    if (!isAllowedOrigin(req.headers.origin)) {
      sendJson(res, 403, { ok: false, error: "Forbidden origin." })
      return
    }

    setCorsHeaders(req, res)

    if (req.method === "OPTIONS") {
      res.writeHead(204)
      res.end()
      return
    }

    const url = new URL(req.url || "/", `http://${host}:${activePort}`)
    const path = url.pathname

    try {
      // Session handshake (both legacy /api/ai/session and /api/agent/session)
      if (req.method === "GET" && (path === "/api/ai/session" || path === "/api/agent/session")) {
        sendJson(res, 200, { ok: true, token, port: activePort, version: VERSION })
        return
      }

      // Health & discovered local CLI agents (unauthenticated read-only loopback probe)
      if (req.method === "GET" && path === "/api/agent/health") {
        const repo = inspectRepo(defaultCwd)
        const agents = agentDiscovery()
        sendJson(res, 200, {
          ok: true,
          version: VERSION,
          port: activePort,
          defaultCwd,
          repo: repo.ok ? repo : null,
          agents
        })
        return
      }

      // All endpoints below require Bearer session token
      if (!checkAuth(req)) {
        sendJson(res, 401, { ok: false, error: "Invalid or missing session token." })
        return
      }

      // Validate a user-supplied local repository path
      if (req.method === "POST" && path === "/api/agent/check-dir") {
        const body = await readJsonBody(req)
        const repo = inspectRepo(body.cwd || defaultCwd)
        sendJson(res, repo.ok ? 200 : 400, repo)
        return
      }

      // Legacy Pixelpush Local CLI AI provider endpoint (/api/ai)
      if (req.method === "POST" && path === "/api/ai") {
        const body = await readJsonBody(req)
        const prompt = buildLegacyAiPrompt(body.job)
        const binary = String(body.binary || "claude").trim()
        const knownIds = new Set(["claude", "codex", "opencode", "gemini", "andrewcode", "pi", "cursor-agent"])
        const agent = knownIds.has(binary) ? binary : "custom"
        const result = await runner({
          agent,
          binary,
          mode: "plan",
          cwd: defaultCwd,
          prompt,
          customArgs: Array.isArray(body.args) ? body.args : [],
          timeoutMs: Number(body.timeoutMs) || 60_000
        })
        if (!result.ok) {
          sendJson(res, 502, { ok: false, error: { message: result.error || "CLI request failed." } })
          return
        }
        sendJson(res, 200, { ok: true, text: result.output })
        return
      }

      // List recent agent jobs
      if (req.method === "GET" && path === "/api/agent/jobs") {
        const list = jobOrder
          .map((id) => jobs.get(id))
          .filter(Boolean)
          .map(sanitizeJobPublic)
        sendJson(res, 200, { ok: true, jobs: list })
        return
      }

      // Dispatch requested changes to a local CLI agent
      if (req.method === "POST" && path === "/api/agent/dispatch") {
        const body = await readJsonBody(req)
        const targetCwd = body.cwd ? resolve(String(body.cwd).trim()) : defaultCwd
        const repo = inspectRepo(targetCwd)
        if (!repo.ok) {
          sendJson(res, 400, { ok: false, error: repo.error })
          return
        }

        const agent = String(body.agent || "claude").trim() || "claude"
        const mode = body.mode === "plan" ? "plan" : "apply"
        const model = body.model ? String(body.model).trim() : ""
        const binary = body.binary ? String(body.binary).trim() : undefined
        const customArgs = Array.isArray(body.customArgs) ? body.customArgs : []
        const builtPrompt = body.rawPrompt ? String(body.rawPrompt) : buildEditPrompt({ ...body, mode })
        const systemPrompt = buildSystemPrompt()

        const id = randomUUID()
        const abortController = new AbortController()
        const job = {
          id,
          status: "queued",
          agent,
          model,
          mode,
          cwd: repo.cwd,
          pageUrl: body.page?.url || null,
          frame: body.frame || null,
          createdAt: Date.now(),
          startedAt: null,
          finishedAt: null,
          promptPreview: String(body.prompt || "").trim() || builtPrompt.split("\n")[0].slice(0, 160),
          steps: [{ time: Date.now(), text: "Queued for local CLI agent…" }],
          output: "",
          summary: "",
          error: null,
          filesChanged: [],
          diffs: [],
          revertPlan: null,
          reverted: false,
          abortController
        }

        jobs.set(id, job)
        jobOrder.unshift(id)
        trimJobs()

        enqueueForCwd(repo.cwd, async () => {
          if (abortController.signal.aborted) {
            job.status = "cancelled"
            job.finishedAt = Date.now()
            job.error = "Cancelled before starting."
            emitJobEvent(id, "done", sanitizeJobPublic(job))
            closeJobStreams(id)
            return
          }

          job.status = "running"
          job.startedAt = Date.now()
          const baseline = mode === "apply" ? snapshotWorkingTree(repo.cwd) : null
          emitJobEvent(id, "status", { status: "running" })

          const result = await runner({
            agent,
            binary,
            model: model || undefined,
            mode,
            cwd: repo.cwd,
            systemPrompt,
            prompt: builtPrompt,
            customArgs,
            timeoutMs: Number(body.timeoutMs) || 300_000,
            signal: abortController.signal,
            onStep: (text) => {
              const step = { time: Date.now(), text: String(text) }
              job.steps.push(step)
              if (job.steps.length > 80) job.steps.shift()
              emitJobEvent(id, "step", step)
            },
            onText: (chunk) => {
              job.output += chunk
              if (job.output.length > 100_000) {
                job.output = job.output.slice(-100_000)
              }
              emitJobEvent(id, "text", { chunk })
            }
          })

          job.finishedAt = Date.now()
          if (result.output && !job.output) job.output = result.output

          if (baseline) {
            const captured = captureJobDiff(baseline)
            job.filesChanged = captured.filesChanged
            job.diffs = captured.diffs
            job.revertPlan = captured.revertPlan
          }

          if (result.cancelled) {
            job.status = "cancelled"
            job.error = result.error || "Cancelled."
            job.summary = "Cancelled."
          } else if (!result.ok) {
            job.status = "error"
            job.error = result.error || "Agent run failed."
            job.summary = result.summary || ""
          } else {
            job.status = "done"
            job.summary = result.summary || (job.filesChanged.length
              ? `Updated ${job.filesChanged.length} ${job.filesChanged.length === 1 ? "file" : "files"}.`
              : "Completed.")
          }

          emitJobEvent(id, "done", sanitizeJobPublic(job))
          closeJobStreams(id)
        })

        sendJson(res, 202, { ok: true, job: sanitizeJobPublic(job) })
        return
      }

      // Single job endpoints: /api/agent/jobs/:id[/(stream|cancel|revert)]
      const jobMatch = path.match(/^\/api\/agent\/jobs\/([a-zA-Z0-9-]+)(?:\/(stream|cancel|revert))?$/)
      if (jobMatch) {
        const [, jobId, action] = jobMatch
        const job = jobs.get(jobId)
        if (!job) {
          sendJson(res, 404, { ok: false, error: "Job not found." })
          return
        }

        if (!action && req.method === "GET") {
          sendJson(res, 200, { ok: true, job: sanitizeJobPublic(job) })
          return
        }

        if (action === "stream" && req.method === "GET") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive"
          })
          res.write(`event: snapshot\ndata: ${JSON.stringify(sanitizeJobPublic(job))}\n\n`)
          if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
            res.end()
            return
          }
          let subs = sseSubscribers.get(jobId)
          if (!subs) {
            subs = new Set()
            sseSubscribers.set(jobId, subs)
          }
          subs.add(res)
          req.on("close", () => {
            subs.delete(res)
            if (subs.size === 0) sseSubscribers.delete(jobId)
          })
          return
        }

        if (action === "cancel" && req.method === "POST") {
          job.abortController.abort()
          sendJson(res, 200, { ok: true, job: sanitizeJobPublic(job) })
          return
        }

        if (action === "revert" && req.method === "POST") {
          if (job.status === "running" || job.status === "queued") {
            sendJson(res, 409, { ok: false, error: "Cancel the running job before reverting files." })
            return
          }
          if (job.reverted) {
            sendJson(res, 400, { ok: false, error: "This job's files were already reverted." })
            return
          }
          const outcome = revertJob(job.revertPlan)
          if (!outcome.ok) {
            sendJson(res, 400, outcome)
            return
          }
          job.reverted = true
          sendJson(res, 200, { ok: true, reverted: outcome.reverted, job: sanitizeJobPublic(job) })
          return
        }
      }

      sendJson(res, 404, { ok: false, error: "Not found." })
    } catch (err) {
      const code = Number(err?.statusCode) || 500
      sendJson(res, code, { ok: false, error: err?.message || "Internal bridge error." })
    }
  })

  return {
    token,
    server,
    listen() {
      return new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen)
        server.listen(requestedPort, host, () => {
          server.removeListener("error", rejectListen)
          const addr = server.address()
          activePort = typeof addr === "object" && addr ? addr.port : requestedPort
          resolveListen({ host, port: activePort, url: `http://${host}:${activePort}`, token })
        })
      })
    },
    close() {
      for (const job of jobs.values()) {
        if (job.status === "running" || job.status === "queued") {
          try { job.abortController.abort() } catch {}
        }
      }
      for (const id of [...sseSubscribers.keys()]) closeJobStreams(id)
      return new Promise((resolveClose) => server.close(() => resolveClose()))
    }
  }
}

function parseCliArgs(argv) {
  let port = Number(process.env.PIXELPUSH_BRIDGE_PORT || DEFAULT_PORT)
  let cwd = process.env.PIXELPUSH_BRIDGE_CWD || process.cwd()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--help" || arg === "-h") {
      console.log(`Pixelpush Local CLI Bridge v${VERSION}

Usage:
  npm run bridge -- [--port 58932] [--cwd /path/to/project]

Options:
  --port <n>     Loopback port on 127.0.0.1 (default: 58932)
  --cwd <path>   Default project directory for local CLI runs (default: cwd)
`)
      process.exit(0)
    }
    if ((arg === "--port" || arg === "-p") && argv[i + 1]) {
      port = Number(argv[++i])
    } else if (arg === "--cwd" && argv[i + 1]) {
      cwd = argv[++i]
    }
  }
  return { port: Number.isInteger(port) && port > 0 ? port : DEFAULT_PORT, cwd }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2))
  const bridge = createBridgeServer(opts)
  bridge.listen().then(({ url }) => {
    const repo = inspectRepo(opts.cwd)
    const agents = discoverAgents().filter((a) => a.available).map((a) => a.id)
    console.log(`Pixelpush Local CLI Bridge v${VERSION}`)
    console.log(`  Listening: ${url} (loopback only)`)
    console.log(`  Project:   ${repo.ok ? `${repo.cwd}${repo.branch ? ` (${repo.branch})` : ""}` : opts.cwd}`)
    console.log(`  CLIs:      ${agents.length ? agents.join(", ") : "none detected on PATH"}`)
    console.log("  Ready for Pixelpush extension connections. Press Ctrl+C to stop.")
  }).catch((err) => {
    console.error(`Pixelpush bridge failed to start: ${err.message}`)
    process.exit(1)
  })
}
