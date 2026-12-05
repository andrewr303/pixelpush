// React UI components for connecting Pixelpush to local CLI agents
// (Claude Code, Codex, OpenCode, AndrewCode, Pi, Cursor Agent, Gemini, custom)
// and dispatching requested visual, DOM, and annotation changes.
import {
  cancelAgentJob,
  checkBridgeHealth,
  dispatchToAgent,
  getAgentJob,
  listAgentJobs,
  normalizeOrigin,
  resolveProjectCwd,
  revertAgentJob,
  saveAgentConfig,
  saveProjectMapping,
  validateProjectDir,
  watchAgentConfig
} from "../agent/client.js"

const KNOWN_FALLBACK_AGENTS = [
  { id: "claude", label: "Claude Code", binary: "claude", available: false },
  { id: "codex", label: "Codex CLI", binary: "codex", available: false },
  { id: "opencode", label: "OpenCode", binary: "opencode", available: false },
  { id: "andrewcode", label: "AndrewCode", binary: "andrewcode", available: false },
  { id: "pi", label: "Pi CLI", binary: "pi", available: false },
  { id: "cursor-agent", label: "Cursor Agent", binary: "cursor-agent", available: false },
  { id: "gemini", label: "Gemini CLI", binary: "gemini", available: false }
]

function buildVisualChangesFromGroups(groups, domStyleChanges = []) {
  const byPath = new Map()
  for (const g of groups || []) {
    for (const el of g.elements || []) {
      const styleList = (el.changes || []).filter((c) => c.prop !== "textContent" && c.prop !== "lucideIcon")
      if (!styleList.length && !el.note) continue
      byPath.set(el.selectorPath, {
        selector: el.selector,
        selectorPath: el.selectorPath,
        component: g.component || null,
        componentPath: g.componentPath || null,
        note: el.note || "",
        changes: styleList.map((c) => ({ property: c.prop, from: c.from, to: c.to }))
      })
    }
  }
  for (const item of domStyleChanges || []) {
    const existing = byPath.get(item.selectorPath)
    if (!existing) {
      byPath.set(item.selectorPath, {
        selector: item.element?.selector || item.selectorPath,
        selectorPath: item.selectorPath,
        component: item.element?.displayName || null,
        componentPath: null,
        note: "",
        changes: (item.changes || []).map((c) => ({ property: c.property, from: c.from, to: c.to }))
      })
    } else {
      const seen = new Set(existing.changes.map((c) => c.property))
      for (const c of item.changes || []) {
        if (!seen.has(c.property)) {
          existing.changes.push({ property: c.property, from: c.from, to: c.to })
        }
      }
    }
  }
  return [...byPath.values()]
}

function buildTextChangesFromGroups(groups, domTextChanges = []) {
  const byPath = new Map()
  for (const g of groups || []) {
    for (const el of g.elements || []) {
      for (const c of el.changes || []) {
        if (c.prop === "textContent") {
          byPath.set(el.selectorPath, {
            selectorPath: el.selectorPath,
            component: g.component || null,
            from: c.from,
            to: c.to
          })
        }
      }
    }
  }
  for (const t of domTextChanges || []) {
    byPath.set(t.selectorPath, t)
  }
  return [...byPath.values()]
}

