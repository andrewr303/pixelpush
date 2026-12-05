// Interactive nested Box Model editor (Margin / Border / Padding / Content)
// for the top of Pixelpush's Design Edit panel. Ported from Airship's
// css-box-model interactions and adapted to Pixelpush's dark Ultraviolet UI.

const ZERO_WIDTH_RE = /^(0(\.0+)?([a-z%]+)?|none)$/i
const VALID_LENGTH_RE = /^-?(\d+(\.\d+)?|\.\d+)(px|rem|em|%|vw|vh|ch|vmin|vmax)?$/i
const VALID_BORDER_LENGTH_RE = /^(\d+(\.\d+)?|\.\d+)(px|rem|em|vw|vh|ch)?$/i
const BORDER_KEYWORDS = new Set(["thin", "medium", "thick"])
const MARGIN_KEYWORDS = new Set(["auto"])

export const BOX_RINGS = [
  {
    id: "margin",
    label: "MARGIN",
    props: {
      top: "marginTop",
      right: "marginRight",
      bottom: "marginBottom",
      left: "marginLeft"
    },
    shorthand: "margin",
    allowNegative: true,
    allowPercent: true
  },
  {
    id: "border",
    label: "BORDER",
    props: {
      top: "borderTopWidth",
      right: "borderRightWidth",
      bottom: "borderBottomWidth",
      left: "borderLeftWidth"
    },
    shorthand: "borderWidth",
    allowNegative: false,
    allowPercent: false
  },
  {
    id: "padding",
    label: "PADDING",
    props: {
      top: "paddingTop",
      right: "paddingRight",
      bottom: "paddingBottom",
      left: "paddingLeft"
    },
    shorthand: "padding",
    allowNegative: false,
    allowPercent: true
  }
]

const SIDES = ["top", "right", "bottom", "left"]
const OPPOSITE_SIDE = { top: "bottom", bottom: "top", left: "right", right: "left" }

export function splitShorthand(raw) {
  const parts = String(raw || "0px").trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { top: "0px", right: "0px", bottom: "0px", left: "0px" }
  const top = parts[0]
  const right = parts[1] ?? top
  const bottom = parts[2] ?? top
  const left = parts[3] ?? right
  return { top, right, bottom, left }
}

export function parseBoxSides(styles, editedProps, ring) {
  const fallback = splitShorthand(styles?.[ring.shorthand])
  const out = {}
  for (const side of SIDES) {
    const prop = ring.props[side]
    const edited = editedProps?.get?.(prop)
    const original = styles?.[prop] || fallback[side] || "0px"
    const current = edited ? edited.current : original
    out[side] = {
      prop,
      original,
      current,
      edited: Boolean(edited && edited.current !== edited.original)
    }
  }
  return out
}

export function formatBoxDisplay(value) {
  const raw = String(value ?? "").trim()
  if (!raw) return "0"
  if (raw === "auto") return "auto"
  const pxMatch = raw.match(/^(-?(?:\d+(?:\.\d+)?|\.\d+))px$/i)
  if (pxMatch) {
    const num = Math.round(parseFloat(pxMatch[1]) * 100) / 100
    return Object.is(num, -0) ? "0" : String(num)
  }
  return raw
}

export function formatContentDim(value) {
  const raw = String(value ?? "").trim()
  if (!raw || raw === "auto") return "auto"
  const num = parseFloat(raw)
  if (Number.isNaN(num)) return raw
  const rounded = Math.round(num * 100) / 100
  return String(rounded)
}

export function normalizeBoxInput(raw, ringId) {
  const trimmed = String(raw ?? "").trim().toLowerCase()
  if (!trimmed) return "0px"
  if (ringId === "margin" && MARGIN_KEYWORDS.has(trimmed)) return trimmed
  if (ringId === "border" && BORDER_KEYWORDS.has(trimmed)) return trimmed

  const re = ringId === "border" ? VALID_BORDER_LENGTH_RE : VALID_LENGTH_RE
  if (!re.test(trimmed)) return null

  const hasUnit = /[a-z%]$/i.test(trimmed)
  let num = parseFloat(trimmed)
  if (Number.isNaN(num)) return null
  if (ringId !== "margin" && num < 0) num = 0
  num = Math.round(num * 100) / 100
  if (Object.is(num, -0)) num = 0
  if (hasUnit) {
    const unit = trimmed.match(/[a-z%]+$/i)[0]
    return `${num}${unit}`
  }
  return `${num}px`
}

export function needsBorderStyleEnable(ringId, nextValue, currentBorderStyle) {
  if (ringId !== "border") return false
  const clean = String(nextValue || "").trim()
  if (!clean || ZERO_WIDTH_RE.test(clean)) return false
  const style = String(currentBorderStyle || "").trim().toLowerCase()
  return style === "" || style === "none"
}

