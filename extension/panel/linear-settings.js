import { activateWorkspace, connectWorkspace, disconnectWorkspace } from "../linear/connection.js"
import { issuePriorities, setFilingSetting } from "../linear/filing-settings.js"

// The distributed panel bundle owns React and supplies its createElement and hooks.
export function createLinearSettings({ createElement: h, useRef, useState }) {
  function WorkspaceKeyForm({ replacement, onDone, onCancel, label = "Connect" }) {
    const [key, setKey] = useState("")
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState("")
    const pending = useRef(false)

    async function submit(event) {
      event.preventDefault()
      if (pending.current || !key.trim()) return
      pending.current = true
      setSaving(true)
      setError("")
      try {
        const name = await connectWorkspace(key, replacement)
        setKey("")
        onDone(name)
      } catch (error) {
        setError(error.message)
      } finally {
        pending.current = false
        setSaving(false)
      }
    }

    return h("form", { className: "pp-linear-key-form", onSubmit: submit },
      h("p", { className: "hint" }, replacement ? `Replace the key for ${replacement.name}.` : [
        "Create a personal API key in ",
        h("a", { key: "docs", href: "https://linear.app/docs/api-and-webhooks#api-keys", target: "_blank", rel: "noreferrer" }, "Linear’s Security & Access settings"),
        ". Keys are saved in this browser profile."
      ]),
      h("label", { className: "f" },
        h("span", null, "Personal API key"),
        h("input", {
          className: "input mono", type: "password", placeholder: "lin_api_…", autoComplete: "off",
          spellCheck: false, value: key, disabled: saving, "aria-invalid": !!error,
          onChange: (event) => { setKey(event.target.value); setError("") }
        })
      ),
      error && h("p", { className: "pp-linear-error hint", role: "alert" }, error),
      h("div", { className: "pp-linear-actions" },
        h("button", { type: "submit", className: "btn btn-pill", disabled: saving || !key.trim() },
          saving ? "Checking key…" : replacement ? "Save new key" : label),
        onCancel && h("button", { type: "button", className: "link-btn", disabled: saving, onClick: onCancel }, "Cancel")
      )
    )
  }

  function LinearSettings({ connections, connectionError, settings, onSettingChange, disabled }) {
    const [editor, setEditor] = useState(null)
    const [confirmRemove, setConfirmRemove] = useState(null)
    const [pending, setPending] = useState(false)
    const [message, setMessage] = useState("")
    const [error, setError] = useState("")
    const { workspaces, activeOrgId } = connections

    async function run(action, success) {
      setPending(true)
      setError("")
      setMessage("")
      try {
        await action()
        setMessage(success)
        setConfirmRemove(null)
      } catch (error) {
        setError(error.message)
      } finally {
        setPending(false)
      }
    }

    function edit(value) {
      setEditor(value)
      setConfirmRemove(null)
      setError("")
      setMessage("")
    }

    function changeSetting(setting, value) {
      const previous = settings[setting]
      onSettingChange(setting, value)
      run(async () => {
        try {
          await setFilingSetting(setting, value)
        } catch (error) {
          onSettingChange(setting, previous)
          throw error
        }
      }, "Default saved.")
    }

    function priority(label, setting) {
      return h("label", { className: "f pp-filing-priority" }, h("span", null, label),
        h("select", {
          className: "input", value: settings[setting], disabled: pending,
          onChange: (event) => changeSetting(setting, Number(event.target.value))
        }, issuePriorities.map((name, value) => h("option", { key: value, value }, name)))
      )
    }

    function toggle(label, setting) {
      return h("label", { className: "f settings-toggle" },
        h("input", {
          type: "checkbox", checked: settings[setting], disabled: pending,
          onChange: (event) => changeSetting(setting, event.target.checked)
        }),
        h("span", null, label)
      )
    }

    const rowDisabled = disabled || pending || !!editor || !!connectionError
    return h("div", { className: "pp-filing-settings" },
      h("section", { "aria-labelledby": "pp-workspaces-heading" },
        h("h2", { className: "list-title", id: "pp-workspaces-heading" }, "Linear workspaces"),
        h("p", { className: "hint" }, "The active workspace is used in the side panel and for new captures."),
        connectionError && h("p", { className: "pp-linear-error hint", role: "alert" }, connectionError),
        workspaces.length ? h("ul", { className: "pp-linear-workspaces" }, workspaces.map((ws) =>
          h("li", { key: ws.orgId },
            h("div", { className: "pp-linear-workspace-name" },
              h("strong", null, ws.name),
              ws.orgId === activeOrgId && h("span", { className: "hint" }, "Active")
            ),
            ws.accountName && h("span", { className: "hint pp-linear-account" }, ws.accountName),
            h("div", { className: "pp-linear-actions" },
              ws.orgId !== activeOrgId && h("button", {
                type: "button", className: "link-btn", disabled: rowDisabled,
                onClick: () => run(() => activateWorkspace(ws.orgId), `${ws.name} is active.`),
                "aria-label": `Use ${ws.name}`
              }, "Make active"),
              h("button", { type: "button", className: "link-btn", disabled: rowDisabled,
                "aria-label": `Replace key for ${ws.name}`, onClick: () => edit(ws)
              }, "Replace key"),
              h("button", { type: "button", className: "link-btn", disabled: rowDisabled,
                "aria-label": `Remove ${ws.name}`, onClick: () => { edit(null); setConfirmRemove(ws.orgId) }
              }, "Remove")
            ),
            confirmRemove === ws.orgId && h("div", { className: "pp-linear-confirm" },
              h("p", { className: "hint" }, `Remove the saved key for ${ws.name} from this browser?`),
              h("div", { className: "pp-linear-actions" },
                h("button", { type: "button", className: "btn btn-pill", disabled: rowDisabled,
                  onClick: () => run(() => disconnectWorkspace(ws), `${ws.name} was removed.`)
                }, "Remove workspace"),
                h("button", { type: "button", className: "link-btn", disabled: pending, onClick: () => setConfirmRemove(null) }, "Cancel")
              )
            )
          )
        )) : h("p", { className: "hint" }, "No workspaces connected."),
        editor ? h(WorkspaceKeyForm, {
          key: editor.orgId ?? "add", replacement: editor.orgId ? editor : null, label: "Connect workspace",
          onDone: (name) => { setEditor(null); setMessage(`${name} connected.`) },
          onCancel: () => setEditor(null)
        }) : h("button", { type: "button", className: "btn btn-pill", disabled: rowDisabled, onClick: () => edit({}) }, "Add workspace")
      ),
      h("section", { "aria-labelledby": "pp-filing-defaults-heading" },
        h("h2", { className: "list-title", id: "pp-filing-defaults-heading" }, "Filing defaults"),
        priority("Side-panel issue priority", "panelPriority"),
        priority("Quick capture priority", "capturePriority"),
        toggle("Attach the full window to element and area captures", "captureFullWindow"),
        toggle("Include console logs in quick captures", "captureConsole"),
        toggle("Include failed requests in quick captures", "captureNetwork")
      ),
      message && h("p", { className: "hint", role: "status" }, message),
      error && h("p", { className: "hint pp-linear-error", role: "alert" }, error)
    )
  }

  return { LinearSettings, WorkspaceKeyForm }
}