export function createAgentUi({ createElement: h, useCallback, useEffect, useRef, useState }) {
  // Settings view section: connect to local CLI bridge, inspect detected CLIs,
  // choose defaults, and map site origins to local repository paths.
  function LocalAgentSettings({ pageUrl }) {
    const [config, setConfig] = useState(null)
    const [health, setHealth] = useState(null)
    const [checking, setChecking] = useState(false)
    const [portInput, setPortInput] = useState("58932")
    const [cwdInput, setCwdInput] = useState("")
    const [dirCheck, setDirCheck] = useState(null)
    const [copiedCmd, setCopiedCmd] = useState(false)

    const origin = normalizeOrigin(pageUrl)

    useEffect(() => watchAgentConfig((cfg) => {
      setConfig(cfg)
      setPortInput(String(cfg.port))
      const mapped = origin ? cfg.projectMappings?.[origin] || "" : ""
      setCwdInput((prev) => prev || mapped)
    }), [origin])

    const probe = useCallback(async (port) => {
      setChecking(true)
      const res = await checkBridgeHealth(port)
      setHealth(res)
      setChecking(false)
      if (res?.ok && !cwdInput && res.defaultCwd) {
        setCwdInput(res.defaultCwd)
      }
    }, [cwdInput])

    useEffect(() => {
      if (config?.port) probe(config.port)
    }, [config?.port])

    if (!config) return null

    const connected = Boolean(health?.ok)
    const agents = Array.isArray(health?.agents) && health.agents.length ? health.agents : KNOWN_FALLBACK_AGENTS
    const launchCmd = `npm run bridge -- --port ${config.port}${cwdInput ? ` --cwd ${JSON.stringify(cwdInput)}` : ""}`

    async function handlePortSave(e) {
      e.preventDefault()
      const num = parseInt(portInput, 10)
      if (!Number.isInteger(num) || num < 1024 || num > 65535) return
      const next = await saveAgentConfig({ port: num })
      probe(next.port)
    }

    async function handleSaveMapping(e) {
      e.preventDefault()
      const clean = cwdInput.trim()
      if (!clean) {
        if (origin) await saveProjectMapping(origin, "")
        setDirCheck(null)
        return
      }
      if (connected) {
        const res = await validateProjectDir(config.port, clean)
        setDirCheck(res)
        if (res?.ok && origin) {
          await saveProjectMapping(origin, res.cwd || clean)
        }
      } else if (origin) {
        await saveProjectMapping(origin, clean)
        setDirCheck({ ok: true, note: "Saved locally (start bridge to verify git repository)." })
      }
    }

    return h("section", { className: "composer pp-agent-settings", "aria-label": "Local CLI Agents" },
      h("div", { className: "composer-head" },
        h("div", { className: "pp-agent-head-row" },
          h("span", {
            className: "conn-dot",
            "data-state": connected ? "connected" : "error",
            "aria-hidden": true
          }),
          h("p", { className: "list-title", role: "heading", "aria-level": 2 }, "Local CLI Agents")
        ),
        h("button", {
          type: "button",
          className: "link-btn",
          disabled: checking,
          onClick: () => probe(config.port)
        }, checking ? "Checking…" : "Refresh")
      ),

      h("p", { className: "hint" },
        connected
          ? `Connected to loopback bridge on 127.0.0.1:${health.port}${health.repo?.branch ? ` · ${health.repo.name} (${health.repo.branch})` : ""}.`
          : "Connect Pixelpush to locally installed CLIs (Claude Code, Codex, OpenCode, and others) to send edits straight to your repository."
      ),

      !connected && h("div", { className: "pp-agent-offline-box" },
        h("p", { className: "pp-agent-offline-label" }, "Start the local bridge in your project directory:"),
        h("div", { className: "pp-agent-cmd-row" },
          h("code", { className: "pp-agent-cmd mono" }, launchCmd),
          h("button", {
            type: "button",
            className: "pp-mini-btn",
            onClick: () => {
              navigator.clipboard?.writeText(launchCmd).then(() => {
                setCopiedCmd(true)
                setTimeout(() => setCopiedCmd(false), 1600)
              }).catch(() => {})
            }
          }, copiedCmd ? "Copied" : "Copy")
        )
      ),

      h("form", { className: "pp-agent-grid-2", onSubmit: handlePortSave },
        h("label", { className: "f" },
          h("span", null, "Bridge port"),
          h("div", { className: "pp-agent-inline" },
            h("input", {
              type: "number",
              min: 1024,
              max: 65535,
              className: "input mono",
              value: portInput,
              onChange: (e) => setPortInput(e.target.value)
            }),
            h("button", { type: "submit", className: "pp-mini-btn" }, "Connect")
          )
        ),
        h("label", { className: "f" },
          h("span", null, "Default mode"),
          h("select", {
            className: "input",
            value: config.mode,
            onChange: (e) => saveAgentConfig({ mode: e.target.value })
          },
            h("option", { value: "apply" }, "Apply edits to files"),
            h("option", { value: "plan" }, "Plan only (read-only)")
          )
        )
      ),

      h("div", { className: "pp-agent-cli-list" },
        h("span", { className: "pp-agent-subhead" }, "Detected local CLIs"),
        h("div", { className: "pp-agent-chips" },
          agents.map((a) => h("button", {
            type: "button",
            key: a.id,
            className: "pp-agent-chip",
            "aria-pressed": config.defaultAgent === a.id,
            title: a.path ? `${a.label} (${a.path})` : `${a.label} (not found on PATH)`,
            onClick: () => saveAgentConfig({ defaultAgent: a.id })
          },
            h("span", {
              className: "pp-agent-dot",
              "data-ok": a.available ? "true" : "false",
              "aria-hidden": true
            }),
            h("span", null, a.label)
          )),
          h("button", {
            type: "button",
            className: "pp-agent-chip",
            "aria-pressed": config.defaultAgent === "custom",
            onClick: () => saveAgentConfig({ defaultAgent: "custom" })
          },
            h("span", { className: "pp-agent-dot", "data-ok": config.customBinary ? "true" : "false", "aria-hidden": true }),
            h("span", null, "Custom CLI")
          )
        )
      ),

      h("div", { className: "pp-agent-grid-2" },
        h("label", { className: "f" },
          h("span", null, "Model override (optional)"),
          h("input", {
            type: "text",
            className: "input mono",
            placeholder: "CLI default",
            value: config.defaultModel,
            onChange: (e) => saveAgentConfig({ defaultModel: e.target.value })
          })
        ),
        config.defaultAgent === "custom" && h("label", { className: "f" },
          h("span", null, "Custom binary path"),
          h("input", {
            type: "text",
            className: "input mono",
            placeholder: "/usr/local/bin/my-cli",
            value: config.customBinary,
            onChange: (e) => saveAgentConfig({ customBinary: e.target.value })
          })
        )
      ),

      h("form", { className: "pp-agent-cwd-form", onSubmit: handleSaveMapping },
        h("label", { className: "f" },
          h("span", null, origin ? `Project folder for ${origin}` : "Default project folder"),
          h("div", { className: "pp-agent-inline" },
            h("input", {
              type: "text",
              className: "input mono",
              placeholder: health?.defaultCwd || "/Users/you/dev/your-app",
              value: cwdInput,
              onChange: (e) => setCwdInput(e.target.value)
            }),
            h("button", { type: "submit", className: "pp-mini-btn" }, "Save")
          )
        ),
        dirCheck && h("p", {
          className: dirCheck.ok ? "hint pp-agent-ok" : "hint pp-project-error",
          role: dirCheck.ok ? "status" : "alert"
        },
          dirCheck.ok
            ? (dirCheck.note || `Verified ${dirCheck.name}${dirCheck.branch ? ` · ${dirCheck.branch}` : ""}${dirCheck.framework ? ` · ${dirCheck.framework}` : ""}`)
            : dirCheck.error
        )
      ),

      Object.keys(config.projectMappings || {}).length > 0 && h("div", { className: "pp-agent-mappings" },
        h("span", { className: "pp-agent-subhead" }, "Saved site → folder mappings"),
        Object.entries(config.projectMappings).map(([siteOrigin, path]) => h("div", { className: "pp-agent-map-row", key: siteOrigin },
          h("span", { className: "mono pp-agent-map-origin" }, siteOrigin),
          h("span", { className: "mono pp-agent-map-path", title: path }, path),
          h("button", {
            type: "button",
            className: "pp-mini-icon pp-mini-danger",
            title: `Remove mapping for ${siteOrigin}`,
            onClick: () => saveProjectMapping(siteOrigin, "")
          }, "×")
        ))
      )
    )
  }

  // Interactive composer & live job runner for sending tracked Pixelpush
  // changes (or freeform requests) straight to a local CLI agent.
  function SendToAgentPanel({
    tabId,
    pageUrl,
    pageTitle,
    groups,
    domChanges,
    annotations,
    selectedElement,
    activeFrame,
    onOpenSettings,
    onToast
  }) {
    const [config, setConfig] = useState(null)
    const [health, setHealth] = useState(null)
    const [agentId, setAgentId] = useState("claude")
    const [mode, setMode] = useState("apply")
    const [cwdOverride, setCwdOverride] = useState("")
    const [prompt, setPrompt] = useState("")
    const [activeJob, setActiveJob] = useState(null)
    const [recentJobs, setRecentJobs] = useState([])
    const [showDiffs, setShowDiffs] = useState(false)
    const [showRecent, setShowRecent] = useState(false)
    const [error, setError] = useState("")
    const [busy, setBusy] = useState(false)
    const activeJobIdRef = useRef(null)

    useEffect(() => watchAgentConfig((cfg) => {
      setConfig(cfg)
      setAgentId(cfg.defaultAgent || "claude")
      setMode(cfg.mode || "apply")
    }), [])

    const refreshBridge = useCallback(async (port) => {
      const res = await checkBridgeHealth(port)
      setHealth(res)
      if (res?.ok) {
        const list = await listAgentJobs(res.port || port)
        if (list?.ok && Array.isArray(list.jobs)) {
          setRecentJobs(list.jobs.slice(0, 8))
        }
      }
    }, [])

    useEffect(() => {
      if (config?.port) refreshBridge(config.port)
    }, [config?.port, refreshBridge])

    // Listen for live SSE job events relayed from the service worker
    useEffect(() => {
      const onMsg = (msg) => {
        if (msg?.type !== "PP_AGENT_JOB_EVENT") return
        if (!activeJobIdRef.current || msg.jobId !== activeJobIdRef.current) return
        if (msg.event === "snapshot" || msg.event === "done") {
          setActiveJob(msg.payload)
          if (msg.event === "done") {
            setBusy(false)
            if (config?.port) {
              listAgentJobs(config.port).then((r) => {
                if (r?.ok && Array.isArray(r.jobs)) setRecentJobs(r.jobs.slice(0, 8))
              })
            }
          }
        } else if (msg.event === "step") {
          setActiveJob((prev) => prev ? { ...prev, steps: [...(prev.steps || []), msg.payload].slice(-40) } : prev)
        } else if (msg.event === "text") {
          setActiveJob((prev) => prev ? { ...prev, output: `${prev.output || ""}${msg.payload?.chunk || ""}` } : prev)
        } else if (msg.event === "status") {
          setActiveJob((prev) => prev ? { ...prev, status: msg.payload?.status || prev.status } : prev)
        }
      }
      chrome.runtime?.onMessage?.addListener(onMsg)
      return () => chrome.runtime?.onMessage?.removeListener(onMsg)
    }, [config?.port])

    // Safety poll while running in case service worker stream closes mid-job
    useEffect(() => {
      if (!activeJob || (activeJob.status !== "running" && activeJob.status !== "queued")) return
      const id = setInterval(async () => {
        if (!config?.port) return
        const res = await getAgentJob(config.port, activeJob.id)
        if (res?.ok && res.job) {
          setActiveJob(res.job)
          if (res.job.status !== "running" && res.job.status !== "queued") {
            setBusy(false)
          }
        }
      }, 2200)
      return () => clearInterval(id)
    }, [activeJob?.id, activeJob?.status, config?.port])

    const connected = Boolean(health?.ok)
    const agents = Array.isArray(health?.agents) ? health.agents : KNOWN_FALLBACK_AGENTS
    const effectiveCwd = cwdOverride.trim() || resolveProjectCwd(config, pageUrl, health?.defaultCwd || "")

    const visualChanges = buildVisualChangesFromGroups(groups, domChanges?.styleChanges)
    const textChanges = buildTextChangesFromGroups(groups, domChanges?.textChanges)
    const attrChanges = domChanges?.attrChanges || []
    const moveChanges = domChanges?.moveChanges || []
    const structuralChanges = domChanges?.structuralChanges || []
    const afsList = Array.isArray(annotations) ? annotations : []

    const styleCount = visualChanges.reduce((n, t) => n + t.changes.length, 0)
    const domCount = attrChanges.reduce((n, t) => n + t.changes.length, 0) + moveChanges.length + structuralChanges.length + textChanges.length
    const totalTracked = styleCount + domCount + afsList.length
    const canSend = connected && !busy && (totalTracked > 0 || prompt.trim().length > 0)

    const isRunning = Boolean(activeJob && (activeJob.status === "running" || activeJob.status === "queued"))

    async function handleDispatch() {
      if (!canSend || !config) return
      setError("")
      setBusy(true)
      setShowDiffs(false)

      const payload = {
        agent: agentId,
        binary: agentId === "custom" ? config.customBinary : undefined,
        customArgs: agentId === "custom" ? config.customArgs : undefined,
        model: config.defaultModel || undefined,
        mode,
        cwd: effectiveCwd || undefined,
        prompt: prompt.trim(),
        page: { url: pageUrl || "", title: pageTitle || "" },
        frame: activeFrame || null,
        selectedElement: selectedElement || null,
        visualChanges,
        textChanges,
        attrChanges,
        moveChanges,
        structuralChanges,
        annotations: afsList
      }

      const res = await dispatchToAgent(config.port, payload)
      if (!res?.ok || !res.job) {
        setBusy(false)
        setError(res?.error || "Could not start local CLI job.")
        return
      }
      activeJobIdRef.current = res.job.id
      setActiveJob(res.job)
      setPrompt("")
      onToast?.(`Sent to ${agentId}`)
    }

    async function handleCancel() {
      if (!activeJob || !config) return
      await cancelAgentJob(config.port, activeJob.id)
      setBusy(false)
    }

    async function handleRevert(jobId) {
      if (!config) return
      const res = await revertAgentJob(config.port, jobId)
      if (!res?.ok) {
        setError(res?.error || "Could not revert job.")
        return
      }
      if (res.job) setActiveJob(res.job)
      onToast?.(`Reverted ${res.reverted?.length || 0} file(s)`)
    }

    const activeAgentObj = agents.find((a) => a.id === agentId)
    const activeAgentLabel = agentId === "custom" ? (config?.customBinary || "Custom CLI") : (activeAgentObj?.label || agentId)

    return h("section", { className: "pp-agent-card", "aria-label": "Send to Local CLI" },
      h("div", { className: "pp-agent-card-head" },
        h("div", { className: "pp-agent-head-row" },
          h("span", {
            className: "conn-dot",
            "data-state": connected ? "connected" : "error",
            "aria-hidden": true
          }),
          h("span", { className: "pp-agent-card-title" }, "Send to Local CLI")
        ),
        h("div", { className: "pp-agent-head-actions" },
          !connected && h("button", {
            type: "button",
            className: "link-btn",
            onClick: () => config && refreshBridge(config.port)
          }, "Reconnect"),
          h("button", {
            type: "button",
            className: "link-btn",
            onClick: onOpenSettings
          }, connected ? "Settings" : "Setup")
        )
      ),

      !connected && h("p", { className: "pp-agent-offline-hint" },
        "Local bridge offline on 127.0.0.1:", config?.port || 58932, ". Run ",
        h("code", { className: "mono" }, "npm run bridge"),
        " or open Setup."
      ),

      connected && h("div", { className: "pp-agent-controls" },
        h("div", { className: "pp-agent-row" },
          h("select", {
            className: "pp-mini-select pp-agent-select",
            "aria-label": "Local CLI agent",
            value: agentId,
            disabled: isRunning,
            onChange: (e) => {
              setAgentId(e.target.value)
              saveAgentConfig({ defaultAgent: e.target.value })
            }
          },
            agents.map((a) => h("option", { key: a.id, value: a.id, disabled: !a.available },
              `${a.label}${a.available ? "" : " (not installed)"}`
            )),
            config?.customBinary && h("option", { value: "custom" }, `Custom (${config.customBinary})`)
          ),
          h("div", { className: "pp-agent-mode-seg", role: "group", "aria-label": "Execution mode" },
            h("button", {
              type: "button",
              className: "pp-mini-btn",
              "aria-pressed": mode === "apply",
              disabled: isRunning,
              onClick: () => setMode("apply")
            }, "Apply"),
            h("button", {
              type: "button",
              className: "pp-mini-btn",
              "aria-pressed": mode === "plan",
              disabled: isRunning,
              onClick: () => setMode("plan")
            }, "Plan")
          )
        ),

        h("div", { className: "pp-agent-cwd-row" },
          h("span", { className: "pp-agent-cwd-label" }, "Repo:"),
          h("input", {
            type: "text",
            className: "pp-field mono pp-agent-cwd-input",
            value: cwdOverride || effectiveCwd,
            disabled: isRunning,
            placeholder: "/path/to/local/repo",
            "aria-label": "Target local repository directory",
            onChange: (e) => setCwdOverride(e.target.value),
            onBlur: () => {
              if (cwdOverride.trim() && pageUrl) {
                saveProjectMapping(pageUrl, cwdOverride.trim())
              }
            }
          })
        ),

        h("textarea", {
          className: "pp-field pp-agent-prompt",
          rows: 2,
          disabled: isRunning,
          value: prompt,
          placeholder: totalTracked > 0
            ? "Optional extra instructions to send with tracked changes…"
            : "Describe requested changes for the local CLI…",
          onChange: (e) => setPrompt(e.target.value),
          onKeyDown: (e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSend) {
              e.preventDefault()
              handleDispatch()
            }
          }
        }),

        h("div", { className: "pp-agent-footer" },
          h("div", { className: "pp-agent-summary-pills" },
            styleCount > 0 && h("span", { className: "pp-agent-pill mono" }, `${styleCount} style`),
            domCount > 0 && h("span", { className: "pp-agent-pill mono" }, `${domCount} DOM`),
            afsList.length > 0 && h("span", { className: "pp-agent-pill mono" }, `${afsList.length} pin`),
            activeFrame && h("span", { className: "pp-agent-pill mono" }, activeFrame.name)
          ),
          isRunning
            ? h("button", {
                type: "button",
                className: "pp-btn-outline pp-danger",
                onClick: handleCancel
              }, "Cancel")
            : h("button", {
                type: "button",
                className: "btn btn-pill pp-agent-send",
                disabled: !canSend,
                onClick: handleDispatch
              }, totalTracked > 0 ? `Send ${totalTracked} to ${activeAgentLabel}` : `Send to ${activeAgentLabel}`)
        )
      ),

      error && h("p", { className: "pp-mcp-error", role: "alert" }, error),

      activeJob && h("div", { className: "pp-agent-job", "data-status": activeJob.status },
        h("div", { className: "pp-agent-job-head" },
          h("span", { className: "pp-agent-job-status" },
            activeJob.status === "running" || activeJob.status === "queued"
              ? `Running ${activeJob.agent}…`
              : activeJob.status === "done"
                ? `Done · ${activeJob.agent}`
                : activeJob.status === "cancelled"
                  ? "Cancelled"
                  : `Error · ${activeJob.agent}`
          ),
          activeJob.durationMs != null && h("span", { className: "mono pp-agent-job-time" },
            `${(activeJob.durationMs / 1000).toFixed(1)}s`
          )
        ),

        activeJob.steps?.length > 0 && h("div", { className: "pp-agent-steps mono" },
          activeJob.steps.slice(-4).map((st, idx) =>
            h("div", { className: "pp-agent-step", key: `${st.time}-${idx}` }, `› ${st.text}`)
          )
        ),

        activeJob.error && h("p", { className: "pp-mcp-error", role: "alert" }, activeJob.error),
        activeJob.summary && activeJob.status === "done" && h("p", { className: "pp-agent-job-summary" }, activeJob.summary),

        activeJob.filesChanged?.length > 0 && h("div", { className: "pp-agent-files" },
          h("div", { className: "pp-agent-files-head" },
            h("span", { className: "mono" }, `${activeJob.filesChanged.length} file(s) changed`),
            h("div", { className: "pp-agent-files-acts" },
              h("button", {
                type: "button",
                className: "link-btn",
                onClick: () => setShowDiffs((v) => !v)
              }, showDiffs ? "Hide diff" : "View diff"),
              activeJob.canRevert && h("button", {
                type: "button",
                className: "link-btn pp-agent-revert-btn",
                onClick: () => handleRevert(activeJob.id)
              }, "Revert"),
              tabId != null && h("button", {
                type: "button",
                className: "link-btn",
                onClick: () => chrome.tabs.reload(tabId).catch(() => {})
              }, "Reload page")
            )
          ),
          h("div", { className: "pp-agent-file-chips" },
            (activeJob.diffs || []).map((d) => h("span", { className: "pp-agent-file-chip mono", key: d.path },
              d.path,
              " ",
              h("span", { className: "pp-diff-add" }, `+${d.additions}`),
              " ",
              h("span", { className: "pp-diff-del" }, `−${d.deletions}`)
            ))
          ),
          showDiffs && h("div", { className: "pp-agent-diffs mono" },
            (activeJob.diffs || []).map((d) => h("pre", { className: "pp-agent-diff-pre", key: d.path }, d.patch || `(${d.status})`))
          )
        )
      ),

      recentJobs.length > 0 && h("div", { className: "pp-agent-recent" },
        h("button", {
          type: "button",
          className: "pp-dom-attrs-toggle",
          "aria-expanded": showRecent,
          onClick: () => setShowRecent((v) => !v)
        }, `${showRecent ? "▾" : "▸"} Recent CLI runs (${recentJobs.length})`),
        showRecent && h("div", { className: "pp-agent-recent-list" },
          recentJobs.map((j) => h("button", {
            type: "button",
            className: "pp-agent-recent-row",
            key: j.id,
            onClick: () => {
              activeJobIdRef.current = j.id
              setActiveJob(j)
            }
          },
            h("span", { className: "pp-agent-recent-agent mono" }, j.agent),
            h("span", { className: "pp-agent-recent-summary" }, j.summary || j.promptPreview || j.status),
            h("span", { className: "pp-agent-recent-state mono", "data-status": j.status }, j.status)
          ))
        )
      )
    )
  }

  return { LocalAgentSettings, SendToAgentPanel }
}