export function createBoxModelEditor({ createElement: h, useEffect, useRef, useState }) {
  function SideCell({ ring, side, entry, onCommit, onRevert, onScrubState }) {
    const [focused, setFocused] = useState(false)
    const [draft, setDraft] = useState(() => formatBoxDisplay(entry.current))
    const inputRef = useRef(null)
    const scrubRef = useRef(null)

    useEffect(() => {
      if (!focused) setDraft(formatBoxDisplay(entry.current))
    }, [entry.current, focused])

    function commitDraft(raw, opts = {}) {
      const normalized = normalizeBoxInput(raw, ring.id)
      if (normalized === null) {
        setDraft(formatBoxDisplay(entry.current))
        return
      }
      setDraft(formatBoxDisplay(normalized))
      if (normalized !== entry.current || opts.mirror || opts.allSides) {
        onCommit(ring, side, normalized, opts)
      }
    }

    function nudge(delta) {
      const currentRaw = focused ? draft : entry.current
      const num = parseFloat(currentRaw)
      const base = Number.isNaN(num) ? 0 : num
      const unitMatch = String(currentRaw).trim().match(/(px|rem|em|%|vw|vh|ch)$/i)
      const unit = unitMatch ? unitMatch[1] : "px"
      const nextNum = ring.allowNegative ? base + delta : Math.max(0, base + delta)
      const rounded = Math.round(nextNum * 100) / 100
      const formatted = `${rounded}${unit}`
      setDraft(formatBoxDisplay(formatted))
      onCommit(ring, side, formatted, {})
    }

    function onPointerDown(e) {
      if (e.altKey && entry.edited) {
        e.preventDefault()
        e.stopPropagation()
        onRevert(entry.prop)
        return
      }
      if (focused) return
      const startX = e.clientX
      const baseNum = parseFloat(entry.current)
      const startVal = Number.isNaN(baseNum) ? 0 : baseNum
      let dragging = false

      const onMove = (ev) => {
        const dx = ev.clientX - startX
        if (!dragging && Math.abs(dx) < 4) return
        if (!dragging) {
          dragging = true
          scrubRef.current = true
          onScrubState?.(true)
        }
        const step = ev.shiftKey ? 10 : 1
        const rawNext = startVal + Math.round(dx / 2) * step
        const clamped = ring.allowNegative ? rawNext : Math.max(0, rawNext)
        const nextStr = `${clamped}px`
        setDraft(String(clamped))
        onCommit(ring, side, nextStr, {
          mirror: ev.altKey && !ev.shiftKey,
          allSides: ev.altKey && ev.shiftKey
        })
      }

      const onUp = () => {
        window.removeEventListener("pointermove", onMove, true)
        window.removeEventListener("pointerup", onUp, true)
        if (dragging) {
          onScrubState?.(false)
          setTimeout(() => { scrubRef.current = false }, 0)
        }
      }

      window.addEventListener("pointermove", onMove, true)
      window.addEventListener("pointerup", onUp, true)
    }

    const propLabel = `${ring.id}-${side}`
    const title = entry.edited
      ? `${propLabel}: ${entry.current} (edited from ${entry.original}) — Click to edit, drag to scrub, ↑/↓ nudge, Alt+Click to reset`
      : `${propLabel}: ${entry.current} — Click to edit, drag to scrub, ↑/↓ nudge (Shift ×10, Alt+Enter mirrors opposite side)`

    return h("span", { className: "pp-bm-cell", "data-side": side },
      h("input", {
        ref: inputRef,
        type: "text",
        inputMode: "decimal",
        className: "pp-bm-input mono",
        "aria-label": propLabel,
        title,
        "data-edited": entry.edited ? "true" : undefined,
        value: draft,
        onPointerDown,
        onFocus: (e) => {
          if (scrubRef.current) {
            e.target.blur()
            return
          }
          setFocused(true)
          requestAnimationFrame(() => e.target.select())
        },
        onChange: (e) => setDraft(e.target.value),
        onBlur: (e) => {
          setFocused(false)
          commitDraft(e.target.value)
        },
        onKeyDown: (e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault()
            const step = e.shiftKey ? 10 : 1
            nudge(e.key === "ArrowUp" ? step : -step)
            return
          }
          if (e.key === "Enter") {
            e.preventDefault()
            commitDraft(e.currentTarget.value, {
              mirror: e.altKey && !e.shiftKey,
              allSides: e.altKey && e.shiftKey
            })
            e.currentTarget.blur()
            return
          }
          if (e.key === "Escape") {
            e.preventDefault()
            setDraft(formatBoxDisplay(entry.current))
            e.currentTarget.blur()
          }
        }
      })
    )
  }

  return function BoxModelEditor({ styles, elementId, editedProps, onStyleEdit, onUndo }) {
    const [scrubbing, setScrubbing] = useState(false)
    const [editingDim, setEditingDim] = useState(null) // "width" | "height" | null
    const [dimDraft, setDimDraft] = useState("")

    if (!styles || elementId == null) return null

    const ringsData = BOX_RINGS.map((ring) => ({
      ring,
      sides: parseBoxSides(styles, editedProps, ring)
    }))

    const borderStyleEntry = editedProps?.get?.("borderStyle")
    const currentBorderStyle = borderStyleEntry ? borderStyleEntry.current : (styles.borderStyle || "none")

    const widthEdited = editedProps?.get?.("width")
    const heightEdited = editedProps?.get?.("height")
    const rawW = widthEdited ? widthEdited.current : (styles.widthComputed || styles.width || "auto")
    const rawH = heightEdited ? heightEdited.current : (styles.heightComputed || styles.height || "auto")
    const displayW = formatContentDim(rawW)
    const displayH = formatContentDim(rawH)

    function handleCommit(ring, side, value, opts = {}) {
      const targetSides = opts.allSides
        ? SIDES
        : opts.mirror
          ? [side, OPPOSITE_SIDE[side]]
          : [side]

      if (needsBorderStyleEnable(ring.id, value, currentBorderStyle)) {
        onStyleEdit(elementId, "borderStyle", styles.borderStyle || "none", "solid")
      }

      const ringObj = ringsData.find((r) => r.ring.id === ring.id)
      for (const s of targetSides) {
        const entry = ringObj.sides[s]
        onStyleEdit(elementId, entry.prop, entry.original, value)
      }
    }

    function handleRevert(prop) {
      onUndo?.(elementId, [prop])
    }

    function startDimEdit(prop, currentVal) {
      setEditingDim(prop)
      setDimDraft(formatContentDim(currentVal))
    }

    function commitDimEdit(prop, raw) {
      const normalized = normalizeBoxInput(raw, "margin") // allows auto & valid lengths
      setEditingDim(null)
      if (!normalized) return
      const num = parseFloat(normalized)
      if (normalized !== "auto" && !Number.isNaN(num) && num < 0) return
      const orig = styles[prop] || styles[`${prop}Computed`] || ""
      if (normalized !== orig) {
        onStyleEdit(elementId, prop, orig, normalized)
      }
    }

    const contentBox = h("div", { className: "pp-bm-content" },
      h("span", { className: "pp-bm-label" }, "CONTENT"),
      h("div", { className: "pp-bm-dims mono" },
        editingDim === "width"
          ? h("input", {
              type: "text",
              autoFocus: true,
              className: "pp-bm-dim-input mono",
              "aria-label": "Content width",
              value: dimDraft,
              onChange: (e) => setDimDraft(e.target.value),
              onBlur: (e) => commitDimEdit("width", e.target.value),
              onKeyDown: (e) => {
                if (e.key === "Enter") { e.preventDefault(); commitDimEdit("width", e.currentTarget.value) }
                if (e.key === "Escape") { e.preventDefault(); setEditingDim(null) }
              }
            })
          : h("button", {
              type: "button",
              className: "pp-bm-dim-btn mono",
              "data-edited": widthEdited ? "true" : undefined,
              title: "Click to edit width",
              onClick: () => startDimEdit("width", rawW)
            }, displayW),
        h("span", { className: "pp-bm-times", "aria-hidden": true }, " × "),
        editingDim === "height"
          ? h("input", {
              type: "text",
              autoFocus: true,
              className: "pp-bm-dim-input mono",
              "aria-label": "Content height",
              value: dimDraft,
              onChange: (e) => setDimDraft(e.target.value),
              onBlur: (e) => commitDimEdit("height", e.target.value),
              onKeyDown: (e) => {
                if (e.key === "Enter") { e.preventDefault(); commitDimEdit("height", e.currentTarget.value) }
                if (e.key === "Escape") { e.preventDefault(); setEditingDim(null) }
              }
            })
          : h("button", {
              type: "button",
              className: "pp-bm-dim-btn mono",
              "data-edited": heightEdited ? "true" : undefined,
              title: "Click to edit height",
              onClick: () => startDimEdit("height", rawH)
            }, displayH)
      )
    )

    // Nest inside-out: padding wraps content -> border wraps padding -> margin wraps border
    const nested = ringsData.reduceRight((inner, { ring, sides }) =>
      h("div", { className: `pp-bm-ring pp-bm-${ring.id}`, key: ring.id },
        h("span", { className: "pp-bm-label" }, ring.label),
        SIDES.map((side) => h(SideCell, {
          key: side,
          ring,
          side,
          entry: sides[side],
          onCommit: handleCommit,
          onRevert: handleRevert,
          onScrubState: setScrubbing
        })),
        inner
      ),
      contentBox
    )

    return h("section", {
      className: "pp-bm-wrap",
      "data-scrubbing": scrubbing ? "true" : undefined,
      "aria-label": "Interactive box model"
    }, nested)
  }
}
