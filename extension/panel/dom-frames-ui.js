// React UI components for Pixelpush's opt-in Viewport Frames menu and live
// DOM & Attribute editor. Styled with Pixelpush's Ultraviolet design tokens.
import { MAX_FRAMES, MIN_FRAME_SIDE, PRESET_GROUPS } from "../dom/presets.js"

function sendToTab(tabId, message) {
  if (tabId == null) return Promise.resolve(null)
  return chrome.tabs.sendMessage(tabId, message).catch(() => null)
}

export function createDomFramesUi({ createElement: h, useEffect, useRef, useState }) {
  // Compact Frames control + Airship-style NEW FRAME popover for the Design bar.
  // Regular view stays the untouched default until the user adds a frame.
  function FramesBarControl({ tabId, frameState, onFrameStateChange }) {
    const [open, setOpen] = useState(false)
    const [openGroup, setOpenGroup] = useState("phone")
    const [customW, setCustomW] = useState("1280")
    const [customH, setCustomH] = useState("800")
    const wrapRef = useRef(null)

    const active = Boolean(frameState?.active)
    const frames = Array.isArray(frameState?.frames) ? frameState.frames : []
    const interactMode = Boolean(frameState?.interactMode)

    useEffect(() => {
      if (!open) return
      const onDocClick = (e) => {
        if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
      }
      const onKey = (e) => {
        if (e.key === "Escape") {
          e.stopPropagation()
          setOpen(false)
        }
      }
      document.addEventListener("mousedown", onDocClick)
      document.addEventListener("keydown", onKey)
      return () => {
        document.removeEventListener("mousedown", onDocClick)
        document.removeEventListener("keydown", onKey)
      }
    }, [open])

    async function runFrameCmd(msg) {
      const res = await sendToTab(tabId, msg)
      if (res?.state) onFrameStateChange?.(res.state)
    }

    function addPreset(preset) {
      runFrameCmd({ type: "pp-frames:add", options: { presetId: preset.id } })
      setOpen(false)
    }

    function commitCustom(e) {
      e?.preventDefault()
      const width = Math.max(MIN_FRAME_SIDE, parseInt(customW, 10) || 0)
      const height = Math.max(MIN_FRAME_SIDE, parseInt(customH, 10) || 0)
      if (width < MIN_FRAME_SIDE || height < MIN_FRAME_SIDE) return
      runFrameCmd({ type: "pp-frames:add", options: { width, height, name: `${width} × ${height}` } })
      setOpen(false)
    }

    return h("div", { className: "pp-frames-ctrl", ref: wrapRef },
      h("button", {
        type: "button",
        className: "afs-pill pp-frames-trigger",
        "aria-expanded": open,
        "aria-pressed": active,
        title: active
          ? "Manage viewport frames or return to regular view"
          : "Add phone, tablet, or desktop viewport frames (regular view is default)",
        onClick: () => setOpen((v) => !v)
      }, active ? `Frames · ${frames.length}` : "Frames"),

      open && h("div", { className: "pp-frames-popover", role: "dialog", "aria-label": "Viewport frames" },
        active && h("div", { className: "pp-frames-active-box" },
          h("div", { className: "pp-frames-active-head" },
            h("span", { className: "pp-frames-kicker" }, `ACTIVE FRAMES (${frames.length}/${MAX_FRAMES})`),
            h("div", { className: "pp-frames-active-btns" },
              h("button", {
                type: "button",
                className: "pp-mini-btn",
                onClick: () => runFrameCmd({ type: "pp-frames:fit" })
              }, "Fit"),
              h("button", {
                type: "button",
                className: "pp-mini-btn",
                "aria-pressed": interactMode,
                onClick: () => runFrameCmd({ type: "pp-frames:set-interact", interact: !interactMode })
              }, interactMode ? "Browse" : "Edit"),
              h("button", {
                type: "button",
                className: "pp-mini-btn pp-mini-btn-accent",
                onClick: () => {
                  runFrameCmd({ type: "pp-frames:exit" })
                  setOpen(false)
                }
              }, "Regular view")
            )
          ),
          h("div", { className: "pp-frames-list" },
            frames.map((f) => h("div", { className: "pp-frames-item", key: f.id },
              h("div", { className: "pp-frames-item-meta" },
                h("span", { className: "pp-frames-item-name" }, f.name),
                h("span", { className: "pp-frames-item-dim mono" }, `${f.width} × ${f.height}`)
              ),
              h("div", { className: "pp-frames-item-acts" },
                h("button", {
                  type: "button",
                  className: "pp-mini-icon",
                  title: "Rotate frame",
                  "aria-label": `Rotate ${f.name}`,
                  onClick: () => runFrameCmd({ type: "pp-frames:rotate", frameId: f.id })
                }, "↻"),
                h("button", {
                  type: "button",
                  className: "pp-mini-icon",
                  title: "Reload frame",
                  "aria-label": `Reload ${f.name}`,
                  onClick: () => runFrameCmd({ type: "pp-frames:reload", frameId: f.id })
                }, "⟳"),
                h("button", {
                  type: "button",
                  className: "pp-mini-icon pp-mini-danger",
                  title: "Remove frame",
                  "aria-label": `Remove ${f.name}`,
                  onClick: () => runFrameCmd({ type: "pp-frames:remove", frameId: f.id })
                }, "✕")
              )
            ))
          )
        ),

        h("div", { className: "pp-frames-kicker" }, "NEW FRAME"),
        h("div", { className: "pp-frames-groups" },
          PRESET_GROUPS.map((group) => {
            const isOpen = openGroup === group.id
            return h("div", { className: "pp-frames-group", key: group.id },
              h("button", {
                type: "button",
                className: "pp-frames-group-btn",
                "aria-expanded": isOpen,
                onClick: () => setOpenGroup(isOpen ? "" : group.id)
              },
                h("span", { className: "pp-frames-chev", "aria-hidden": true }, isOpen ? "▾" : "▸"),
                h("span", null, group.label)
              ),
              isOpen && h("div", { className: "pp-frames-presets" },
                group.presets.map((preset) => h("button", {
                  type: "button",
                  key: preset.id,
                  className: "pp-frames-preset-row",
                  disabled: frames.length >= MAX_FRAMES,
                  onClick: () => addPreset(preset)
                },
                  h("span", { className: "pp-frames-preset-label" }, preset.label),
                  h("span", { className: "pp-frames-preset-dim mono" }, `${preset.width} × ${preset.height}`)
                ))
              )
            )
          })
        ),

        h("form", { className: "pp-frames-custom", onSubmit: commitCustom },
          h("input", {
            type: "number",
            min: MIN_FRAME_SIDE,
            className: "pp-field mono pp-frames-num",
            "aria-label": "Custom width",
            value: customW,
            onChange: (e) => setCustomW(e.target.value)
          }),
          h("span", { className: "pp-frames-x", "aria-hidden": true }, "×"),
          h("input", {
            type: "number",
            min: MIN_FRAME_SIDE,
            className: "pp-field mono pp-frames-num",
            "aria-label": "Custom height",
            value: customH,
            onChange: (e) => setCustomH(e.target.value)
          }),
          h("button", {
            type: "submit",
            className: "btn btn-pill pp-frames-set",
            disabled: frames.length >= MAX_FRAMES
          }, "Set")
        )
      )
    )
  }

  // Live DOM & Attributes editor section embedded in the Design tab.
  function DomEditorSection({ tabId, selection, domChanges, onSync }) {
    const [insertTag, setInsertTag] = useState("div")
    const [newAttrName, setNewAttrName] = useState("")
    const [newAttrVal, setNewAttrVal] = useState("")
    const [dragReorder, setDragReorder] = useState(false)
    const [expandedAttrs, setExpandedAttrs] = useState(true)

    if (!selection) return null

    const canUndo = Boolean(domChanges?.canUndo)
    const canRedo = Boolean(domChanges?.canRedo)

    async function callDom(msg) {
      const res = await sendToTab(tabId, msg)
      if (res) onSync?.(res)
      return res
    }

    function addCustomAttr(e) {
      e.preventDefault()
      const name = newAttrName.trim()
      if (!name || !/^[a-zA-Z_:][-a-zA-Z0-9_.:]*$/.test(name)) return
      callDom({ type: "pp-dom:set-attr", attribute: name, value: newAttrVal })
      setNewAttrName("")
      setNewAttrVal("")
    }

    return h("section", { className: "pp-dom-section", "aria-label": "DOM and Attributes" },
      h("div", { className: "pp-dom-head" },
        h("div", { className: "pp-dom-title-wrap" },
          h("span", { className: "pp-dom-title" }, "DOM & Attributes"),
          selection.frame && h("span", { className: "pp-dom-frame-chip mono" },
            `${selection.frame.name} · ${selection.frame.width}×${selection.frame.height}`
          )
        ),
        h("div", { className: "pp-dom-hist" },
          h("button", {
            type: "button",
            className: "pp-mini-btn",
            disabled: !canUndo,
            title: "Undo DOM edit (⌘Z)",
            onClick: () => callDom({ type: "pp-dom:undo" })
          }, "Undo"),
          h("button", {
            type: "button",
            className: "pp-mini-btn",
            disabled: !canRedo,
            title: "Redo DOM edit (⇧⌘Z)",
            onClick: () => callDom({ type: "pp-dom:redo" })
          }, "Redo")
        )
      ),

      h("div", { className: "pp-dom-actions-grid", role: "group", "aria-label": "DOM actions" },
        h("button", {
          type: "button",
          className: "pp-mini-btn",
          disabled: !selection.canEditText,
          title: selection.canEditText ? "Edit text directly on page" : "Select a leaf text element to edit text",
          onClick: () => callDom({ type: "pp-dom:edit-text" })
        }, "Edit text"),
        h("button", {
          type: "button",
          className: "pp-mini-btn",
          title: "Duplicate element (⌘D)",
          onClick: () => callDom({ type: "pp-dom:duplicate-node" })
        }, "Duplicate"),
        h("button", {
          type: "button",
          className: "pp-mini-btn",
          disabled: !selection.canMoveUp,
          title: "Move before previous sibling",
          onClick: () => callDom({ type: "pp-dom:move-node", direction: "up" })
        }, "Move ↑"),
        h("button", {
          type: "button",
          className: "pp-mini-btn",
          disabled: !selection.canMoveDown,
          title: "Move after next sibling",
          onClick: () => callDom({ type: "pp-dom:move-node", direction: "down" })
        }, "Move ↓"),
        h("button", {
          type: "button",
          className: "pp-mini-btn",
          "aria-pressed": dragReorder,
          title: "Click another element on the page to move this element beside it",
          onClick: async () => {
            const next = !dragReorder
            setDragReorder(next)
            await callDom({ type: "pp-dom:set-drag-reorder", active: next })
          }
        }, dragReorder ? "Drop target…" : "Reposition"),
        h("button", {
          type: "button",
          className: "pp-mini-btn",
          "aria-pressed": selection.isHidden,
          title: "Toggle element visibility",
          onClick: () => callDom({ type: "pp-dom:toggle-hide" })
        }, selection.isHidden ? "Show" : "Hide"),
        h("button", {
          type: "button",
          className: "pp-mini-btn pp-mini-danger",
          title: "Remove element from live DOM (undoable)",
          onClick: () => callDom({ type: "pp-dom:delete-node" })
        }, "Delete")
      ),

      h("div", { className: "pp-dom-insert-row" },
        h("label", { className: "pp-dom-sublabel", htmlFor: "pp-insert-tag" }, "Insert"),
        h("select", {
          id: "pp-insert-tag",
          className: "pp-mini-select",
          value: insertTag,
          onChange: (e) => setInsertTag(e.target.value)
        },
          ["div", "p", "span", "button", "a", "h2", "h3", "section", "img"].map((t) =>
            h("option", { key: t, value: t }, `<${t}>`)
          )
        ),
        h("button", {
          type: "button",
          className: "pp-mini-btn",
          onClick: () => callDom({ type: "pp-dom:insert-child", tagName: insertTag })
        }, "+ Insert child")
      ),

      h("div", { className: "pp-dom-attrs-wrap" },
        h("button", {
          type: "button",
          className: "pp-dom-attrs-toggle",
          "aria-expanded": expandedAttrs,
          onClick: () => setExpandedAttrs((v) => !v)
        }, `${expandedAttrs ? "▾" : "▸"} Attributes (${(selection.attrs || []).filter((a) => a.value !== null).length})`),

        expandedAttrs && h("div", { className: "pp-dom-attrs-list" },
          (selection.attrs || []).map((attr) => h("div", { className: "pp-dom-attr-row", key: `${selection.selectorPath}:${attr.name}` },
            h("label", { className: "pp-dom-attr-name mono", title: attr.name }, attr.name),
            h("input", {
              type: "text",
              className: "pp-field mono pp-dom-attr-input",
              "data-edited": attr.edited ? "true" : undefined,
              defaultValue: attr.value ?? "",
              placeholder: attr.value === null ? "(unset)" : "",
              onBlur: (e) => {
                const val = e.target.value
                if (val === "" && attr.value === null) return
                if (val !== (attr.value ?? "")) {
                  callDom({ type: "pp-dom:set-attr", attribute: attr.name, value: val })
                }
              },
              onKeyDown: (e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  e.currentTarget.blur()
                }
              }
            }),
            attr.edited && h("button", {
              type: "button",
              className: "pp-mini-icon",
              title: `Revert ${attr.name}`,
              "aria-label": `Revert ${attr.name}`,
              onClick: () => callDom({ type: "pp-dom:set-attr", attribute: attr.name, value: attr.original })
            }, "↺"),
            attr.value !== null && h("button", {
              type: "button",
              className: "pp-mini-icon pp-mini-danger",
              title: `Remove ${attr.name}`,
              "aria-label": `Remove ${attr.name}`,
              onClick: () => callDom({ type: "pp-dom:set-attr", attribute: attr.name, value: null })
            }, "×")
          )),

          h("form", { className: "pp-dom-add-attr", onSubmit: addCustomAttr },
            h("input", {
              type: "text",
              className: "pp-field mono",
              placeholder: "attr-name",
              "aria-label": "New attribute name",
              value: newAttrName,
              onChange: (e) => setNewAttrName(e.target.value)
            }),
            h("input", {
              type: "text",
              className: "pp-field mono",
              placeholder: "value",
              "aria-label": "New attribute value",
              value: newAttrVal,
              onChange: (e) => setNewAttrVal(e.target.value)
            }),
            h("button", {
              type: "submit",
              className: "pp-mini-btn",
              disabled: !newAttrName.trim()
            }, "+ Add")
          )
        )
      )
    )
  }

  // Displays tracked DOM edits (attributes, moves, deletes/duplicates/inserts, text)
  // inside the Changes tab alongside style edits.
  function DomChangesSection({ domChanges }) {
    if (!domChanges || !domChanges.totalCount) return null
    const { attrChanges = [], moveChanges = [], structuralChanges = [], textChanges = [] } = domChanges

    return h("div", { className: "pp-dom-changes-group" },
      h("p", { className: "pp-dom-changes-head" }, `DOM & Structure (${domChanges.totalCount})`),

      attrChanges.map((item) => h("div", { className: "pp-change-card pp-dom-change-card", key: item.id },
        h("div", { className: "pp-change-sel mono" }, item.selectorPath),
        item.changes.map((c) => h("div", { className: "pp-change-line", key: c.attribute },
          h("span", { className: "pp-dot-amber", "aria-hidden": true }),
          h("span", { className: "pp-change-prop mono" }, `@${c.attribute}`),
          h("span", { className: "pp-from mono" }, c.from === null ? "(unset)" : c.from),
          h("span", { className: "pp-arrow" }, "→"),
          h("span", { className: "pp-change-to mono" }, c.to === null ? "(removed)" : c.to)
        ))
      )),

      moveChanges.map((m) => h("div", { className: "pp-change-card pp-dom-change-card", key: m.id },
        h("div", { className: "pp-change-sel mono" }, m.selectorPath),
        h("div", { className: "pp-change-line" },
          h("span", { className: "pp-dot-amber", "aria-hidden": true }),
          h("span", { className: "pp-change-prop" }, "Moved"),
          h("span", { className: "pp-change-to mono" }, `→ ${m.newParentSelector} [#${m.toIndex}]`)
        )
      )),

      structuralChanges.map((s) => h("div", { className: "pp-change-card pp-dom-change-card", key: s.id },
        h("div", { className: "pp-change-sel mono" }, s.selectorPath),
        h("div", { className: "pp-change-line" },
          h("span", { className: "pp-dot-amber", "aria-hidden": true }),
          h("span", { className: "pp-change-prop" }, s.op === "delete" ? "Deleted" : s.op === "duplicate" ? "Duplicated" : "Inserted"),
          h("span", { className: "pp-change-to mono" }, `<${s.tagName}>`)
        )
      )),

      textChanges.map((t) => h("div", { className: "pp-change-card pp-dom-change-card", key: t.id },
        h("div", { className: "pp-change-sel mono" }, t.selectorPath),
        h("div", { className: "pp-change-line" },
          h("span", { className: "pp-dot-amber", "aria-hidden": true }),
          h("span", { className: "pp-change-prop" }, "Text"),
          h("span", { className: "pp-from" }, t.from.slice(0, 48)),
          h("span", { className: "pp-arrow" }, "→"),
          h("span", { className: "pp-change-to" }, t.to.slice(0, 48))
        )
      ))
    )
  }

  return { FramesBarControl, DomEditorSection, DomChangesSection }
}
