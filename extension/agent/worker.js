// Service worker module for connecting Pixelpush to the local CLI bridge
// on 127.0.0.1. Loaded alongside background.js and capture/worker.js.
;(() => {
  const DEFAULT_PORTS = [58932, 58933]
  const tokenCache = new Map() // port -> token
  const activeStreams = new Map() // jobId -> AbortController

  function isTrustedExtensionPage(sender) {
    if (!sender || sender.tab) return false
    const base = chrome.runtime.getURL("")
    return typeof sender.url === "string" && sender.url.startsWith(base)
  }

  function candidatePorts(preferredPort) {
    const num = Number(preferredPort)
    const list = []
    if (Number.isInteger(num) && num >= 1024 && num <= 65535) list.push(num)
    for (const p of DEFAULT_PORTS) {
      if (!list.includes(p)) list.push(p)
    }
    return list
  }

  async function fetchSession(preferredPort) {
    const ports = candidatePorts(preferredPort)
    for (const port of ports) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/agent/session`, { method: "GET" })
        if (!res.ok) continue
        const data = await res.json()
        if (typeof data?.token === "string" && data.token.length > 0) {
          const resolvedPort = Number(data.port) || port
          tokenCache.set(resolvedPort, data.token)
          return { ok: true, port: resolvedPort, token: data.token }
        }
      } catch {}
    }
    return {
      ok: false,
      error: `No local CLI bridge running on 127.0.0.1:${ports[0]}. Start it with: npm run bridge`
    }
  }

  async function bridgeFetch(preferredPort, path, opts = {}) {
    const ports = candidatePorts(preferredPort)
    let port = ports[0]
    let token = tokenCache.get(port)

    if (!token) {
      const sess = await fetchSession(preferredPort)
      if (!sess.ok) return sess
      port = sess.port
      token = sess.token
    }

    const doRequest = async (tok) => {
      const headers = { ...(opts.headers || {}), Authorization: `Bearer ${tok}` }
      if (opts.body !== undefined) headers["Content-Type"] = "application/json"
      return fetch(`http://127.0.0.1:${port}${path}`, {
        method: opts.method || "GET",
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: opts.signal
      })
    }

    let res
    try {
      res = await doRequest(token)
    } catch {
      tokenCache.delete(port)
      const sess = await fetchSession(preferredPort)
      if (!sess.ok) return sess
      port = sess.port
      token = sess.token
      try {
        res = await doRequest(token)
      } catch (err) {
        return { ok: false, error: `Local CLI bridge unreachable: ${err?.message || err}` }
      }
    }

    if (res.status === 401) {
      tokenCache.delete(port)
      const sess = await fetchSession(preferredPort)
      if (!sess.ok) return sess
      port = sess.port
      token = sess.token
      try {
        res = await doRequest(token)
      } catch (err) {
        return { ok: false, error: `Local CLI bridge unreachable: ${err?.message || err}` }
      }
    }

    let data = null
    try {
      data = await res.json()
    } catch {
      return { ok: false, error: `Bridge returned invalid JSON (HTTP ${res.status}).` }
    }
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.error || `Bridge returned HTTP ${res.status}.`, data }
    }
    return { ...data, ok: data?.ok !== false, port }
  }

  async function checkHealth(preferredPort) {
    const ports = candidatePorts(preferredPort)
    for (const port of ports) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/agent/health`, { method: "GET" })
        if (!res.ok) continue
        const data = await res.json()
        if (data?.ok) {
          // Warm session token too
          fetchSession(port).catch(() => {})
          return { ...data, port }
        }
      } catch {}
    }
    return {
      ok: false,
      offline: true,
      port: ports[0],
      error: `Local CLI bridge is offline on 127.0.0.1:${ports[0]}.`
    }
  }

  function broadcastEvent(event) {
    chrome.runtime.sendMessage(event).catch(() => {})
  }

  async function watchJobStream(port, token, jobId) {
    const prev = activeStreams.get(jobId)
    if (prev) prev.abort()
    const ctrl = new AbortController()
    activeStreams.set(jobId, ctrl)

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/agent/jobs/${encodeURIComponent(jobId)}/stream`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        signal: ctrl.signal
      })
      if (!res.ok || !res.body) return
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ""
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let splitAt
        while ((splitAt = buf.indexOf("\n\n")) !== -1) {
          const raw = buf.slice(0, splitAt)
          buf = buf.slice(splitAt + 2)
          let evName = "message"
          const dataLines = []
          for (const line of raw.split(/\r?\n/)) {
            if (line.startsWith("event:")) evName = line.slice(6).trim()
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim())
          }
          if (!dataLines.length) continue
          try {
            const payload = JSON.parse(dataLines.join("\n"))
            broadcastEvent({ type: "PP_AGENT_JOB_EVENT", jobId, event: evName, payload })
          } catch {}
        }
      }
    } catch {} finally {
      if (activeStreams.get(jobId) === ctrl) activeStreams.delete(jobId)
    }
  }

  async function handleMessage(msg) {
    const port = msg.port
    switch (msg.type) {
      case "PP_AGENT_HEALTH":
        return checkHealth(port)
      case "PP_AGENT_CHECK_DIR":
        return bridgeFetch(port, "/api/agent/check-dir", { method: "POST", body: { cwd: msg.cwd || "" } })
      case "PP_AGENT_JOBS":
        return bridgeFetch(port, "/api/agent/jobs", { method: "GET" })
      case "PP_AGENT_JOB":
        return bridgeFetch(port, `/api/agent/jobs/${encodeURIComponent(msg.jobId)}`, { method: "GET" })
      case "PP_AGENT_CANCEL":
        return bridgeFetch(port, `/api/agent/jobs/${encodeURIComponent(msg.jobId)}/cancel`, { method: "POST", body: {} })
      case "PP_AGENT_REVERT":
        return bridgeFetch(port, `/api/agent/jobs/${encodeURIComponent(msg.jobId)}/revert`, { method: "POST", body: {} })
      case "PP_AGENT_DISPATCH": {
        const result = await bridgeFetch(port, "/api/agent/dispatch", { method: "POST", body: msg.payload || {} })
        if (result?.ok && result.job?.id) {
          const tok = tokenCache.get(result.port)
          if (tok) {
            watchJobStream(result.port, tok, result.job.id).catch(() => {})
          }
        }
        return result
      }
      default:
        return null
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string" || !msg.type.startsWith("PP_AGENT_")) return false
    if (msg.type === "PP_AGENT_JOB_EVENT") return false
    if (!isTrustedExtensionPage(sender)) {
      sendResponse({ ok: false, error: "Local CLI actions can only run from the Pixelpush panel." })
      return true
    }
    handleMessage(msg).then(
      (res) => sendResponse(res ?? { ok: false, error: "Unhandled local CLI request." }),
      (err) => sendResponse({ ok: false, error: err?.message || String(err) })
    )
    return true
  })
})()
