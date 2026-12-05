// Builds structured, minimal-edit prompts for local CLI agents from
// Pixelpush visual style deltas, DOM moves, structural edits, attribute edits,
// text edits, AFS annotations, active viewport frame info, and user notes.

export function buildSystemPrompt() {
  return [
    "You are an AI editor invoked from Pixelpush while the user inspects their running web app.",
    "",
    "Your job:",
    "- Make the smallest, most targeted source edit that satisfies every requested change.",
    "- Start from the file, component, selector, or text snippet referenced below.",
    "- Match the project's existing styling system (Tailwind classes, CSS/SCSS modules, CSS variables, inline styles, styled-components) and conventions. Never reformat unrelated code.",
    "- When a style change includes a CSS custom property / design token (for example var(--space-4)), write that token rather than a hardcoded literal.",
    "- When a structural move is listed (an element repositioned in the DOM), relocate that element's markup/JSX to the new parent and position while preserving its props and children.",
    "- When attribute edits are listed, update the element's HTML/JSX attributes/props rather than CSS.",
    "- Do not add dependencies or scaffolding unless required.",
    "- Work autonomously without asking follow-up questions; apply the best reasonable edit and end with a concise summary of what you changed."
  ].join("\n")
}

function describeTarget(target) {
  const el = target.element || {}
  const parts = []
  if (el.tagName) parts.push(`<${String(el.tagName).toLowerCase()}>`)
  else if (target.selector) parts.push(target.selector)
  if (el.displayName || target.component) {
    parts.push(`· ${el.displayName || target.component}`)
  }
  const source = target.sourceFile || target.source?.file
  if (source) {
    const line = target.source?.line ? `:${target.source.line}` : ""
    parts.push(`(${source}${line})`)
  }
  return parts.join(" ") || target.selectorPath || "selected element"
}

export function renderStyleChange(change) {
  const prop = change.property || change.prop || "property"
  const from = change.from ?? ""
  const to = change.to ?? ""
  const base = `${prop}: ${from || "(unset)"} → ${to || "(unset)"}`
  if (change.tokenName) {
    return `${base}  [token: ${change.tokenName}]`
  }
  return base
}

function appendTargetMeta(lines, target) {
  const el = target.element || {}
  const classes = Array.isArray(el.classes)
    ? el.classes.join(" ")
    : typeof target.cssClasses === "string"
      ? target.cssClasses
      : ""
  if (classes) lines.push(`  Classes: ${classes}`)
  const text = el.textPreview || target.textPreview || ""
  if (text) lines.push(`  Text: ${JSON.stringify(String(text).slice(0, 140))}`)
  const sel = target.selectorPath || el.selector || target.selector || ""
  if (sel) lines.push(`  Selector: ${sel}`)
  const compPath = target.componentPath || target.reactComponents || ""
  if (compPath) lines.push(`  Components: ${compPath}`)
}

