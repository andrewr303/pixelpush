// Local CLI agent discovery and non-interactive streaming execution.
// Uses only Node.js built-ins so Pixelpush needs zero runtime dependencies.
import { execFileSync, spawn } from "node:child_process"
import { accessSync, constants, existsSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

const EXTRA_BIN_DIRS = [
  join(homedir(), ".local", "bin"),
  join(homedir(), ".opencode", "bin"),
  join(homedir(), ".andrewcode", "bin"),
  join(homedir(), ".npm-global", "bin"),
  join(homedir(), ".cargo", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin"
]

export const AGENT_PROFILES = [
  {
    id: "claude",
    label: "Claude Code",
    binary: "claude",
    description: "Anthropic Claude Code CLI (streaming tool steps & edits)",
    supportsPlan: true,
    defaultModels: ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5"]
  },
  {
    id: "codex",
    label: "Codex CLI",
    binary: "codex",
    description: "OpenAI Codex CLI (codex exec JSONL stream)",
    supportsPlan: true,
    defaultModels: ["gpt-5.4", "gpt-5.3-codex", "o3"]
  },
  {
    id: "opencode",
    label: "OpenCode",
    binary: "opencode",
    description: "OpenCode CLI (multi-provider local coding CLI)",
    supportsPlan: false,
    defaultModels: []
  },
  {
    id: "andrewcode",
    label: "AndrewCode",
    binary: "andrewcode",
    description: "AndrewCode local CLI",
    supportsPlan: false,
    defaultModels: []
  },
  {
    id: "pi",
    label: "Pi CLI",
    binary: "pi",
    description: "Pi local CLI",
    supportsPlan: false,
    defaultModels: []
  },
  {
    id: "cursor-agent",
    label: "Cursor Agent",
    binary: "cursor-agent",
    description: "Cursor CLI agent",
    supportsPlan: false,
    defaultModels: []
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    binary: "gemini",
    description: "Google Gemini CLI",
    supportsPlan: false,
    defaultModels: []
  }
]

function isExecutable(filePath) {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveBinary(binaryName) {
  if (!binaryName || typeof binaryName !== "string") return null
  const clean = binaryName.trim()
  if (!clean) return null
  if (isAbsolute(clean)) {
    return existsSync(clean) && isExecutable(clean) ? clean : null
  }
  if (/[\\/\s;|&`$()]/.test(clean)) return null

  const envPath = (process.env.PATH || "").split(":").filter(Boolean)
  const searchDirs = [...new Set([...envPath, ...EXTRA_BIN_DIRS])]
  for (const dir of searchDirs) {
    const candidate = join(dir, clean)
    if (existsSync(candidate) && isExecutable(candidate)) {
      return candidate
    }
  }
  try {
    const out = execFileSync("which", [clean], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    if (out && existsSync(out)) return out
  } catch {}
  return null
}

export function discoverAgents() {
  return AGENT_PROFILES.map((profile) => {
    const resolvedPath = resolveBinary(profile.binary)
    return {
      id: profile.id,
      label: profile.label,
      binary: profile.binary,
      description: profile.description,
      supportsPlan: profile.supportsPlan,
      defaultModels: profile.defaultModels,
      available: Boolean(resolvedPath),
      path: resolvedPath
    }
  })
}

function buildSpawnSpec({ agent, binary, model, mode, systemPrompt, prompt, customArgs }) {
  const safeMode = mode === "plan" ? "plan" : "apply"
  const fullPrompt = systemPrompt ? `${systemPrompt}\n\n---\n\n${prompt}` : prompt
  const profile = AGENT_PROFILES.find((p) => p.id === agent)
  const binPath = resolveBinary(binary || profile?.binary || agent)
  if (!binPath) {
    throw new Error(`CLI binary "${binary || profile?.binary || agent}" was not found in PATH.`)
  }

  if (agent === "claude") {
    const args = ["-p", "--output-format", "stream-json", "--verbose"]
    if (safeMode === "plan") {
      args.push("--permission-mode", "plan")
    } else {
      args.push("--permission-mode", "acceptEdits")
    }
    if (model) args.push("--model", model)
    if (systemPrompt) args.push("--append-system-prompt", systemPrompt)
    return { binPath, args, stdinText: prompt, parser: "claude-stream" }
  }

  if (agent === "codex") {
    const args = [
      "exec",
      "--json",
      "--sandbox",
      safeMode === "plan" ? "read-only" : "workspace-write"
    ]
    if (model) args.push("--model", model)
    args.push("-")
    return { binPath, args, stdinText: fullPrompt, parser: "codex-jsonl" }
  }

  if (agent === "opencode") {
    const args = ["run", "--format", "json"]
    if (model) args.push("--model", model)
    args.push(fullPrompt)
    return { binPath, args, stdinText: null, parser: "generic-json" }
  }

  if (agent === "gemini") {
    const args = ["-p", fullPrompt]
    if (model) args.push("-m", model)
    return { binPath, args, stdinText: null, parser: "plain" }
  }

  if (agent === "cursor-agent") {
    const args = ["-p", fullPrompt, "--output-format", "text"]
    if (model) args.push("--model", model)
    return { binPath, args, stdinText: null, parser: "plain" }
  }

  // andrewcode, pi, or custom binary
  const extra = Array.isArray(customArgs) ? customArgs.map(String).filter(Boolean) : []
  if (extra.length > 0) {
    const substituted = extra.map((a) => (a === "{prompt}" ? fullPrompt : a))
    const usesPlaceholder = extra.includes("{prompt}")
    return { binPath, args: substituted, stdinText: usesPlaceholder ? null : fullPrompt, parser: "plain" }
  }
  return { binPath, args: ["-p", fullPrompt], stdinText: null, parser: "plain" }
}

function summarizeToolCall(name, input = {}) {
  const path = input.file_path || input.path || input.filePath || input.pattern || ""
  const short = path ? String(path).split("/").slice(-2).join("/") : ""
  const cmd = input.command ? String(input.command).slice(0, 60) : ""
  if (name === "Read" || name === "read_file") return short ? `Reading ${short}` : "Reading file"
  if (name === "Edit" || name === "MultiEdit" || name === "Write" || name === "file_change") {
    return short ? `Editing ${short}` : "Editing file"
  }
  if (name === "Glob" || name === "Grep" || name === "Search") {
    return short ? `Searching ${short}` : "Searching codebase"
  }
  if (name === "Bash" || name === "command_execution") {
    return cmd ? `Running: ${cmd}` : "Running shell command"
  }
  return short ? `${name}: ${short}` : String(name || "Working")
}

function parseClaudeEvent(obj, callbacks) {
  if (!obj || typeof obj !== "object") return
  if (obj.type === "assistant" && Array.isArray(obj.message?.content)) {
    for (const block of obj.message.content) {
      if (block.type === "tool_use") {
        callbacks.onStep?.(summarizeToolCall(block.name, block.input))
      } else if (block.type === "text" && block.text) {
        callbacks.onText?.(block.text)
      }
    }
    return
  }
  if (obj.type === "content_block_delta" && obj.delta?.type === "text_delta" && obj.delta.text) {
    callbacks.onText?.(obj.delta.text)
    return
  }
  if (obj.type === "result") {
    if (typeof obj.result === "string" && obj.result.trim()) {
      callbacks.onFinalResult?.(obj.result.trim())
    }
    if (obj.is_error) {
      callbacks.onErrorText?.(obj.result || "Claude CLI returned an error.")
    }
  }
}

function parseCodexEvent(obj, callbacks) {
  if (!obj || typeof obj !== "object") return
  const item = obj.item
  if ((obj.type === "item.started" || obj.type === "item.completed") && item) {
    if (item.type === "command_execution") {
      callbacks.onStep?.(summarizeToolCall("command_execution", { command: item.command }))
    } else if (item.type === "file_change") {
      const firstPath = Array.isArray(item.changes) && item.changes[0]?.path ? item.changes[0].path : ""
      callbacks.onStep?.(summarizeToolCall("file_change", { path: firstPath }))
    } else if (item.type === "agent_message" && typeof item.text === "string" && item.text.trim()) {
      callbacks.onText?.(item.text)
      callbacks.onFinalResult?.(item.text.trim())
    } else if (item.type === "reasoning" && typeof item.text === "string") {
      const firstLine = item.text.split("\n")[0]?.trim().slice(0, 80)
      if (firstLine) callbacks.onStep?.(firstLine)
    }
  }
  if (obj.type === "error" && obj.message) {
    callbacks.onErrorText?.(String(obj.message))
  }
}

function parseGenericJsonEvent(obj, callbacks) {
  if (!obj || typeof obj !== "object") return
  if (typeof obj.text === "string" && obj.text) {
    callbacks.onText?.(obj.text)
    return
  }
  if (typeof obj.content === "string" && obj.content) {
    callbacks.onText?.(obj.content)
    return
  }
  if (obj.part?.type === "text" && typeof obj.part.text === "string") {
    callbacks.onText?.(obj.part.text)
    return
  }
  if (obj.part?.type === "tool" && obj.part.tool) {
    callbacks.onStep?.(summarizeToolCall(obj.part.tool, obj.part.state?.input || {}))
  }
}

export function runCliAgent({
  agent = "claude",
  binary,
  model,
  mode = "apply",
  cwd,
  systemPrompt = "",
  prompt,
  customArgs = [],
  timeoutMs = 300_000,
  signal,
  onStep,
  onText
}) {
  return new Promise((resolveRun) => {
    let spec
    try {
      spec = buildSpawnSpec({ agent, binary, model, mode, systemPrompt, prompt, customArgs })
    } catch (err) {
      resolveRun({ ok: false, error: err.message, summary: "", output: "", exitCode: -1 })
      return
    }

    onStep?.(`Starting ${agent} (${mode})…`)

    const childEnv = {
      ...process.env,
      PATH: [...new Set([...(process.env.PATH || "").split(":").filter(Boolean), ...EXTRA_BIN_DIRS])].join(":")
    }

    const child = spawn(spec.binPath, spec.args, {
      cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"]
    })

    let stdoutBuf = ""
    let lineBuf = ""
    let stderrBuf = ""
    let streamedText = ""
    let finalResult = ""
    let parsedError = ""
    let finished = false
    let killedByAbort = false
    let killedByTimeout = false

    const cleanup = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
    }

    const terminate = () => {
      try { child.kill("SIGTERM") } catch {}
      setTimeout(() => {
        try { if (!finished) child.kill("SIGKILL") } catch {}
      }, 2500)
    }

    const onAbort = () => {
      killedByAbort = true
      terminate()
    }

    if (signal?.aborted) {
      killedByAbort = true
      terminate()
    } else {
      signal?.addEventListener?.("abort", onAbort, { once: true })
    }

    const timer = timeoutMs > 0
      ? setTimeout(() => {
          killedByTimeout = true
          terminate()
        }, timeoutMs)
      : null

    const callbacks = {
      onStep: (s) => onStep?.(s),
      onText: (chunk) => {
        streamedText += chunk
        onText?.(chunk)
      },
      onFinalResult: (text) => { finalResult = text },
      onErrorText: (msg) => { parsedError = msg }
    }

    const handleLine = (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      if (spec.parser === "plain") {
        callbacks.onText(`${trimmed}\n`)
        return
      }
      try {
        const obj = JSON.parse(trimmed)
        if (spec.parser === "claude-stream") parseClaudeEvent(obj, callbacks)
        else if (spec.parser === "codex-jsonl") parseCodexEvent(obj, callbacks)
        else parseGenericJsonEvent(obj, callbacks)
      } catch {
        // Non-JSON status lines still surface as output
        callbacks.onText(`${trimmed}\n`)
      }
    }

    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk
      lineBuf += chunk
      let nl
      while ((nl = lineBuf.indexOf("\n")) !== -1) {
        const line = lineBuf.slice(0, nl)
        lineBuf = lineBuf.slice(nl + 1)
        handleLine(line)
      }
    })

    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk
    })

    child.on("error", (err) => {
      if (finished) return
      finished = true
      cleanup()
      resolveRun({
        ok: false,
        error: `Could not launch ${spec.binPath}: ${err.message}`,
        summary: "",
        output: streamedText || stdoutBuf,
        exitCode: -1
      })
    })

    child.on("close", (code) => {
      if (finished) return
      finished = true
      cleanup()
      if (lineBuf.trim()) handleLine(lineBuf)

      if (killedByAbort) {
        resolveRun({
          ok: false,
          cancelled: true,
          error: "Cancelled by user.",
          summary: "Cancelled.",
          output: (finalResult || streamedText || stdoutBuf).trim(),
          exitCode: code ?? -1
        })
        return
      }
      if (killedByTimeout) {
        resolveRun({
          ok: false,
          error: `CLI timed out after ${Math.round(timeoutMs / 1000)}s.`,
          summary: "",
          output: (finalResult || streamedText || stdoutBuf).trim(),
          exitCode: code ?? -1
        })
        return
      }

      const output = (finalResult || streamedText || stdoutBuf).trim()
      if (code !== 0 || parsedError) {
        const errMsg = parsedError || stderrBuf.trim().slice(0, 400) || `CLI exited with code ${code}.`
        resolveRun({
          ok: false,
          error: errMsg,
          summary: "",
          output,
          exitCode: code ?? 1
        })
        return
      }

      const firstSummaryLine = output.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim().slice(0, 220) || "Completed."
      resolveRun({
        ok: true,
        summary: firstSummaryLine,
        output,
        exitCode: 0
      })
    })

    if (spec.stdinText !== null && spec.stdinText !== undefined) {
      child.stdin.write(spec.stdinText)
    }
    child.stdin.end()
  })
}
