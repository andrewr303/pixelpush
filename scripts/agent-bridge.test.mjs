import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { createBridgeServer } from "../bridge/server.mjs"

function makeTempGitRepo() {
  const dir = mkdtempSync(join(tmpdir(), "pixelpush-bridge-test-"))
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@pixelpush.local"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir })
  writeFileSync(join(dir, "index.html"), "<h1>Hello World</h1>\n", "utf8")
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir })
  return dir
}

test("local CLI bridge enforces loopback origin/token, dispatches edits, streams SSE, captures diffs, and reverts files", async () => {
  const repoDir = makeTempGitRepo()
  const stubRunner = async ({ cwd, prompt, mode, onStep, onText }) => {
    onStep?.("Reading index.html")
    onText?.("Inspecting heading...\n")
    if (mode === "apply") {
      onStep?.("Editing index.html")
      writeFileSync(join(cwd, "index.html"), "<h1>Updated Heading</h1>\n", "utf8")
      writeFileSync(join(cwd, "extra.css"), ".hero { padding: 16px; }\n", "utf8")
    }
    return {
      ok: true,
      summary: mode === "plan" ? JSON.stringify({ ping: true }) : "Updated index.html and added extra.css.",
      output: mode === "plan" ? JSON.stringify({ ping: true }) : "Updated index.html and added extra.css.",
      exitCode: 0
    }
  }

  const bridge = createBridgeServer({
    port: 0,
    cwd: repoDir,
    runCliAgent: stubRunner,
    discoverAgents: () => [{ id: "claude", label: "Claude Code", binary: "claude", available: true, path: "/usr/local/bin/claude" }]
  })

  const { url } = await bridge.listen()
  try {
    // 1. Rejects untrusted cross-site Origin
    const badOrigin = await fetch(`${url}/api/agent/health`, {
      headers: { Origin: "https://untrusted.example" }
    })
    assert.equal(badOrigin.status, 403)

    // 2. Accepts chrome-extension:// Origin and exposes health + detected CLIs
    const healthRes = await fetch(`${url}/api/agent/health`, {
      headers: { Origin: "chrome-extension://abcdefghijklmnop" }
    })
    assert.equal(healthRes.status, 200)
    const health = await healthRes.json()
    assert.equal(health.ok, true)
    assert.equal(health.repo.isGit, true)
    assert.equal(health.agents[0].id, "claude")

    // 3. Rejects unauthenticated POST
    const noAuth = await fetch(`${url}/api/agent/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "test" })
    })
    assert.equal(noAuth.status, 401)

    // 4. Obtains session token & verifies check-dir
    const sess = await (await fetch(`${url}/api/agent/session`)).json()
    assert.ok(sess.token.length > 10)
    const authHeaders = {
      Authorization: `Bearer ${sess.token}`,
      "Content-Type": "application/json"
    }

    const dirOk = await (await fetch(`${url}/api/agent/check-dir`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ cwd: repoDir })
    })).json()
    assert.equal(dirOk.ok, true)
    assert.equal(dirOk.isGit, true)

    const dirBad = await fetch(`${url}/api/agent/check-dir`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ cwd: join(repoDir, "does-not-exist") })
    })
    assert.equal(dirBad.status, 400)

    // 5. Dispatches edit job, verifies captured git diff, then reverts cleanly
    const dispatchRes = await fetch(`${url}/api/agent/dispatch`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        agent: "claude",
        mode: "apply",
        cwd: repoDir,
        prompt: "Update heading and add hero padding"
      })
    })
    assert.equal(dispatchRes.status, 202)
    const { job: initialJob } = await dispatchRes.json()
    assert.ok(initialJob.id)

    // Wait for completion via SSE stream
    const streamRes = await fetch(`${url}/api/agent/jobs/${initialJob.id}/stream`, {
      headers: { Authorization: `Bearer ${sess.token}` }
    })
    assert.equal(streamRes.status, 200)
    const sseBody = await streamRes.text()
    assert.match(sseBody, /event: (snapshot|done)/)

    const finalRes = await (await fetch(`${url}/api/agent/jobs/${initialJob.id}`, {
      headers: { Authorization: `Bearer ${sess.token}` }
    })).json()
    const finalJob = finalRes.job
    assert.equal(finalJob.status, "done")
    assert.deepEqual(finalJob.filesChanged, ["extra.css", "index.html"])
    assert.equal(finalJob.canRevert, true)
    assert.equal(readFileSync(join(repoDir, "index.html"), "utf8"), "<h1>Updated Heading</h1>\n")
    assert.equal(existsSync(join(repoDir, "extra.css")), true)

    // 6. Revert restores modified file and removes newly added file
    const revertRes = await (await fetch(`${url}/api/agent/jobs/${initialJob.id}/revert`, {
      method: "POST",
      headers: authHeaders,
      body: "{}"
    })).json()
    assert.equal(revertRes.ok, true)
    assert.equal(readFileSync(join(repoDir, "index.html"), "utf8"), "<h1>Hello World</h1>\n")
    assert.equal(existsSync(join(repoDir, "extra.css")), false)

    // 7. Legacy /api/ai endpoint stays backward compatible
    const aiRes = await (await fetch(`${url}/api/ai`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ binary: "claude", job: { kind: "ping", input: {} } })
    })).json()
    assert.equal(aiRes.ok, true)
    assert.equal(aiRes.text, JSON.stringify({ ping: true }))
  } finally {
    await bridge.close()
    rmSync(repoDir, { recursive: true, force: true })
  }
})

test("local CLI bridge cancels an in-flight job cleanly", async () => {
  const repoDir = makeTempGitRepo()
  const slowRunner = ({ signal }) => new Promise((resolve) => {
    const onAbort = () => resolve({ ok: false, cancelled: true, error: "Cancelled by user.", summary: "Cancelled.", output: "", exitCode: -1 })
    if (signal?.aborted) return onAbort()
    signal?.addEventListener("abort", onAbort, { once: true })
  })

  const bridge = createBridgeServer({
    port: 0,
    cwd: repoDir,
    runCliAgent: slowRunner
  })

  const { url, token } = await bridge.listen()
  try {
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
    const { job } = await (await fetch(`${url}/api/agent/dispatch`, {
      method: "POST",
      headers,
      body: JSON.stringify({ agent: "claude", mode: "plan", cwd: repoDir, prompt: "slow job" })
    })).json()

    await fetch(`${url}/api/agent/jobs/${job.id}/cancel`, { method: "POST", headers, body: "{}" })
    await new Promise((r) => setTimeout(r, 40))

    const after = await (await fetch(`${url}/api/agent/jobs/${job.id}`, { headers })).json()
    assert.equal(after.job.status, "cancelled")
  } finally {
    await bridge.close()
    rmSync(repoDir, { recursive: true, force: true })
  }
})