export function buildEditPrompt(input = {}) {
  const visualChanges = Array.isArray(input.visualChanges) ? input.visualChanges : []
  const moveChanges = Array.isArray(input.moveChanges) ? input.moveChanges : []
  const structuralChanges = Array.isArray(input.structuralChanges) ? input.structuralChanges : []
  const textChanges = Array.isArray(input.textChanges) ? input.textChanges : []
  const attrChanges = Array.isArray(input.attrChanges) ? input.attrChanges : []
  const annotations = Array.isArray(input.annotations) ? input.annotations : []
  const userPrompt = String(input.prompt || "").trim()
  const mode = input.mode === "plan" ? "plan" : "apply"

  const lines = []
  lines.push(
    mode === "plan"
      ? "The user inspected their web app in Pixelpush and asked for a concrete implementation plan (do NOT modify files; analyze the codebase and outline the exact edits needed)."
      : "The user edited and annotated their web app in Pixelpush. Translate the requested changes below into minimal, idiomatic edits in the repository."
  )
  lines.push("")

  if (input.page?.url || input.page?.title || input.frame) {
    lines.push("Page context:")
    if (input.page?.url) lines.push(`  URL: ${input.page.url}`)
    if (input.page?.title) lines.push(`  Title: ${input.page.title}`)
    if (input.frame) {
      const f = input.frame
      lines.push(`  Active viewport frame: ${f.name || "Frame"} (${f.width} × ${f.height}px)`)
    }
    lines.push("")
  }

  if (input.selectedElement && !visualChanges.length && !moveChanges.length && !structuralChanges.length && !textChanges.length && !attrChanges.length) {
    lines.push(`Selected element — ${describeTarget(input.selectedElement)}`)
    appendTargetMeta(lines, input.selectedElement)
    lines.push("")
  }

  if (visualChanges.length) {
    lines.push("Style changes (`property: from → to`):")
    visualChanges.forEach((target, i) => {
      lines.push(`Target ${i + 1} — ${describeTarget(target)}`)
      appendTargetMeta(lines, target)
      for (const ch of target.changes || []) {
        lines.push(`  - ${renderStyleChange(ch)}`)
      }
      if (target.note) {
        lines.push(`  Note: ${JSON.stringify(target.note)}`)
      }
      lines.push("")
    })
  }

  if (textChanges.length) {
    lines.push("In-place text changes (update the visible copy in source):")
    textChanges.forEach((t, i) => {
      lines.push(`Text ${i + 1} — ${describeTarget(t)}`)
      appendTargetMeta(lines, t)
      lines.push(`  From: ${JSON.stringify(t.from ?? "")}`)
      lines.push(`  To:   ${JSON.stringify(t.to ?? "")}`)
      lines.push("")
    })
  }

  if (attrChanges.length) {
    lines.push("HTML attribute / prop changes (edit JSX/HTML attributes, not CSS):")
    attrChanges.forEach((target, i) => {
      lines.push(`Attributes ${i + 1} — ${describeTarget(target)}`)
      appendTargetMeta(lines, target)
      for (const ch of target.changes || []) {
        const fromVal = ch.from === null || ch.from === undefined ? "(unset)" : JSON.stringify(ch.from)
        const toVal = ch.to === null || ch.to === undefined ? "(removed)" : JSON.stringify(ch.to)
        lines.push(`  - ${ch.attribute}: ${fromVal} → ${toVal}`)
      }
      lines.push("")
    })
  }

  if (moveChanges.length) {
    lines.push("DOM structural moves (reposition markup/JSX while keeping props and children intact):")
    moveChanges.forEach((m, i) => {
      lines.push(`Move ${i + 1} — ${describeTarget(m)}`)
      appendTargetMeta(lines, m)
      if (m.newParentSelector) lines.push(`  New parent: ${m.newParentSelector}`)
      if (m.beforeSelector) lines.push(`  Insert before: ${m.beforeSelector}`)
      else lines.push("  Insert position: last child of new parent")
      if (typeof m.toIndex === "number") lines.push(`  New sibling index: ${m.toIndex}`)
      lines.push("")
    })
  }

  if (structuralChanges.length) {
    lines.push("DOM structural edits (elements deleted, duplicated, or inserted in live preview):")
    structuralChanges.forEach((s, i) => {
      lines.push(`Structure ${i + 1} [${String(s.op || "edit").toUpperCase()}] — ${describeTarget(s)}`)
      appendTargetMeta(lines, s)
      if (s.op === "insert" && s.tagName) {
        lines.push(`  Inserted <${s.tagName}>${s.text ? ` with text ${JSON.stringify(s.text)}` : ""}${s.parentSelector ? ` inside ${s.parentSelector}` : ""}`)
      }
      lines.push("")
    })
  }

  if (annotations.length) {
    lines.push("Visual annotations & notes:")
    annotations.forEach((a, i) => {
      const meta = [a.kind, a.intent, a.severity].filter(Boolean).join(" · ")
      lines.push(`${i + 1}. ${a.element || "element"} (${a.elementPath || "page"})${meta ? ` [${meta}]` : ""}`)
      if (a.reactComponents) lines.push(`   Components: ${a.reactComponents}`)
      if (a.sourceFile) lines.push(`   Source: ${a.sourceFile}`)
      if (a.comment) lines.push(`   Comment: ${JSON.stringify(a.comment)}`)
      if (a.placement) {
        lines.push(`   Placed UI wireframe: ${a.placement.componentType} (${Math.round(a.placement.width)}×${Math.round(a.placement.height)}px${a.placement.label ? `, label ${JSON.stringify(a.placement.label)}` : ""})`)
      }
      if (a.rearrange) {
        lines.push(`   Rearranged delta: dx=${Math.round(a.rearrange.deltaX || 0)}px, dy=${Math.round(a.rearrange.deltaY || 0)}px`)
      }
    })
    lines.push("")
  }

  if (userPrompt) {
    lines.push(`User instructions:\n${userPrompt}`)
    lines.push("")
  }

  lines.push(
    mode === "plan"
      ? "Inspect the relevant files and respond with a concise, actionable plan listing exact files and edits. Do not modify files."
      : "Open the relevant source files, apply the changes cleanly, save them, and summarize the files modified."
  )

  return lines.join("\n")
}
