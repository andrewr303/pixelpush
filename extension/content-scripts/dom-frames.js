// Pixelpush Live DOM Editor & Opt-In Viewport Frames Engine
// Ported architectural patterns from Airship (8-handle live resize with origin
// preservation, 5 tracked edit sets + atomic undo/redo journal, in-place
// plaintext text editing, drag-to-reorder, and opt-in multi-viewport pan/zoom
// frames canvas with regular view kept as default).
;(() => {
  // Never recursively initialize inside a Pixelpush canvas frame iframe.
  if (window !== window.top && String(window.name || "").startsWith("__pixelpush_frame__")) {
    return
  }
  if (window.__pixelpushDomFramesLoaded) return
  window.__pixelpushDomFramesLoaded = true

  const MIN_FRAME_SIDE = 120
  const MAX_FRAMES = 8
  const FRAME_GAP = 80
  const MIN_SCALE = 0.1
  const MAX_SCALE = 4
  const ZOOM_STEPS = [0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4]
  const HISTORY_LIMIT = 200
  const TEXT_DRILL_CAP = 400
  const TEXT_EDIT_ATTR = "data-pixelpush-text-edit"

  const PRESET_GROUPS = [
    {
      id: "phone",
      label: "Phone",
      presets: [
        { id: "iphone-17", label: "iPhone 17", width: 402, height: 874 },
        { id: "iphone-16-pro", label: "iPhone 16 & 17 Pro", width: 402, height: 874 },
        { id: "iphone-16", label: "iPhone 16", width: 393, height: 852 },
        { id: "iphone-16-pro-max", label: "iPhone 16 & 17 Pro Max", width: 440, height: 956 },
        { id: "iphone-16-plus", label: "iPhone 16 Plus", width: 430, height: 932 },
        { id: "iphone-air", label: "iPhone Air", width: 420, height: 912 },
        { id: "iphone-14-pro-max", label: "iPhone 14 & 15 Pro Max", width: 430, height: 932 },
        { id: "iphone-14-pro", label: "iPhone 14 & 15 Pro", width: 393, height: 852 },
        { id: "iphone-13", label: "iPhone 13 & 14", width: 390, height: 844 },
        { id: "iphone-14-plus", label: "iPhone 14 Plus", width: 428, height: 926 },
        { id: "android-compact", label: "Android Compact", width: 412, height: 917 },
        { id: "android-medium", label: "Android Medium", width: 700, height: 840 }
      ]
    },
    {
      id: "tablet",
      label: "Tablet",
      presets: [
        { id: "ipad-mini", label: 'iPad mini 8.3"', width: 744, height: 1133 },
        { id: "ipad-pro-11", label: 'iPad Pro 11"', width: 834, height: 1194 },
        { id: "ipad-pro-12-9", label: 'iPad Pro 12.9"', width: 1024, height: 1366 },
        { id: "surface-pro-8", label: "Surface Pro 8", width: 1440, height: 960 },
        { id: "android-expanded", label: "Android Expanded", width: 1280, height: 800 }
      ]
    },
    {
      id: "desktop",
      label: "Desktop",
      presets: [
        { id: "macbook-air", label: "MacBook Air", width: 1280, height: 832 },
        { id: "macbook-pro-14", label: 'MacBook Pro 14"', width: 1512, height: 982 },
        { id: "macbook-pro-16", label: 'MacBook Pro 16"', width: 1728, height: 1117 },
        { id: "desktop", label: "Desktop", width: 1440, height: 1024 },
        { id: "wireframe", label: "Wireframes", width: 1440, height: 1024 },
        { id: "tv", label: "TV", width: 1280, height: 720 }
      ]
    }
  ]
  const PRESETS = PRESET_GROUPS.flatMap((g) => g.presets)
  const presetById = (id) => PRESETS.find((p) => p.id === id) || null

  const COMMON_ATTRS_BY_TAG = {
    a: ["href", "target", "rel", "aria-label", "title"],
    img: ["src", "alt", "loading", "width", "height"],
    video: ["src", "poster", "controls", "autoplay", "loop", "muted", "playsinline"],
    input: ["type", "name", "placeholder", "value", "disabled", "aria-label"],
    button: ["type", "disabled", "aria-label", "title"],
    textarea: ["name", "placeholder", "rows", "disabled", "aria-label"]
  }
  const DEFAULT_COMMON_ATTRS = ["id", "class", "role", "aria-label", "data-testid", "title"]
  const INTERNAL_ATTR_RE = /^data-pixelpush-/i

  // ---------------------------------------------------------------------------
  // Realm-safe DOM helpers (works identically on top document & frame iframes)
  // ---------------------------------------------------------------------------
  function isElementNode(node) {
    return Boolean(node && typeof node === "object" && node.nodeType === 1)
  }

  function ownerWin(node) {
    return node?.ownerDocument?.defaultView || window
  }

  function computedOf(node) {
    return ownerWin(node).getComputedStyle(node)
  }

  function isOwnChrome(node) {
    if (!isElementNode(node)) return false
    return Boolean(
      node.closest(
        "#pixelpush-dom-chrome, #pixelpush-frames-root, #pixelpush-afs-root, #pixelpush-hover-overlay, #pixelpush-measurement-overlay, [data-pixelpush-ui]"
      )
    )
  }

  function buildSelectorPath(el) {
    if (!isElementNode(el)) return ""
    const parts = []
    let cur = el
    while (cur && isElementNode(cur) && cur.tagName.toLowerCase() !== "html") {
      const tag = cur.tagName.toLowerCase()
      let seg = tag
      if (cur.id) {
        seg += `#${cur.id}`
      } else {
        const clsList = typeof cur.className === "string"
          ? cur.className.trim().split(/\s+/).filter(Boolean).slice(0, 2)
          : []
        if (clsList.length) seg += "." + clsList.join(".")
        const parent = cur.parentElement
        if (parent) {
          const same = Array.from(parent.children).filter((c) => c.tagName === cur.tagName)
          if (same.length > 1) {
            seg += `:nth-child(${Array.from(parent.children).indexOf(cur) + 1})`
          }
        }
      }
      parts.unshift(seg)
      cur = cur.parentElement
    }
    return parts.join(" > ")
  }

  function describeElement(el) {
    if (!isElementNode(el)) {
      return { tagName: "element", classes: [], displayName: null, selector: "", textPreview: "" }
    }
    const tagName = el.tagName.toLowerCase()
    const classes = typeof el.className === "string"
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 8)
      : []
    const displayName = el.getAttribute("data-pixelpush-component") || null
    const textPreview = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 100)
    return {
      tagName,
      classes,
      displayName,
      selector: buildSelectorPath(el),
      textPreview
    }
  }

  function badgeTitleFor(el) {
    if (!isElementNode(el)) return "element"
    const comp = el.getAttribute("data-pixelpush-component")
    if (comp) return comp
    const tag = el.tagName.toLowerCase()
    if (el.id) return `${tag}#${el.id}`
    const cls = typeof el.className === "string"
      ? el.className.trim().split(/\s+/).filter((c) => c && !c.startsWith("__")).slice(0, 2)
      : []
    return cls.length ? `${tag}.${cls.join(".")}` : tag
  }

  function queryInDoc(doc, selectorPath) {
    if (!doc || !selectorPath) return null
    try {
      return doc.querySelector(selectorPath)
    } catch {
      return null
    }
  }

  function readElementStylesSnapshot(el) {
    if (!isElementNode(el)) return {}
    const cs = computedOf(el)
    const rect = el.getBoundingClientRect()
    const textOnly = isEditableText(el)
    return {
      display: cs.display,
      flexDirection: cs.flexDirection,
      justifyContent: cs.justifyContent,
      alignItems: cs.alignItems,
      gap: cs.gap,
      paddingTop: cs.paddingTop,
      paddingRight: cs.paddingRight,
      paddingBottom: cs.paddingBottom,
      paddingLeft: cs.paddingLeft,
      marginTop: cs.marginTop,
      marginRight: cs.marginRight,
      marginBottom: cs.marginBottom,
      marginLeft: cs.marginLeft,
      width: el.style.width || `${Math.round(rect.width)}px`,
      height: el.style.height || `${Math.round(rect.height)}px`,
      widthComputed: cs.width,
      heightComputed: cs.height,
      borderRadius: cs.borderRadius,
      backgroundColor: cs.backgroundColor,
      borderColor: cs.borderColor,
      borderWidth: cs.borderWidth,
      borderTopWidth: cs.borderTopWidth,
      borderRightWidth: cs.borderRightWidth,
      borderBottomWidth: cs.borderBottomWidth,
      borderLeftWidth: cs.borderLeftWidth,
      borderStyle: cs.borderStyle,
      opacity: cs.opacity,
      overflow: cs.overflow,
      fontFamily: cs.fontFamily,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      lineHeight: cs.lineHeight,
      letterSpacing: cs.letterSpacing,
      textAlign: cs.textAlign,
      color: cs.color,
      boxShadow: cs.boxShadow,
      textContent: textOnly ? (el.textContent || "") : null,
      href: el.tagName.toLowerCase() === "a" ? (el.getAttribute("href") || "") : null
    }
  }

  // ---------------------------------------------------------------------------
  // Five Edit Sets + Atomic Undo/Redo Journal (Airship pattern)
  // ---------------------------------------------------------------------------
  const attrMap = new Map() // Element -> { element, attrs: Map<name, { attribute, from, to }> }
  const moveMap = new Map() // Element -> { node, element, origParent, origNext, newParent, newParentSelector, beforeSelector, toIndex }
  const structureMap = new Map() // Element -> { node, op: 'delete'|'duplicate'|'insert', origParent, origNext, element, tagName, parentSelector, text }
  const textMap = new Map() // Element -> { node, element, from, to }
  const styleMap = new Map() // Element -> { element, props: Map<prop, { prop, from, to }> }

  const undoStack = []
  const redoStack = []
  let replaying = false

  function deletedRoots() {
    const out = []
    for (const rec of structureMap.values()) {
      if (rec.op === "delete") out.push(rec.node)
    }
    return out
  }

  function isUnderDeleted(node) {
    for (const root of deletedRoots()) {
      if (root === node || root.contains(node)) return true
    }
    return false
  }

  function recordAttr(node, attribute, to) {
    const attr = String(attribute || "").trim()
    if (!attr || INTERNAL_ATTR_RE.test(attr)) return null
    const existingEntry = attrMap.get(node)
    const existing = existingEntry?.attrs.get(attr)
    const currentDom = node.hasAttribute(attr) ? node.getAttribute(attr) : null
    const from = existing ? existing.from : currentDom
    const prevTo = existing ? existing.to : currentDom

    if (to === null || to === undefined) node.removeAttribute(attr)
    else node.setAttribute(attr, String(to))

    const normalizedTo = to === null || to === undefined ? null : String(to)
    let entry = existingEntry
    if (!entry) {
      entry = { element: describeElement(node), attrs: new Map() }
      attrMap.set(node, entry)
    }
    if (from === normalizedTo) {
      entry.attrs.delete(attr)
      if (entry.attrs.size === 0) attrMap.delete(node)
    } else {
      entry.attrs.set(attr, { attribute: attr, from, to: normalizedTo })
    }
    return { kind: "attr", node, attribute: attr, from: prevTo, to: normalizedTo }
  }

  function recordText(node, from, to) {
    const existing = textMap.get(node)
    const earliestFrom = existing ? existing.from : from
    if (earliestFrom === to) {
      textMap.delete(node)
    } else {
      textMap.set(node, { node, element: describeElement(node), from: earliestFrom, to })
    }
  }

  function recordStyleDirect(node, prop, from, to) {
    let entry = styleMap.get(node)
    if (!entry) {
      entry = { element: describeElement(node), props: new Map() }
      styleMap.set(node, entry)
    }
    const existing = entry.props.get(prop)
    const earliestFrom = existing ? existing.from : from
    if (earliestFrom === to) {
      entry.props.delete(prop)
      if (entry.props.size === 0) styleMap.delete(node)
    } else {
      entry.props.set(prop, { prop, from: earliestFrom, to })
    }
  }

  function recordMove(node, origParent, origNext, newParent, beforeNode) {
    const existing = moveMap.get(node)
    const firstParent = existing ? existing.origParent : origParent
    const firstNext = existing ? existing.origNext : origNext

    if (node.parentElement === firstParent && node.nextSibling === firstNext) {
      moveMap.delete(node)
      return null
    }
    const siblings = Array.from(newParent.children).filter((c) => !isOwnChrome(c))
    const toIndex = Math.max(0, siblings.indexOf(node))
    const rec = {
      node,
      element: describeElement(node),
      origParent: firstParent,
      origNext: firstNext,
      newParent,
      newParentSelector: buildSelectorPath(newParent),
      beforeSelector: beforeNode && isElementNode(beforeNode) ? buildSelectorPath(beforeNode) : null,
      toIndex
    }
    moveMap.set(node, rec)
    return rec
  }

  function pushStep(ops) {
    if (replaying || !ops.length) return
    undoStack.push(ops)
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift()
    redoStack.length = 0
  }

  function insertSafe(node, parent, ref) {
    if (!parent || !parent.isConnected) return
    const anchor = ref && ref.parentNode === parent ? ref : null
    parent.insertBefore(node, anchor)
  }

  function applyOp(op, dir) {
    const isUndo = dir === "undo"
    if (op.kind === "attr") {
      recordAttr(op.node, op.attribute, isUndo ? op.from : op.to)
      return
    }
    if (op.kind === "text") {
      const val = isUndo ? op.from : op.to
      if (op.node.isConnected) op.node.textContent = val
      recordText(op.node, op.from, val)
      return
    }
    if (op.kind === "style") {
      const val = isUndo ? op.from : op.to
      if (op.node.isConnected) {
        if (val) op.node.style[op.prop] = val
        else op.node.style[op.prop] = ""
      }
      recordStyleDirect(op.node, op.prop, op.from, val)
      return
    }
    if (op.kind === "move") {
      insertSafe(op.node, isUndo ? op.fromParent : op.toParent, isUndo ? op.fromNext : op.toNext)
      const targetRec = isUndo ? op.prevRec : op.nextRec
      if (targetRec) moveMap.set(op.node, targetRec)
      else moveMap.delete(op.node)
      return
    }
    if (op.kind === "structure") {
      const rec = op.record
      if (rec.op === "delete") {
        if (isUndo) {
          insertSafe(rec.node, rec.origParent, rec.origNext)
          structureMap.delete(rec.node)
        } else {
          rec.node.remove()
          structureMap.set(rec.node, rec)
        }
      } else {
        // duplicate or insert
        if (isUndo) {
          rec.node.remove()
          structureMap.delete(rec.node)
        } else {
          insertSafe(rec.node, rec.origParent, rec.origNext)
          structureMap.set(rec.node, rec)
        }
      }
    }
  }

  function runUndo() {
    const step = undoStack.pop()
    if (!step) return false
    replaying = true
    try {
      for (let i = step.length - 1; i >= 0; i--) applyOp(step[i], "undo")
      redoStack.push(step)
    } finally {
      replaying = false
    }
    if (selectedNode && !selectedNode.isConnected) selectedNode = null
    syncChrome()
    broadcastDomChanges()
    return true
  }

  function runRedo() {
    const step = redoStack.pop()
    if (!step) return false
    replaying = true
    try {
      for (let i = 0; i < step.length; i++) applyOp(step[i], "redo")
      undoStack.push(step)
    } finally {
      replaying = false
    }
    if (selectedNode && !selectedNode.isConnected) selectedNode = null
    syncChrome()
    broadcastDomChanges()
    return true
  }

  function resetAllDomEdits() {
    replaying = true
    try {
      for (const rec of [...structureMap.values()].reverse()) {
        if (rec.op === "delete") insertSafe(rec.node, rec.origParent, rec.origNext)
        else rec.node.remove()
      }
      for (const rec of [...moveMap.values()].reverse()) {
        insertSafe(rec.node, rec.origParent, rec.origNext)
      }
      for (const [node, entry] of attrMap) {
        for (const ch of entry.attrs.values()) {
          if (ch.from === null) node.removeAttribute(ch.attribute)
          else node.setAttribute(ch.attribute, ch.from)
        }
      }
      for (const rec of textMap.values()) {
        if (rec.node.isConnected) rec.node.textContent = rec.from
      }
      for (const [node, entry] of styleMap) {
        for (const ch of entry.props.values()) {
          if (node.isConnected) node.style[ch.prop] = ch.from || ""
        }
      }
      attrMap.clear()
      moveMap.clear()
      structureMap.clear()
      textMap.clear()
      styleMap.clear()
      undoStack.length = 0
      redoStack.length = 0
    } finally {
      replaying = false
    }
    syncChrome()
    broadcastDomChanges()
  }

  function serializeDomChanges() {
    const attrChanges = []
    for (const [node, entry] of attrMap) {
      if (isUnderDeleted(node)) continue
      const changes = [...entry.attrs.values()]
      if (changes.length) {
        attrChanges.push({
          id: `attr:${entry.element.selector}`,
          selectorPath: entry.element.selector,
          element: entry.element,
          changes
        })
      }
    }

    const moveChanges = []
    for (const rec of moveMap.values()) {
      if (isUnderDeleted(rec.node)) continue
      moveChanges.push({
        id: `move:${rec.element.selector}`,
        selectorPath: rec.element.selector,
        element: rec.element,
        newParentSelector: rec.newParentSelector,
        beforeSelector: rec.beforeSelector,
        toIndex: rec.toIndex
      })
    }

    const structuralChanges = []
    for (const rec of structureMap.values()) {
      structuralChanges.push({
        id: `struct:${rec.op}:${rec.element.selector}`,
        op: rec.op,
        selectorPath: rec.element.selector,
        element: rec.element,
        tagName: rec.tagName || rec.element.tagName,
        parentSelector: rec.parentSelector || buildSelectorPath(rec.origParent),
        text: rec.text || ""
      })
    }

    const textChanges = []
    for (const rec of textMap.values()) {
      if (isUnderDeleted(rec.node)) continue
      textChanges.push({
        id: `text:${rec.element.selector}`,
        selectorPath: rec.element.selector,
        element: rec.element,
        from: rec.from,
        to: rec.to
      })
    }

    const styleChanges = []
    for (const [node, entry] of styleMap) {
      if (isUnderDeleted(node)) continue
      const changes = [...entry.props.values()].map((c) => ({ property: c.prop, from: c.from, to: c.to }))
      if (changes.length) {
        styleChanges.push({
          id: `style:${entry.element.selector}`,
          selectorPath: entry.element.selector,
          element: entry.element,
          changes
        })
      }
    }

    const totalCount =
      attrChanges.reduce((n, g) => n + g.changes.length, 0) +
      moveChanges.length +
      structuralChanges.length +
      textChanges.length

    return {
      attrChanges,
      moveChanges,
      structuralChanges,
      textChanges,
      styleChanges,
      totalCount,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0
    }
  }

  function broadcastDomChanges() {
    const payload = serializeDomChanges()
    chrome.runtime.sendMessage({
      type: "pp-dom:changed",
      changes: payload,
      selection: getSelectionInfo()
    }).catch(() => {})
  }

  // ---------------------------------------------------------------------------
  // In-place plaintext text editor (Airship text-edit.ts)
  // ---------------------------------------------------------------------------
  function isEditableText(node) {
    if (!isElementNode(node)) return false
    const children = Array.from(node.childNodes)
    if (children.length === 0) return false
    const texts = children.filter((c) => c.nodeType === 3)
    return texts.length === children.length && Boolean((node.textContent || "").trim())
  }

  function textTargetIn(node) {
    if (!isElementNode(node)) return null
    if (isEditableText(node)) return node
    let found = null
    let seen = 0
    for (const child of node.querySelectorAll("*")) {
      seen += 1
      if (seen > TEXT_DRILL_CAP) return null
      if (isOwnChrome(child) || !isEditableText(child)) continue
      if (found) return null
      found = child
    }
    return found
  }

  let textEditState = null

  function supportsPlaintextEditable() {
    const probe = document.createElement("div")
    probe.setAttribute("contenteditable", "plaintext-only")
    return probe.contentEditable === "plaintext-only"
  }

  function placeCaretAtPoint(node, clientPoint) {
    const doc = node.ownerDocument
    const view = doc.defaultView
    if (!view || !clientPoint) return false
    let range = null
    if (typeof doc.caretPositionFromPoint === "function") {
      const pos = doc.caretPositionFromPoint(clientPoint.x, clientPoint.y)
      if (pos) {
        range = doc.createRange()
        range.setStart(pos.offsetNode, pos.offset)
        range.collapse(true)
      }
    } else if (typeof doc.caretRangeFromPoint === "function") {
      range = doc.caretRangeFromPoint(clientPoint.x, clientPoint.y)
    }
    if (!range || !node.contains(range.startContainer)) return false
    const sel = view.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    return true
  }

  function commitTextEdit() {
    if (!textEditState) return
    const st = textEditState
    textEditState = null
    const { node, original, prevEditable, keyWin, frame } = st
    const nextText = node.textContent ?? ""
    const live = node.isConnected

    node.removeEventListener("blur", st.onBlur)
    node.removeEventListener("paste", st.onPaste)
    keyWin?.removeEventListener("keydown", st.onKeyDown, true)
    node.removeAttribute(TEXT_EDIT_ATTR)
    if (prevEditable === null) node.removeAttribute("contenteditable")
    else node.setAttribute("contenteditable", prevEditable)
    node.blur()

    if (frame) {
      textEditFrameId = null
      applyFrameModes()
    }

    if (live && nextText !== original) {
      recordText(node, original, nextText)
      pushStep([{ kind: "text", node, from: original, to: nextText }])
      chrome.runtime.sendMessage({
        type: "pp-dom:text-commit",
        selectorPath: buildSelectorPath(node),
        from: original,
        to: nextText
      }).catch(() => {})
      broadcastDomChanges()
    }
    syncChrome()
  }

  function beginTextEdit(targetNode, caretPoint = null) {
    commitTextEdit()
    const node = textTargetIn(targetNode)
    if (!node) return false

    const original = node.textContent ?? ""
    const prevEditable = node.getAttribute("contenteditable")
    const plaintext = supportsPlaintextEditable()
    node.setAttribute("contenteditable", plaintext ? "plaintext-only" : "true")
    node.setAttribute(TEXT_EDIT_ATTR, "true")

    const frame = findFrameOfNode(node)
    if (frame) {
      textEditFrameId = frame.id
      applyFrameModes()
    }

    const keyWin = ownerWin(node)
    const onBlur = () => commitTextEdit()
    const onPaste = (e) => {
      if (plaintext) return
      e.preventDefault()
      const plain = e.clipboardData?.getData("text/plain") || ""
      node.ownerDocument.execCommand("insertText", false, plain)
    }
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        if (e.isComposing) return
        e.preventDefault()
        e.stopPropagation()
        commitTextEdit()
        return
      }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
        e.preventDefault()
        e.stopPropagation()
        commitTextEdit()
        return
      }
      e.stopPropagation()
    }

    textEditState = { node, original, prevEditable, keyWin, frame, onBlur, onPaste, onKeyDown }
    node.addEventListener("blur", onBlur)
    node.addEventListener("paste", onPaste)
    keyWin.addEventListener("keydown", onKeyDown, true)
    node.focus({ preventScroll: true })

    if (!placeCaretAtPoint(node, caretPoint)) {
      const range = node.ownerDocument.createRange()
      range.selectNodeContents(node)
      const sel = keyWin.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
    syncChrome()
    return true
  }

  // ---------------------------------------------------------------------------
  // Selection, 8-Handle Resize, Action Pill, & Drag-to-Reorder State
  // ---------------------------------------------------------------------------
  let designMode = false
  let selectedNode = null
  let selectedFrameId = null
  let hoveredNode = null
  let hoveredFrameId = null
  let dragReorderActive = false
  let dragReorderTarget = null // { parent, beforeNode, axis }
  let resizeDrag = null
  let chromeRoot = null
  let hoverBoxEl = null
  let selBoxEl = null
  let selBadgeEl = null
  let actionBarEl = null
  let dropBoxEl = null
  let dropLineEl = null

  function getSelectionInfo() {
    if (!selectedNode || !selectedNode.isConnected) return null
    const tag = selectedNode.tagName.toLowerCase()
    const existingAttrs = {}
    for (const a of Array.from(selectedNode.attributes || [])) {
      if (INTERNAL_ATTR_RE.test(a.name) || a.name === "style") continue
      existingAttrs[a.name] = a.value
    }
    const preferredNames = [...new Set([...(COMMON_ATTRS_BY_TAG[tag] || []), ...DEFAULT_COMMON_ATTRS, ...Object.keys(existingAttrs)])]
    const pendingEntry = attrMap.get(selectedNode)
    const attrs = preferredNames.map((name) => {
      const rec = pendingEntry?.attrs.get(name)
      return {
        name,
        value: Object.prototype.hasOwnProperty.call(existingAttrs, name) ? existingAttrs[name] : null,
        edited: Boolean(rec),
        original: rec ? rec.from : (Object.prototype.hasOwnProperty.call(existingAttrs, name) ? existingAttrs[name] : null)
      }
    })
    const parent = selectedNode.parentElement
    const siblings = parent ? Array.from(parent.children).filter((c) => !isOwnChrome(c)) : []
    const siblingIndex = siblings.indexOf(selectedNode)
    const rect = selectedNode.getBoundingClientRect()
    const frame = selectedFrameId ? frames.find((f) => f.id === selectedFrameId) : null
    return {
      selectorPath: buildSelectorPath(selectedNode),
      tagName: tag,
      badge: badgeTitleFor(selectedNode),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      canEditText: Boolean(textTargetIn(selectedNode)),
      isHidden: computedOf(selectedNode).visibility === "hidden",
      canMoveUp: siblingIndex > 0,
      canMoveDown: siblingIndex >= 0 && siblingIndex < siblings.length - 1,
      siblingIndex,
      siblingCount: siblings.length,
      frame: frame ? { id: frame.id, name: frame.name, width: frame.width, height: frame.height } : null,
      attrs
    }
  }

  function screenRectOfNode(node, frameId) {
    if (!isElementNode(node) || !node.isConnected) return null
    const local = node.getBoundingClientRect()
    if (!frameId) {
      return { left: local.left, top: local.top, width: local.width, height: local.height, scale: 1, local }
    }
    const frame = frames.find((f) => f.id === frameId)
    if (!frame) return null
    const fRect = frame.el.getBoundingClientRect()
    const s = canvasVp.scale
    return {
      left: fRect.left + local.left * s,
      top: fRect.top + local.top * s,
      width: local.width * s,
      height: local.height * s,
      scale: s,
      clipRect: fRect,
      local
    }
  }

  function ensureChrome() {
    if (chromeRoot && chromeRoot.isConnected) return chromeRoot
    chromeRoot = document.createElement("div")
    chromeRoot.id = "pixelpush-dom-chrome"
    chromeRoot.setAttribute("data-pixelpush-ui", "1")
    chromeRoot.style.cssText =
      "position:fixed;inset:0;pointer-events:none;z-index:2147483645;font-family:'Instrument Sans',system-ui,-apple-system,sans-serif;"

    const style = document.createElement("style")
    style.textContent = `
      #pixelpush-dom-chrome * { box-sizing: border-box; }
      .pp-dom-hover { position:fixed; border:1.5px solid rgba(128,78,250,0.75); background:rgba(128,78,250,0.06); pointer-events:none; display:none; border-radius:2px; }
      .pp-dom-sel { position:fixed; border:1.5px solid #804efa; pointer-events:none; display:none; box-shadow:0 0 0 1px rgba(128,78,250,0.22); }
      .pp-dom-handle { position:absolute; width:8px; height:8px; background:#ffffff; border:1.5px solid #804efa; border-radius:2px; pointer-events:auto; box-shadow:0 1px 2px rgba(0,0,0,0.45); }
      .pp-dom-handle::after { content:""; position:absolute; inset:-5px; }
      .pp-dom-handle[data-pos="nw"] { left:-4px; top:-4px; cursor:nwse-resize; }
      .pp-dom-handle[data-pos="n"]  { left:calc(50% - 4px); top:-4px; cursor:ns-resize; }
      .pp-dom-handle[data-pos="ne"] { right:-4px; top:-4px; cursor:nesw-resize; }
      .pp-dom-handle[data-pos="e"]  { right:-4px; top:calc(50% - 4px); cursor:ew-resize; }
      .pp-dom-handle[data-pos="se"] { right:-4px; bottom:-4px; cursor:nwse-resize; }
      .pp-dom-handle[data-pos="s"]  { left:calc(50% - 4px); bottom:-4px; cursor:ns-resize; }
      .pp-dom-handle[data-pos="sw"] { left:-4px; bottom:-4px; cursor:nesw-resize; }
      .pp-dom-handle[data-pos="w"]  { left:-4px; top:calc(50% - 4px); cursor:ew-resize; }
      .pp-dom-badge { position:fixed; display:none; pointer-events:none; background:#804efa; color:#ffffff; font:600 11px/1 'JetBrains Mono',ui-monospace,monospace; padding:4px 7px; border-radius:4px; white-space:nowrap; box-shadow:0 2px 8px rgba(0,0,0,0.4); letter-spacing:0.01em; }
      .pp-dom-actions { position:fixed; display:none; pointer-events:auto; align-items:center; gap:2px; padding:3px; background:rgba(24,22,34,0.96); border:1px solid rgba(167,139,250,0.34); border-radius:8px; box-shadow:0 6px 20px rgba(0,0,0,0.45); }
      .pp-dom-act-btn { appearance:none; border:0; background:transparent; color:#ece8f8; font:600 11px/1 'Instrument Sans',system-ui,sans-serif; padding:5px 7px; border-radius:5px; cursor:pointer; white-space:nowrap; }
      .pp-dom-act-btn:hover { background:rgba(128,78,250,0.28); color:#ffffff; }
      .pp-dom-act-btn[data-active="true"] { background:#804efa; color:#ffffff; }
      .pp-dom-act-btn[data-danger="true"]:hover { background:rgba(248,113,113,0.25); color:#fca5a5; }
      .pp-dom-drop-box { position:fixed; display:none; pointer-events:none; border:1.5px dashed rgba(167,139,250,0.8); background:rgba(128,78,250,0.06); border-radius:3px; }
      .pp-dom-drop-line { position:fixed; display:none; pointer-events:none; background:#804efa; box-shadow:0 0 8px rgba(128,78,250,0.8); border-radius:2px; }
      [${TEXT_EDIT_ATTR}] { outline:2px solid #804efa !important; outline-offset:2px !important; caret-color:#a78bfa !important; }
    `
    chromeRoot.appendChild(style)

    hoverBoxEl = document.createElement("div")
    hoverBoxEl.className = "pp-dom-hover"

    selBoxEl = document.createElement("div")
    selBoxEl.className = "pp-dom-sel"
    for (const pos of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
      const h = document.createElement("div")
      h.className = "pp-dom-handle"
      h.dataset.pos = pos
      h.addEventListener("pointerdown", (e) => startResizeDrag(e, pos))
      selBoxEl.appendChild(h)
    }

    selBadgeEl = document.createElement("div")
    selBadgeEl.className = "pp-dom-badge"

    actionBarEl = document.createElement("div")
    actionBarEl.className = "pp-dom-actions"
    const actionDefs = [
      { id: "text", label: "Edit text", title: "Edit text in place" },
      { id: "dup", label: "Duplicate", title: "Duplicate element" },
      { id: "up", label: "↑", title: "Move before previous sibling" },
      { id: "down", label: "↓", title: "Move after next sibling" },
      { id: "drag", label: "Move", title: "Drag to reposition in DOM tree" },
      { id: "hide", label: "Hide", title: "Toggle visibility" },
      { id: "del", label: "Delete", title: "Delete element", danger: true }
    ]
    for (const def of actionDefs) {
      const b = document.createElement("button")
      b.type = "button"
      b.className = "pp-dom-act-btn"
      b.dataset.action = def.id
      if (def.danger) b.dataset.danger = "true"
      b.title = def.title
      b.textContent = def.label
      b.addEventListener("pointerdown", (e) => e.stopPropagation())
      b.addEventListener("click", (e) => {
        e.preventDefault()
        e.stopPropagation()
        runQuickDomAction(def.id)
      })
      actionBarEl.appendChild(b)
    }

    dropBoxEl = document.createElement("div")
    dropBoxEl.className = "pp-dom-drop-box"
    dropLineEl = document.createElement("div")
    dropLineEl.className = "pp-dom-drop-line"

    chromeRoot.append(hoverBoxEl, selBoxEl, selBadgeEl, actionBarEl, dropBoxEl, dropLineEl)
    document.documentElement.appendChild(chromeRoot)
    return chromeRoot
  }

  function hideChrome() {
    if (hoverBoxEl) hoverBoxEl.style.display = "none"
    if (selBoxEl) selBoxEl.style.display = "none"
    if (selBadgeEl) selBadgeEl.style.display = "none"
    if (actionBarEl) actionBarEl.style.display = "none"
    if (dropBoxEl) dropBoxEl.style.display = "none"
    if (dropLineEl) dropLineEl.style.display = "none"
  }

  function syncChrome() {
    if (!designMode && !framesActive) {
      hideChrome()
      return
    }
    ensureChrome()

    // Hover outline (used inside frames canvas mode)
    if (hoveredNode && hoveredNode.isConnected && hoveredNode !== selectedNode && framesActive && !framesInteractMode) {
      const hr = screenRectOfNode(hoveredNode, hoveredFrameId)
      if (hr && hr.width > 0 && hr.height > 0) {
        hoverBoxEl.style.display = "block"
        hoverBoxEl.style.left = `${Math.round(hr.left)}px`
        hoverBoxEl.style.top = `${Math.round(hr.top)}px`
        hoverBoxEl.style.width = `${Math.round(hr.width)}px`
        hoverBoxEl.style.height = `${Math.round(hr.height)}px`
      } else {
        hoverBoxEl.style.display = "none"
      }
    } else {
      hoverBoxEl.style.display = "none"
    }

    // Selected 8-handle box + badge + quick actions
    if (!selectedNode || !selectedNode.isConnected) {
      selBoxEl.style.display = "none"
      selBadgeEl.style.display = "none"
      actionBarEl.style.display = "none"
      return
    }
    const sr = screenRectOfNode(selectedNode, selectedFrameId)
    if (!sr || (sr.width === 0 && sr.height === 0)) {
      selBoxEl.style.display = "none"
      selBadgeEl.style.display = "none"
      actionBarEl.style.display = "none"
      return
    }

    selBoxEl.style.display = "block"
    selBoxEl.style.left = `${sr.left}px`
    selBoxEl.style.top = `${sr.top}px`
    selBoxEl.style.width = `${sr.width}px`
    selBoxEl.style.height = `${sr.height}px`

    // Component · W×H badge (in surface CSS px, matching Airship screenshot)
    const wCss = Math.round(sr.local.width)
    const hCss = Math.round(sr.local.height)
    selBadgeEl.textContent = `${badgeTitleFor(selectedNode)} · ${wCss}×${hCss}`
    selBadgeEl.style.display = "block"
    const badgeTop = sr.top >= 28 ? sr.top - 24 : sr.top + sr.height + 6
    selBadgeEl.style.left = `${Math.max(4, Math.min(window.innerWidth - 180, sr.left))}px`
    selBadgeEl.style.top = `${Math.max(4, Math.min(window.innerHeight - 24, badgeTop))}px`

    // Compact action pill below element (hidden while resizing or editing text)
    if (resizeDrag || textEditState || (framesActive && framesInteractMode)) {
      actionBarEl.style.display = "none"
    } else {
      actionBarEl.style.display = "flex"
      const barTop = sr.top + sr.height + 8 < window.innerHeight - 38 ? sr.top + sr.height + 8 : Math.max(4, sr.top - 36)
      actionBarEl.style.left = `${Math.max(4, Math.min(window.innerWidth - 310, sr.left))}px`
      actionBarEl.style.top = `${barTop}px`
      const dragBtn = actionBarEl.querySelector('[data-action="drag"]')
      if (dragBtn) dragBtn.dataset.active = String(dragReorderActive)
      const hideBtn = actionBarEl.querySelector('[data-action="hide"]')
      if (hideBtn) hideBtn.textContent = computedOf(selectedNode).visibility === "hidden" ? "Show" : "Hide"
    }
  }

  // ---------------------------------------------------------------------------
  // 8-Handle Live Resize (origin preservation for normal flow & positioned)
  // ---------------------------------------------------------------------------
  function startResizeDrag(e, pos) {
    if (!selectedNode || !selectedNode.isConnected) return
    e.preventDefault()
    e.stopPropagation()

    const node = selectedNode
    const cs = computedOf(node)
    const rect = node.getBoundingClientRect()
    const scale = selectedFrameId ? canvasVp.scale : 1
    const positioned = cs.position === "absolute" || cs.position === "fixed" || cs.position === "relative"
    const origWidthInline = node.style.width
    const origHeightInline = node.style.height
    const origLeftInline = node.style.left
    const origTopInline = node.style.top
    const origLeftPx = parseFloat(cs.left) || 0
    const origTopPx = parseFloat(cs.top) || 0
    const startW = Math.max(4, rect.width)
    const startH = Math.max(4, rect.height)

    resizeDrag = {
      node,
      pos,
      scale,
      positioned,
      startX: e.clientX,
      startY: e.clientY,
      startW,
      startH,
      aspect: startW / Math.max(1, startH),
      origWidthInline,
      origHeightInline,
      origLeftInline,
      origTopInline,
      origLeftPx,
      origTopPx,
      touchedW: pos.includes("e") || pos.includes("w"),
      touchedH: pos.includes("n") || pos.includes("s"),
      finalW: null,
      finalH: null,
      finalLeft: null,
      finalTop: null
    }

    const onMove = (ev) => {
      if (!resizeDrag) return
      const dx = (ev.clientX - resizeDrag.startX) / resizeDrag.scale
      const dy = (ev.clientY - resizeDrag.startY) / resizeDrag.scale
      const sym = ev.altKey ? 2 : 1

      let nextW = resizeDrag.startW
      let nextH = resizeDrag.startH
      let dLeft = 0
      let dTop = 0

      if (pos.includes("e")) nextW = Math.max(8, resizeDrag.startW + dx * sym)
      if (pos.includes("w")) {
        nextW = Math.max(8, resizeDrag.startW - dx * sym)
        dLeft = resizeDrag.startW - nextW
      }
      if (pos.includes("s")) nextH = Math.max(8, resizeDrag.startH + dy * sym)
      if (pos.includes("n")) {
        nextH = Math.max(8, resizeDrag.startH - dy * sym)
        dTop = resizeDrag.startH - nextH
      }

      if (ev.shiftKey && resizeDrag.touchedW && resizeDrag.touchedH) {
        if (Math.abs(dx) >= Math.abs(dy)) nextH = Math.max(8, nextW / resizeDrag.aspect)
        else nextW = Math.max(8, nextH * resizeDrag.aspect)
      }

      if (resizeDrag.touchedW) {
        resizeDrag.finalW = `${Math.round(nextW)}px`
        node.style.width = resizeDrag.finalW
      }
      if (resizeDrag.touchedH) {
        resizeDrag.finalH = `${Math.round(nextH)}px`
        node.style.height = resizeDrag.finalH
      }
      if (resizeDrag.positioned && pos.includes("w") && dLeft !== 0) {
        resizeDrag.finalLeft = `${Math.round(resizeDrag.origLeftPx + dLeft)}px`
        node.style.left = resizeDrag.finalLeft
      }
      if (resizeDrag.positioned && pos.includes("n") && dTop !== 0) {
        resizeDrag.finalTop = `${Math.round(resizeDrag.origTopPx + dTop)}px`
        node.style.top = resizeDrag.finalTop
      }
      syncChrome()
    }

    const onUp = () => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
      if (!resizeDrag) return
      const st = resizeDrag
      resizeDrag = null

      const ops = []
      const batch = []
      if (st.finalW && st.finalW !== st.origWidthInline) {
        const from = st.origWidthInline || `${Math.round(st.startW)}px`
        recordStyleDirect(st.node, "width", from, st.finalW)
        ops.push({ kind: "style", node: st.node, prop: "width", from, to: st.finalW })
        batch.push({ prop: "width", from, to: st.finalW })
      }
      if (st.finalH && st.finalH !== st.origHeightInline) {
        const from = st.origHeightInline || `${Math.round(st.startH)}px`
        recordStyleDirect(st.node, "height", from, st.finalH)
        ops.push({ kind: "style", node: st.node, prop: "height", from, to: st.finalH })
        batch.push({ prop: "height", from, to: st.finalH })
      }
      if (st.finalLeft && st.finalLeft !== st.origLeftInline) {
        recordStyleDirect(st.node, "left", st.origLeftInline, st.finalLeft)
        ops.push({ kind: "style", node: st.node, prop: "left", from: st.origLeftInline, to: st.finalLeft })
        batch.push({ prop: "left", from: st.origLeftInline, to: st.finalLeft })
      }
      if (st.finalTop && st.finalTop !== st.origTopInline) {
        recordStyleDirect(st.node, "top", st.origTopInline, st.finalTop)
        ops.push({ kind: "style", node: st.node, prop: "top", from: st.origTopInline, to: st.finalTop })
        batch.push({ prop: "top", from: st.origTopInline, to: st.finalTop })
      }

      if (ops.length) {
        pushStep(ops)
        chrome.runtime.sendMessage({
          type: "pp-dom:style-batch",
          selectorPath: buildSelectorPath(st.node),
          changes: batch
        }).catch(() => {})
        broadcastDomChanges()
      }
      syncChrome()
    }

    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
  }

  // ---------------------------------------------------------------------------
  // DOM Structural Actions (Move, Duplicate, Delete, Insert, Hide, Reorder)
  // ---------------------------------------------------------------------------
  function moveSelectedSibling(direction) {
    if (!selectedNode || !selectedNode.isConnected) return false
    const parent = selectedNode.parentElement
    if (!parent || parent === selectedNode.ownerDocument.documentElement) return false
    const origNext = selectedNode.nextSibling
    const prevRec = moveMap.get(selectedNode) || null

    if (direction === "up") {
      const prevEl = selectedNode.previousElementSibling
      if (!prevEl || isOwnChrome(prevEl)) return false
      parent.insertBefore(selectedNode, prevEl)
    } else if (direction === "down") {
      const nextEl = selectedNode.nextElementSibling
      if (!nextEl || isOwnChrome(nextEl)) return false
      parent.insertBefore(selectedNode, nextEl.nextSibling)
    } else if (direction === "out") {
      const grand = parent.parentElement
      if (!grand || grand === selectedNode.ownerDocument.documentElement) return false
      grand.insertBefore(selectedNode, parent.nextSibling)
    } else {
      return false
    }

    const newParent = selectedNode.parentElement
    const newNext = selectedNode.nextSibling
    const nextRec = recordMove(selectedNode, parent, origNext, newParent, newNext)
    pushStep([{
      kind: "move",
      node: selectedNode,
      fromParent: parent,
      fromNext: origNext,
      toParent: newParent,
      toNext: newNext,
      prevRec,
      nextRec
    }])
    syncChrome()
    broadcastDomChanges()
    return true
  }

  function duplicateSelectedNode() {
    if (!selectedNode || !selectedNode.isConnected) return false
    const parent = selectedNode.parentElement
    if (!parent || selectedNode.tagName === "BODY" || selectedNode.tagName === "HTML") return false
    const clone = selectedNode.cloneNode(true)
    clone.removeAttribute("data-pixelpush-target")
    clone.removeAttribute(TEXT_EDIT_ATTR)
    const ref = selectedNode.nextSibling
    parent.insertBefore(clone, ref)
    const rec = {
      node: clone,
      op: "duplicate",
      origParent: parent,
      origNext: ref,
      element: describeElement(clone),
      tagName: clone.tagName.toLowerCase(),
      parentSelector: buildSelectorPath(parent)
    }
    structureMap.set(clone, rec)
    pushStep([{ kind: "structure", record: rec }])
    selectedNode = clone
    syncChrome()
    broadcastDomChanges()
    return true
  }

  function deleteSelectedNode() {
    if (!selectedNode || !selectedNode.isConnected) return false
    const parent = selectedNode.parentElement
    if (!parent || selectedNode.tagName === "BODY" || selectedNode.tagName === "HTML") return false
    const node = selectedNode
    const origNext = node.nextSibling
    const fallbackSel = node.nextElementSibling || node.previousElementSibling || parent
    const rec = {
      node,
      op: "delete",
      origParent: parent,
      origNext,
      element: describeElement(node),
      tagName: node.tagName.toLowerCase(),
      parentSelector: buildSelectorPath(parent)
    }
    node.remove()
    structureMap.set(node, rec)
    pushStep([{ kind: "structure", record: rec }])
    selectedNode = fallbackSel && fallbackSel.tagName !== "HTML" && !isOwnChrome(fallbackSel) ? fallbackSel : null
    syncChrome()
    broadcastDomChanges()
    return true
  }

  function insertChildNode(tagName = "div", text = "") {
    if (!selectedNode || !selectedNode.isConnected) return false
    const allowed = new Set(["div", "p", "span", "button", "a", "h2", "h3", "section", "img"])
    const safeTag = allowed.has(String(tagName).toLowerCase()) ? String(tagName).toLowerCase() : "div"
    const doc = selectedNode.ownerDocument
    const child = doc.createElement(safeTag)
    if (safeTag === "a") child.setAttribute("href", "#")
    if (safeTag === "button") child.setAttribute("type", "button")
    if (safeTag === "img") {
      child.setAttribute("alt", "New image")
      child.style.cssText = "display:inline-block;width:120px;height:80px;background:rgba(128,78,250,0.18);border:1px dashed #804efa;border-radius:6px;"
    } else {
      child.textContent = text || ({
        button: "Button",
        a: "Link",
        h2: "Heading",
        h3: "Subheading",
        p: "New paragraph",
        span: "Text",
        section: "Section",
        div: "Container"
      }[safeTag] || "Element")
    }

    const voidTags = new Set(["img", "input", "hr", "br", "svg"])
    const targetParent = voidTags.has(selectedNode.tagName.toLowerCase()) ? selectedNode.parentElement : selectedNode
    if (!targetParent) return false
    const ref = voidTags.has(selectedNode.tagName.toLowerCase()) ? selectedNode.nextSibling : null
    targetParent.insertBefore(child, ref)

    const rec = {
      node: child,
      op: "insert",
      origParent: targetParent,
      origNext: ref,
      element: describeElement(child),
      tagName: safeTag,
      parentSelector: buildSelectorPath(targetParent),
      text: child.textContent || ""
    }
    structureMap.set(child, rec)
    pushStep([{ kind: "structure", record: rec }])
    selectedNode = child
    syncChrome()
    broadcastDomChanges()
    return true
  }

  function toggleHideSelectedNode() {
    if (!selectedNode || !selectedNode.isConnected) return false
    const prevInline = selectedNode.style.visibility
    const isHidden = computedOf(selectedNode).visibility === "hidden"
    const nextVal = isHidden ? "visible" : "hidden"
    const fromVal = prevInline || (isHidden ? "hidden" : "visible")
    selectedNode.style.visibility = nextVal
    recordStyleDirect(selectedNode, "visibility", fromVal, nextVal)
    pushStep([{ kind: "style", node: selectedNode, prop: "visibility", from: fromVal, to: nextVal }])
    chrome.runtime.sendMessage({
      type: "pp-dom:style-batch",
      selectorPath: buildSelectorPath(selectedNode),
      changes: [{ prop: "visibility", from: fromVal, to: nextVal }]
    }).catch(() => {})
    syncChrome()
    broadcastDomChanges()
    return true
  }

  function runQuickDomAction(actionId) {
    if (actionId === "text") beginTextEdit(selectedNode)
    else if (actionId === "dup") duplicateSelectedNode()
    else if (actionId === "up") moveSelectedSibling("up")
    else if (actionId === "down") moveSelectedSibling("down")
    else if (actionId === "hide") toggleHideSelectedNode()
    else if (actionId === "del") deleteSelectedNode()
    else if (actionId === "drag") {
      dragReorderActive = !dragReorderActive
      if (!dragReorderActive) clearDropIndicator()
      syncChrome()
    }
  }

  function clearDropIndicator() {
    dragReorderTarget = null
    if (dropBoxEl) dropBoxEl.style.display = "none"
    if (dropLineEl) dropLineEl.style.display = "none"
  }

  function updateDragReorderIndicator(clientX, clientY) {
    if (!dragReorderActive || !selectedNode || !selectedNode.isConnected) return
    const hit = hitTestAtScreen(clientX, clientY)
    if (!hit || !hit.node || hit.node === selectedNode || selectedNode.contains(hit.node)) {
      clearDropIndicator()
      return
    }
    if (hit.frameId !== selectedFrameId) {
      clearDropIndicator()
      return
    }
    const target = hit.node
    const parent = target.parentElement
    if (!parent || parent === target.ownerDocument.documentElement) {
      clearDropIndicator()
      return
    }
    const cs = computedOf(parent)
    const isRow = (cs.display.includes("flex") && !cs.flexDirection.startsWith("column")) || cs.display.includes("inline")
    const tRect = screenRectOfNode(target, hit.frameId)
    const pRect = screenRectOfNode(parent, hit.frameId)
    if (!tRect || !pRect) return

    const before = isRow ? clientX < tRect.left + tRect.width / 2 : clientY < tRect.top + tRect.height / 2
    const beforeNode = before ? target : target.nextElementSibling
    dragReorderTarget = { parent, beforeNode }

    ensureChrome()
    dropBoxEl.style.display = "block"
    dropBoxEl.style.left = `${pRect.left}px`
    dropBoxEl.style.top = `${pRect.top}px`
    dropBoxEl.style.width = `${pRect.width}px`
    dropBoxEl.style.height = `${pRect.height}px`

    dropLineEl.style.display = "block"
    if (isRow) {
      const lx = before ? tRect.left - 2 : tRect.left + tRect.width
      dropLineEl.style.left = `${lx}px`
      dropLineEl.style.top = `${tRect.top}px`
      dropLineEl.style.width = "3px"
      dropLineEl.style.height = `${Math.max(12, tRect.height)}px`
    } else {
      const ly = before ? tRect.top - 2 : tRect.top + tRect.height
      dropLineEl.style.left = `${tRect.left}px`
      dropLineEl.style.top = `${ly}px`
      dropLineEl.style.width = `${Math.max(20, tRect.width)}px`
      dropLineEl.style.height = "3px"
    }
  }

  function commitDragReorderDrop() {
    if (!dragReorderActive || !dragReorderTarget || !selectedNode || !selectedNode.isConnected) {
      dragReorderActive = false
      clearDropIndicator()
      syncChrome()
      return
    }
    const { parent: newParent, beforeNode } = dragReorderTarget
    if (newParent === selectedNode || selectedNode.contains(newParent)) {
      dragReorderActive = false
      clearDropIndicator()
      syncChrome()
      return
    }
    const origParent = selectedNode.parentElement
    const origNext = selectedNode.nextSibling
    const prevRec = moveMap.get(selectedNode) || null
    const anchor = beforeNode && beforeNode.parentNode === newParent && beforeNode !== selectedNode ? beforeNode : null
    newParent.insertBefore(selectedNode, anchor)
    const nextRec = recordMove(selectedNode, origParent, origNext, newParent, selectedNode.nextSibling)
    pushStep([{
      kind: "move",
      node: selectedNode,
      fromParent: origParent,
      fromNext: origNext,
      toParent: newParent,
      toNext: selectedNode.nextSibling,
      prevRec,
      nextRec
    }])
    dragReorderActive = false
    clearDropIndicator()
    syncChrome()
    broadcastDomChanges()
  }

  // ---------------------------------------------------------------------------
  // Opt-In Multi-Frame Viewport Canvas (Regular View stays untouched default!)
  // ---------------------------------------------------------------------------
  let framesActive = false
  let framesInteractMode = false
  let textEditFrameId = null
  let frameSeq = 1
  const frames = [] // { id, name, presetId, width, height, x, y, el, headerEl, titleEl, sizeEl, iframe, plane, mirrored }
  let activeFrameId = null
  let canvasVp = { x: 48, y: 64, scale: 1 }
  let framesRoot = null
  let worldEl = null
  let canvasBarEl = null
  let newFrameMenuEl = null
  let openPresetGroupId = "phone"
  let spaceHeld = false
  let panDrag = null
  let frameResizeDrag = null

  function findFrameOfNode(node) {
    if (!node) return null
    const doc = node.ownerDocument || node
    return frames.find((f) => {
      try { return f.iframe.contentDocument === doc } catch { return false }
    }) || null
  }

  function getFramesPublicState() {
    return {
      active: framesActive,
      interactMode: framesInteractMode,
      activeFrameId,
      scale: canvasVp.scale,
      frames: frames.map((f) => ({
        id: f.id,
        name: f.name,
        presetId: f.presetId,
        width: f.width,
        height: f.height,
        x: f.x,
        y: f.y,
        mirrored: Boolean(f.mirrored)
      }))
    }
  }

  function broadcastFramesState() {
    chrome.runtime.sendMessage({
      type: "pp-frames:state",
      state: getFramesPublicState()
    }).catch(() => {})
  }

  function applyWorldTransform() {
    if (!worldEl) return
    worldEl.style.transform = `translate(${Math.round(canvasVp.x)}px, ${Math.round(canvasVp.y)}px) scale(${canvasVp.scale})`
    if (canvasBarEl) {
      const zBtn = canvasBarEl.querySelector('[data-canvas-action="zoom-reset"]')
      if (zBtn) zBtn.textContent = `${Math.round(canvasVp.scale * 100)}%`
    }
    syncChrome()
  }

  function applyFrameModes() {
    for (const f of frames) {
      const allowLive = framesInteractMode || textEditFrameId === f.id
      f.plane.style.display = allowLive ? "none" : "block"
      f.iframe.style.pointerEvents = allowLive ? "auto" : "none"
    }
    if (canvasBarEl) {
      const editBtn = canvasBarEl.querySelector('[data-canvas-action="mode-edit"]')
      const browseBtn = canvasBarEl.querySelector('[data-canvas-action="mode-browse"]')
      if (editBtn) editBtn.dataset.active = String(!framesInteractMode)
      if (browseBtn) browseBtn.dataset.active = String(framesInteractMode)
    }
  }

  function buildMirrorSrcdoc() {
    const headClone = document.head.cloneNode(true)
    for (const s of headClone.querySelectorAll("script")) s.remove()
    const bodyClone = document.body.cloneNode(true)
    for (const el of bodyClone.querySelectorAll("#pixelpush-dom-chrome, #pixelpush-frames-root, #pixelpush-afs-root, #pixelpush-hover-overlay, #pixelpush-measurement-overlay, [data-pixelpush-ui], script")) {
      el.remove()
    }
    const baseHref = location.href.replace(/"/g, "&quot;")
    return `<!doctype html><html><head><base href="${baseHref}">${headClone.innerHTML}</head><body class="${(document.body.className || "").replace(/"/g, "&quot;")}">${bodyClone.innerHTML}</body></html>`
  }

  function ensureFramesOverlay() {
    if (framesRoot && framesRoot.isConnected) return framesRoot
    framesRoot = document.createElement("div")
    framesRoot.id = "pixelpush-frames-root"
    framesRoot.setAttribute("data-pixelpush-ui", "1")

    const style = document.createElement("style")
    style.textContent = `
      #pixelpush-frames-root {
        position: fixed; inset: 0; z-index: 2147483640; overflow: hidden;
        background-color: #141318;
        background-image: radial-gradient(circle, rgba(255,255,255,0.085) 1px, transparent 1px);
        background-size: 24px 24px;
        font-family: 'Instrument Sans', system-ui, -apple-system, sans-serif;
        color: #f3f0fc;
        user-select: none;
      }
      #pixelpush-frames-root * { box-sizing: border-box; }
      .pp-canvas-world { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
      .pp-vframe { position: absolute; display: flex; flex-direction: column; }
      .pp-vframe-head {
        display: flex; align-items: center; justify-content: space-between; gap: 10px;
        padding: 0 2px 8px; min-height: 26px; cursor: grab;
      }
      .pp-vframe-head:active { cursor: grabbing; }
      .pp-vframe-meta { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
      .pp-vframe-name { font-size: 13px; font-weight: 600; color: #e8e3f6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pp-vframe-size { font: 500 12px/1 'JetBrains Mono', ui-monospace, monospace; color: #9c95b3; white-space: nowrap; }
      .pp-vframe-mirror { font: 600 10px/1 'JetBrains Mono', ui-monospace, monospace; color: #c4b5fd; background: rgba(128,78,250,0.2); border: 1px solid rgba(167,139,250,0.35); border-radius: 4px; padding: 2px 5px; }
      .pp-vframe-tools { display: flex; align-items: center; gap: 3px; opacity: 0.72; transition: opacity 120ms ease; }
      .pp-vframe:hover .pp-vframe-tools, .pp-vframe[data-active="true"] .pp-vframe-tools { opacity: 1; }
      .pp-vframe-tbtn {
        appearance: none; border: 1px solid rgba(255,255,255,0.12); background: rgba(28,25,38,0.88);
        color: #d6d0e8; font-size: 11px; font-weight: 600; border-radius: 5px; padding: 3px 6px; cursor: pointer;
      }
      .pp-vframe-tbtn:hover { background: rgba(128,78,250,0.28); border-color: rgba(167,139,250,0.5); color: #ffffff; }
      .pp-vframe-tbtn[data-danger="true"]:hover { background: rgba(248,113,113,0.22); border-color: rgba(248,113,113,0.5); color: #fecaca; }
      .pp-vframe-stage {
        position: relative; background: #ffffff; border-radius: 6px; overflow: hidden;
        box-shadow: 0 0 0 1px rgba(255,255,255,0.12), 0 16px 48px rgba(0,0,0,0.55);
      }
      .pp-vframe[data-active="true"] .pp-vframe-stage {
        box-shadow: 0 0 0 2px #804efa, 0 18px 56px rgba(0,0,0,0.6);
      }
      .pp-vframe-iframe { display: block; width: 100%; height: 100%; border: 0; background: #ffffff; }
      .pp-vframe-plane { position: absolute; inset: 0; cursor: crosshair; background: transparent; }
      .pp-vframe-grip-e { position: absolute; top: 8px; right: -5px; width: 10px; bottom: 8px; cursor: ew-resize; }
      .pp-vframe-grip-s { position: absolute; left: 8px; bottom: -5px; height: 10px; right: 8px; cursor: ns-resize; }
      .pp-vframe-grip-se { position: absolute; right: -6px; bottom: -6px; width: 14px; height: 14px; cursor: nwse-resize; }
      .pp-canvas-bar {
        position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%);
        display: flex; align-items: center; gap: 6px; padding: 6px 8px;
        background: rgba(25,22,34,0.96); border: 1px solid rgba(167,139,250,0.3);
        border-radius: 12px; box-shadow: 0 12px 32px rgba(0,0,0,0.55); z-index: 5;
      }
      .pp-cbar-btn {
        appearance: none; border: 1px solid transparent; background: transparent; color: #e8e3f6;
        font: 600 12px/1 'Instrument Sans', system-ui, sans-serif; padding: 7px 10px; border-radius: 8px; cursor: pointer;
        white-space: nowrap;
      }
      .pp-cbar-btn:hover { background: rgba(128,78,250,0.22); color: #ffffff; }
      .pp-cbar-btn[data-active="true"] { background: #804efa; color: #ffffff; }
      .pp-cbar-btn.pp-cbar-primary { background: linear-gradient(180deg, #804efa, #6b38e8); color: #ffffff; }
      .pp-cbar-btn.pp-cbar-primary:hover { filter: brightness(1.08); }
      .pp-cbar-sep { width: 1px; height: 18px; background: rgba(255,255,255,0.12); }
      .pp-cbar-mono { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11px; min-width: 48px; text-align: center; }
      .pp-nf-menu {
        position: fixed; left: 50%; bottom: 68px; transform: translateX(-50%);
        width: 300px; max-height: min(520px, calc(100vh - 96px)); overflow-y: auto;
        background: rgba(27,24,36,0.98); border: 1px solid rgba(167,139,250,0.3);
        border-radius: 12px; box-shadow: 0 18px 48px rgba(0,0,0,0.65); padding: 10px 8px;
        display: none; z-index: 6;
      }
      .pp-nf-menu[data-open="true"] { display: block; }
      .pp-nf-head { font: 600 11px/1 'JetBrains Mono', ui-monospace, monospace; letter-spacing: 0.08em; text-transform: uppercase; color: #a79ec2; padding: 4px 10px 8px; }
      .pp-nf-group { border-top: 1px solid rgba(255,255,255,0.08); padding-top: 4px; margin-top: 4px; }
      .pp-nf-group:first-of-type { border-top: 0; margin-top: 0; padding-top: 0; }
      .pp-nf-gbtn {
        width: 100%; display: flex; align-items: center; gap: 8px; appearance: none; border: 0; background: transparent;
        color: #f3f0fc; font: 600 13px/1.4 'Instrument Sans', system-ui, sans-serif; padding: 6px 10px; border-radius: 7px; cursor: pointer; text-align: left;
      }
      .pp-nf-gbtn:hover { background: rgba(128,78,250,0.18); }
      .pp-nf-list { display: flex; flex-direction: column; gap: 1px; padding: 2px 0 6px; }
      .pp-nf-row {
        width: 100%; display: flex; align-items: baseline; justify-content: space-between; gap: 10px;
        appearance: none; border: 0; background: transparent; color: #ece8f8;
        font: 500 13px/1.4 'Instrument Sans', system-ui, sans-serif; padding: 6px 10px 6px 26px; border-radius: 7px; cursor: pointer; text-align: left;
      }
      .pp-nf-row:hover { background: rgba(128,78,250,0.24); color: #ffffff; }
      .pp-nf-dim { font: 400 12px/1 'JetBrains Mono', ui-monospace, monospace; color: #9c95b3; white-space: nowrap; }
      .pp-nf-custom {
        display: flex; align-items: center; gap: 6px; padding: 10px 8px 4px;
        margin-top: 6px; border-top: 1px solid rgba(255,255,255,0.1);
      }
      .pp-nf-input {
        width: 82px; padding: 6px 8px; border-radius: 6px; border: 1px solid rgba(167,139,250,0.3);
        background: rgba(12,10,18,0.8); color: #ffffff; font: 500 12px/1 'JetBrains Mono', ui-monospace, monospace;
      }
      .pp-nf-set {
        margin-left: auto; appearance: none; border: 0; border-radius: 7px;
        background: linear-gradient(180deg, #804efa, #6b38e8); color: #ffffff;
        font: 600 12px/1 'Instrument Sans', system-ui, sans-serif; padding: 7px 12px; cursor: pointer;
      }
    `
    framesRoot.appendChild(style)

    worldEl = document.createElement("div")
    worldEl.className = "pp-canvas-world"
    framesRoot.appendChild(worldEl)

    newFrameMenuEl = document.createElement("div")
    newFrameMenuEl.className = "pp-nf-menu"
    renderNewFrameMenu()
    framesRoot.appendChild(newFrameMenuEl)

    canvasBarEl = document.createElement("div")
    canvasBarEl.className = "pp-canvas-bar"
    canvasBarEl.innerHTML = `
      <button type="button" class="pp-cbar-btn pp-cbar-primary" data-canvas-action="add-menu">+ New Frame</button>
      <span class="pp-cbar-sep"></span>
      <button type="button" class="pp-cbar-btn" data-canvas-action="mode-edit" data-active="true">Edit</button>
      <button type="button" class="pp-cbar-btn" data-canvas-action="mode-browse" data-active="false">Browse</button>
      <span class="pp-cbar-sep"></span>
      <button type="button" class="pp-cbar-btn" data-canvas-action="zoom-out" title="Zoom out">−</button>
      <button type="button" class="pp-cbar-btn pp-cbar-mono" data-canvas-action="zoom-reset" title="Reset zoom to 100%">100%</button>
      <button type="button" class="pp-cbar-btn" data-canvas-action="zoom-in" title="Zoom in">+</button>
      <button type="button" class="pp-cbar-btn" data-canvas-action="fit" title="Fit all frames">Fit</button>
      <span class="pp-cbar-sep"></span>
      <button type="button" class="pp-cbar-btn" data-canvas-action="exit" title="Return to regular page view">Regular view</button>
    `
    canvasBarEl.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-canvas-action]")
      if (!btn) return
      e.stopPropagation()
      const act = btn.dataset.canvasAction
      if (act === "add-menu") {
        const nextOpen = newFrameMenuEl.dataset.open !== "true"
        newFrameMenuEl.dataset.open = String(nextOpen)
      } else if (act === "mode-edit") {
        framesInteractMode = false
        applyFrameModes()
        broadcastFramesState()
      } else if (act === "mode-browse") {
        framesInteractMode = true
        applyFrameModes()
        broadcastFramesState()
      } else if (act === "zoom-out") {
        stepZoom(-1)
      } else if (act === "zoom-in") {
        stepZoom(1)
      } else if (act === "zoom-reset") {
        canvasVp.scale = 1
        applyWorldTransform()
        broadcastFramesState()
      } else if (act === "fit") {
        fitFramesToViewport()
      } else if (act === "exit") {
        exitFramesMode()
      }
    })
    framesRoot.appendChild(canvasBarEl)

    // Pan & zoom interactions on the canvas
    framesRoot.addEventListener("wheel", onCanvasWheel, { passive: false })
    framesRoot.addEventListener("pointerdown", onCanvasPointerDown)

    document.documentElement.appendChild(framesRoot)
    return framesRoot
  }

  function renderNewFrameMenu() {
    if (!newFrameMenuEl) return
    newFrameMenuEl.innerHTML = ""
    const head = document.createElement("div")
    head.className = "pp-nf-head"
    head.textContent = "New frame"
    newFrameMenuEl.appendChild(head)

    for (const group of PRESET_GROUPS) {
      const gWrap = document.createElement("div")
      gWrap.className = "pp-nf-group"
      const isOpen = openPresetGroupId === group.id
      const gBtn = document.createElement("button")
      gBtn.type = "button"
      gBtn.className = "pp-nf-gbtn"
      gBtn.textContent = `${isOpen ? "▾" : "▸"}  ${group.label}`
      gBtn.addEventListener("click", (e) => {
        e.stopPropagation()
        openPresetGroupId = openPresetGroupId === group.id ? "" : group.id
        renderNewFrameMenu()
      })
      gWrap.appendChild(gBtn)

      if (isOpen) {
        const list = document.createElement("div")
        list.className = "pp-nf-list"
        for (const p of group.presets) {
          const row = document.createElement("button")
          row.type = "button"
          row.className = "pp-nf-row"
          row.innerHTML = `<span>${p.label}</span><span class="pp-nf-dim">${p.width} × ${p.height}</span>`
          row.addEventListener("click", (e) => {
            e.stopPropagation()
            addFrame({ presetId: p.id })
            newFrameMenuEl.dataset.open = "false"
          })
          list.appendChild(row)
        }
        gWrap.appendChild(list)
      }
      newFrameMenuEl.appendChild(gWrap)
    }

    const custom = document.createElement("div")
    custom.className = "pp-nf-custom"
    const wIn = document.createElement("input")
    wIn.type = "number"
    wIn.min = String(MIN_FRAME_SIDE)
    wIn.value = "1280"
    wIn.className = "pp-nf-input"
    wIn.setAttribute("aria-label", "Custom frame width")
    const xSpan = document.createElement("span")
    xSpan.className = "pp-nf-dim"
    xSpan.textContent = "×"
    const hIn = document.createElement("input")
    hIn.type = "number"
    hIn.min = String(MIN_FRAME_SIDE)
    hIn.value = "800"
    hIn.className = "pp-nf-input"
    hIn.setAttribute("aria-label", "Custom frame height")
    const setBtn = document.createElement("button")
    setBtn.type = "button"
    setBtn.className = "pp-nf-set"
    setBtn.textContent = "Set"
    const commitCustom = () => {
      const w = Math.max(MIN_FRAME_SIDE, parseInt(wIn.value, 10) || 0)
      const h = Math.max(MIN_FRAME_SIDE, parseInt(hIn.value, 10) || 0)
      if (w >= MIN_FRAME_SIDE && h >= MIN_FRAME_SIDE) {
        addFrame({ width: w, height: h, name: `${w} × ${h}` })
        newFrameMenuEl.dataset.open = "false"
      }
    }
    setBtn.addEventListener("click", (e) => { e.stopPropagation(); commitCustom() })
    for (const inp of [wIn, hIn]) {
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); commitCustom() }
        if (e.key === "Escape") { e.preventDefault(); newFrameMenuEl.dataset.open = "false" }
      })
    }
    custom.append(wIn, xSpan, hIn, setBtn)
    newFrameMenuEl.appendChild(custom)
  }

  function stepZoom(dir) {
    const cur = canvasVp.scale
    let next = cur
    if (dir > 0) {
      next = ZOOM_STEPS.find((s) => s > cur + 0.001) ?? MAX_SCALE
    } else {
      next = [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.001) ?? MIN_SCALE
    }
    zoomAtPoint(next, window.innerWidth / 2, window.innerHeight / 2)
  }

  function zoomAtPoint(nextScale, cx, cy) {
    const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale))
    const wx = (cx - canvasVp.x) / canvasVp.scale
    const wy = (cy - canvasVp.y) / canvasVp.scale
    canvasVp.scale = clamped
    canvasVp.x = cx - wx * clamped
    canvasVp.y = cy - wy * clamped
    applyWorldTransform()
    broadcastFramesState()
  }

  function fitFramesToViewport() {
    if (!frames.length) return
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const f of frames) {
      minX = Math.min(minX, f.x)
      minY = Math.min(minY, f.y - 32)
      maxX = Math.max(maxX, f.x + f.width)
      maxY = Math.max(maxY, f.y + f.height)
    }
    const padX = 56
    const padTop = 44
    const padBottom = 88
    const availW = Math.max(240, window.innerWidth - padX * 2)
    const availH = Math.max(200, window.innerHeight - padTop - padBottom)
    const contentW = Math.max(1, maxX - minX)
    const contentH = Math.max(1, maxY - minY)
    const scale = Math.max(MIN_SCALE, Math.min(1, Math.min(availW / contentW, availH / contentH)))
    canvasVp.scale = Math.round(scale * 1000) / 1000
    canvasVp.x = padX + (availW - contentW * canvasVp.scale) / 2 - minX * canvasVp.scale
    canvasVp.y = padTop + (availH - contentH * canvasVp.scale) / 2 - minY * canvasVp.scale
    applyWorldTransform()
    broadcastFramesState()
  }

  function onCanvasWheel(e) {
    if (e.target.closest(".pp-nf-menu")) return
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) {
      const clamped = Math.max(-25, Math.min(25, e.deltaY))
      const factor = Math.exp(-clamped * 0.01)
      zoomAtPoint(canvasVp.scale * factor, e.clientX, e.clientY)
      return
    }
    // When scrolling over a frame, scroll that frame's document directly!
    const fHit = frameAtScreenPoint(e.clientX, e.clientY)
    if (fHit && !spaceHeld) {
      try {
        const win = fHit.iframe.contentWindow
        if (win) {
          win.scrollBy({ left: e.deltaX / canvasVp.scale, top: e.deltaY / canvasVp.scale, behavior: "instant" })
          syncChrome()
          return
        }
      } catch {}
    }
    canvasVp.x -= e.deltaX
    canvasVp.y -= e.deltaY
    applyWorldTransform()
  }

  function onCanvasPointerDown(e) {
    if (newFrameMenuEl && newFrameMenuEl.dataset.open === "true" && !e.target.closest(".pp-nf-menu, .pp-canvas-bar")) {
      newFrameMenuEl.dataset.open = "false"
    }
    if (e.target.closest(".pp-canvas-bar, .pp-nf-menu, .pp-vframe-tools")) return
    if (e.button === 1 || spaceHeld || e.target === framesRoot || e.target === worldEl) {
      e.preventDefault()
      panDrag = { startX: e.clientX, startY: e.clientY, origX: canvasVp.x, origY: canvasVp.y }
      const onMove = (ev) => {
        if (!panDrag) return
        canvasVp.x = panDrag.origX + (ev.clientX - panDrag.startX)
        canvasVp.y = panDrag.origY + (ev.clientY - panDrag.startY)
        applyWorldTransform()
      }
      const onUp = () => {
        panDrag = null
        window.removeEventListener("pointermove", onMove, true)
        window.removeEventListener("pointerup", onUp, true)
      }
      window.addEventListener("pointermove", onMove, true)
      window.addEventListener("pointerup", onUp, true)
    }
  }

  function frameAtScreenPoint(clientX, clientY) {
    for (let i = frames.length - 1; i >= 0; i--) {
      const r = frames[i].stageEl.getBoundingClientRect()
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return frames[i]
      }
    }
    return null
  }

  function hitTestAtScreen(clientX, clientY) {
    if (framesActive) {
      const frame = frameAtScreenPoint(clientX, clientY)
      if (!frame) return null
      let doc = null
      try { doc = frame.iframe.contentDocument } catch { doc = null }
      if (!doc) return null
      const fRect = frame.stageEl.getBoundingClientRect()
      const fx = (clientX - fRect.left) / canvasVp.scale
      const fy = (clientY - fRect.top) / canvasVp.scale
      const node = doc.elementFromPoint(fx, fy)
      if (!node || !isElementNode(node) || node === doc.documentElement) return null
      return { node, frameId: frame.id, localPoint: { x: fx, y: fy } }
    }
    const node = document.elementFromPoint(clientX, clientY)
    if (!node || !isElementNode(node) || isOwnChrome(node) || node === document.documentElement) return null
    return { node, frameId: null, localPoint: { x: clientX, y: clientY } }
  }

  function startFrameResize(e, frame, axis) {
    e.preventDefault()
    e.stopPropagation()
    frameResizeDrag = {
      frame,
      axis,
      startX: e.clientX,
      startY: e.clientY,
      startW: frame.width,
      startH: frame.height
    }
    const onMove = (ev) => {
      if (!frameResizeDrag) return
      const dx = (ev.clientX - frameResizeDrag.startX) / canvasVp.scale
      const dy = (ev.clientY - frameResizeDrag.startY) / canvasVp.scale
      if (axis.includes("e")) frame.width = Math.max(MIN_FRAME_SIDE, Math.round(frameResizeDrag.startW + dx))
      if (axis.includes("s")) frame.height = Math.max(MIN_FRAME_SIDE, Math.round(frameResizeDrag.startH + dy))
      updateFrameDom(frame)
      syncChrome()
    }
    const onUp = () => {
      frameResizeDrag = null
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
      broadcastFramesState()
    }
    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
  }

  function startFrameMove(e, frame) {
    if (e.target.closest(".pp-vframe-tools")) return
    e.preventDefault()
    e.stopPropagation()
    setActiveFrame(frame.id)
    const startX = e.clientX
    const startY = e.clientY
    const origX = frame.x
    const origY = frame.y
    const onMove = (ev) => {
      frame.x = Math.round(origX + (ev.clientX - startX) / canvasVp.scale)
      frame.y = Math.round(origY + (ev.clientY - startY) / canvasVp.scale)
      updateFrameDom(frame)
      syncChrome()
    }
    const onUp = () => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
      broadcastFramesState()
    }
    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
  }

  function updateFrameDom(frame) {
    frame.el.style.left = `${frame.x}px`
    frame.el.style.top = `${frame.y}px`
    frame.stageEl.style.width = `${frame.width}px`
    frame.stageEl.style.height = `${frame.height}px`
    frame.titleEl.textContent = frame.name
    frame.sizeEl.textContent = `${frame.width} × ${frame.height}`
    frame.el.dataset.active = String(frame.id === activeFrameId)
  }

  function setActiveFrame(id) {
    activeFrameId = id
    for (const f of frames) {
      f.el.dataset.active = String(f.id === activeFrameId)
    }
    broadcastFramesState()
  }

  function nextFramePosition() {
    if (!frames.length) return { x: 0, y: 0 }
    let rightmost = frames[0]
    for (const f of frames) {
      if (f.x + f.width > rightmost.x + rightmost.width) rightmost = f
    }
    return { x: rightmost.x + rightmost.width + FRAME_GAP, y: rightmost.y }
  }

  function mountSingleFrame(opts = {}) {
    if (frames.length >= MAX_FRAMES) return null
    ensureFramesOverlay()
    const preset = opts.presetId ? presetById(opts.presetId) : null
    const width = Math.max(MIN_FRAME_SIDE, Math.round(opts.width || preset?.width || 1440))
    const height = Math.max(MIN_FRAME_SIDE, Math.round(opts.height || preset?.height || 1024))
    const name = opts.name || preset?.label || `${width} × ${height}`
    const pos = nextFramePosition()
    const id = `f${frameSeq++}`

    const wrapper = document.createElement("div")
    wrapper.className = "pp-vframe"
    wrapper.dataset.frameId = id

    const head = document.createElement("div")
    head.className = "pp-vframe-head"

    const meta = document.createElement("div")
    meta.className = "pp-vframe-meta"
    const titleEl = document.createElement("span")
    titleEl.className = "pp-vframe-name"
    const sizeEl = document.createElement("span")
    sizeEl.className = "pp-vframe-size"
    const mirrorChip = document.createElement("span")
    mirrorChip.className = "pp-vframe-mirror"
    mirrorChip.textContent = "Mirror"
    mirrorChip.style.display = "none"
    mirrorChip.title = "Site blocks framing via X-Frame-Options/CSP; showing live same-origin DOM mirror"
    meta.append(titleEl, sizeEl, mirrorChip)

    const tools = document.createElement("div")
    tools.className = "pp-vframe-tools"
    const mkBtn = (label, title, onClick, danger = false) => {
      const b = document.createElement("button")
      b.type = "button"
      b.className = "pp-vframe-tbtn"
      if (danger) b.dataset.danger = "true"
      b.textContent = label
      b.title = title
      b.addEventListener("click", (e) => { e.stopPropagation(); onClick() })
      return b
    }

    const frame = {
      id,
      name,
      presetId: preset?.id || opts.presetId || null,
      width,
      height,
      x: opts.x ?? pos.x,
      y: opts.y ?? pos.y,
      el: wrapper,
      stageEl: null,
      titleEl,
      sizeEl,
      mirrorChip,
      iframe: null,
      plane: null,
      mirrored: false
    }

    tools.append(
      mkBtn("↻", "Rotate portrait / landscape", () => rotateFrame(id)),
      mkBtn("⟳", "Reload frame", () => reloadFrame(id)),
      mkBtn("⧉", "Duplicate frame", () => duplicateFrame(id)),
      mkBtn("✕", "Remove frame", () => removeFrame(id), true)
    )
    head.append(meta, tools)
    head.addEventListener("pointerdown", (e) => startFrameMove(e, frame))

    const stage = document.createElement("div")
    stage.className = "pp-vframe-stage"

    const iframe = document.createElement("iframe")
    iframe.className = "pp-vframe-iframe"
    iframe.name = `__pixelpush_frame__${id}`
    iframe.title = name
    iframe.setAttribute("allow", "clipboard-read; clipboard-write; fullscreen")

    const plane = document.createElement("div")
    plane.className = "pp-vframe-plane"
    plane.addEventListener("pointermove", (e) => {
      if (dragReorderActive) {
        updateDragReorderIndicator(e.clientX, e.clientY)
        return
      }
      const hit = hitTestAtScreen(e.clientX, e.clientY)
      hoveredNode = hit?.node || null
      hoveredFrameId = hit?.frameId || null
      syncChrome()
    })
    plane.addEventListener("pointerleave", () => {
      hoveredNode = null
      hoveredFrameId = null
      syncChrome()
    })
    plane.addEventListener("click", (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (dragReorderActive) {
        commitDragReorderDrop()
        return
      }
      commitTextEdit()
      setActiveFrame(id)
      const hit = hitTestAtScreen(e.clientX, e.clientY)
      if (hit?.node) {
        selectNodeInFrame(hit.node, id)
      }
    })
    plane.addEventListener("dblclick", (e) => {
      e.preventDefault()
      e.stopPropagation()
      const hit = hitTestAtScreen(e.clientX, e.clientY)
      if (hit?.node) {
        selectNodeInFrame(hit.node, id)
        beginTextEdit(hit.node, hit.localPoint)
      }
    })

    const gripE = document.createElement("div")
    gripE.className = "pp-vframe-grip-e"
    gripE.addEventListener("pointerdown", (e) => startFrameResize(e, frame, "e"))
    const gripS = document.createElement("div")
    gripS.className = "pp-vframe-grip-s"
    gripS.addEventListener("pointerdown", (e) => startFrameResize(e, frame, "s"))
    const gripSE = document.createElement("div")
    gripSE.className = "pp-vframe-grip-se"
    gripSE.addEventListener("pointerdown", (e) => startFrameResize(e, frame, "se"))

    stage.append(iframe, plane, gripE, gripS, gripSE)
    wrapper.append(head, stage)
    worldEl.appendChild(wrapper)

    frame.stageEl = stage
    frame.iframe = iframe
    frame.plane = plane

    // Load live URL first; if X-Frame-Options/CSP blocks it, seamlessly fall back to live DOM mirror!
    let loadChecked = false
    const checkOrMirror = () => {
      if (loadChecked) return
      loadChecked = true
      try {
        const doc = iframe.contentDocument
        const ok = Boolean(doc && doc.body && doc.location && doc.location.href !== "about:blank" && doc.body.childNodes.length > 0)
        if (ok) {
          attachFrameListeners(frame)
          return
        }
      } catch {}
      frame.mirrored = true
      mirrorChip.style.display = "inline-block"
      iframe.removeAttribute("src")
      iframe.srcdoc = buildMirrorSrcdoc()
      iframe.addEventListener("load", () => attachFrameListeners(frame), { once: true })
      broadcastFramesState()
    }
    iframe.addEventListener("load", checkOrMirror, { once: true })
    iframe.addEventListener("error", checkOrMirror, { once: true })
    iframe.src = location.href
    setTimeout(() => {
      if (!loadChecked) checkOrMirror()
    }, 2600)

    frames.push(frame)
    updateFrameDom(frame)
    applyFrameModes()
    return frame
  }

  function attachFrameListeners(frame) {
    try {
      const win = frame.iframe.contentWindow
      if (!win) return
      win.addEventListener("scroll", () => syncChrome(), { passive: true })
      win.addEventListener("resize", () => syncChrome(), { passive: true })
    } catch {}
  }

  function selectNodeInFrame(node, frameId) {
    selectedNode = node
    selectedFrameId = frameId
    syncChrome()
    const info = getSelectionInfo()
    const styles = readElementStylesSnapshot(node)
    chrome.runtime.sendMessage({
      type: "pp-dom:selection",
      selection: info,
      styles
    }).catch(() => {})
  }

  function addFrame(opts = {}) {
    const entering = !framesActive
    framesActive = true
    ensureFramesOverlay()
    ensureChrome()

    // When entering from Regular View by picking a phone/tablet, seed Desktop
    // side-by-side just like Airship unless explicitly opted out.
    if (entering && frames.length === 0 && opts.seedDesktop !== false && opts.presetId && opts.presetId !== "desktop") {
      mountSingleFrame({ presetId: "desktop" })
    }
    const created = mountSingleFrame(opts)
    if (created) activeFrameId = created.id
    fitFramesToViewport()
    broadcastFramesState()
    return created
  }

  function removeFrame(id) {
    const idx = frames.findIndex((f) => f.id === id)
    if (idx === -1) return
    const [removed] = frames.splice(idx, 1)
    removed.el.remove()
    if (selectedFrameId === id) {
      selectedNode = null
      selectedFrameId = null
    }
    if (activeFrameId === id) {
      activeFrameId = frames[0]?.id || null
    }
    if (frames.length === 0) {
      exitFramesMode()
      return
    }
    syncChrome()
    broadcastFramesState()
  }

  function rotateFrame(id) {
    const f = frames.find((fr) => fr.id === id)
    if (!f) return
    const prevW = f.width
    f.width = f.height
    f.height = prevW
    updateFrameDom(f)
    syncChrome()
    broadcastFramesState()
  }

  function reloadFrame(id) {
    const f = frames.find((fr) => fr.id === id)
    if (!f) return
    if (f.mirrored) {
      f.iframe.srcdoc = buildMirrorSrcdoc()
    } else {
      try { f.iframe.contentWindow?.location.reload() } catch { f.iframe.src = location.href }
    }
  }

  function duplicateFrame(id) {
    const f = frames.find((fr) => fr.id === id)
    if (!f) return
    addFrame({
      width: f.width,
      height: f.height,
      presetId: f.presetId,
      name: `${f.name} copy`,
      seedDesktop: false
    })
  }

  function resizeFrameTo(id, width, height, presetId = null, name = null) {
    const f = frames.find((fr) => fr.id === id)
    if (!f) return
    f.width = Math.max(MIN_FRAME_SIDE, Math.round(width))
    f.height = Math.max(MIN_FRAME_SIDE, Math.round(height))
    if (presetId !== null) f.presetId = presetId
    if (name) f.name = name
    updateFrameDom(f)
    syncChrome()
    broadcastFramesState()
  }

  function exitFramesMode() {
    commitTextEdit()
    framesActive = false
    framesInteractMode = false
    if (selectedFrameId) {
      selectedNode = null
      selectedFrameId = null
    }
    hoveredNode = null
    hoveredFrameId = null
    while (frames.length) {
      const f = frames.pop()
      f.el.remove()
    }
    activeFrameId = null
    if (framesRoot) {
      framesRoot.remove()
      framesRoot = null
      worldEl = null
      canvasBarEl = null
      newFrameMenuEl = null
    }
    syncChrome()
    broadcastFramesState()
  }

  // ---------------------------------------------------------------------------
  // Regular View Event Listeners (sync with Pixelpush inspector selection)
  // ---------------------------------------------------------------------------
  function syncTargetFromRegularDom() {
    if (framesActive) return
    const target = document.querySelector("[data-pixelpush-target]")
    if (target && isElementNode(target) && !isOwnChrome(target)) {
      if (selectedNode !== target || selectedFrameId !== null) {
        selectedNode = target
        selectedFrameId = null
        syncChrome()
        chrome.runtime.sendMessage({
          type: "pp-dom:selection",
          selection: getSelectionInfo()
        }).catch(() => {})
      }
    }
  }

  // Watch inspector marking [data-pixelpush-target] in Regular View
  const targetObserver = new MutationObserver(() => {
    if (designMode && !framesActive) syncTargetFromRegularDom()
  })
  targetObserver.observe(document.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-pixelpush-target", "data-pixelpush-component"]
  })

  window.addEventListener("scroll", () => { if (designMode || framesActive) syncChrome() }, { passive: true })
  window.addEventListener("resize", () => { if (designMode || framesActive) syncChrome() }, { passive: true })

  window.addEventListener("pointermove", (e) => {
    if (dragReorderActive && !framesActive) {
      updateDragReorderIndicator(e.clientX, e.clientY)
    }
  }, true)

  window.addEventListener("click", (e) => {
    if (dragReorderActive && !framesActive && !e.target.closest("#pixelpush-dom-chrome")) {
      e.preventDefault()
      e.stopPropagation()
      commitDragReorderDrop()
    }
  }, true)

  window.addEventListener("keydown", (e) => {
    if (e.code === "Space" && framesActive && !e.target.closest("input,textarea,[contenteditable]")) {
      spaceHeld = true
    }
    if (!designMode && !framesActive) return
    const typing = Boolean(e.target && e.target.closest && e.target.closest("input, textarea, select, [contenteditable]"))
    if (typing) return

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      if (e.shiftKey) {
        if (redoStack.length) { e.preventDefault(); runRedo() }
      } else {
        if (undoStack.length) { e.preventDefault(); runUndo() }
      }
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && selectedNode) {
      e.preventDefault()
      duplicateSelectedNode()
      return
    }
    if (e.key === "Escape" && dragReorderActive) {
      dragReorderActive = false
      clearDropIndicator()
      syncChrome()
    }
  }, true)

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") spaceHeld = false
  }, true)

  // ---------------------------------------------------------------------------
  // Chrome Runtime Message Handlers (pp-dom:* and pp-frames:*)
  // ---------------------------------------------------------------------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string") return false

    if (msg.type === "enable-design-mode") {
      designMode = true
      syncTargetFromRegularDom()
      syncChrome()
      return false
    }
    if (msg.type === "disable-design-mode") {
      designMode = false
      dragReorderActive = false
      commitTextEdit()
      if (framesActive) exitFramesMode()
      hideChrome()
      return false
    }

    // Also mirror style/text edits into frame-selected nodes when in Frames mode!
    if (msg.type === "set-style" && framesActive && selectedNode && selectedFrameId) {
      if (typeof msg.prop === "string" && msg.value != null) {
        const from = selectedNode.style[msg.prop] || computedOf(selectedNode)[msg.prop] || ""
        selectedNode.style[msg.prop] = msg.value
        recordStyleDirect(selectedNode, msg.prop, from, msg.value)
        syncChrome()
      }
      return false
    }
    if (msg.type === "set-text" && framesActive && selectedNode && selectedFrameId) {
      if (typeof msg.value === "string") {
        const from = selectedNode.textContent || ""
        selectedNode.textContent = msg.value
        recordText(selectedNode, from, msg.value)
        syncChrome()
        broadcastDomChanges()
      }
      return false
    }

    // ---- DOM Editing RPCs ----
    if (msg.type === "pp-dom:sync-selection") {
      if (msg.selectorPath && !framesActive) {
        const el = queryInDoc(document, msg.selectorPath)
        if (el && !isOwnChrome(el)) {
          selectedNode = el
          selectedFrameId = null
          syncChrome()
        }
      }
      sendResponse({ ok: true, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:get-info") {
      if (!selectedNode && !framesActive) syncTargetFromRegularDom()
      sendResponse({ ok: true, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:set-attr") {
      if (!selectedNode || !selectedNode.isConnected) {
        sendResponse({ ok: false, error: "No element selected." })
        return true
      }
      const op = recordAttr(selectedNode, msg.attribute, msg.value)
      if (op) pushStep([op])
      syncChrome()
      broadcastDomChanges()
      sendResponse({ ok: true, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:move-node") {
      const ok = moveSelectedSibling(msg.direction)
      sendResponse({ ok, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:duplicate-node") {
      const ok = duplicateSelectedNode()
      sendResponse({ ok, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:delete-node") {
      const ok = deleteSelectedNode()
      sendResponse({ ok, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:insert-child") {
      const ok = insertChildNode(msg.tagName, msg.text)
      sendResponse({ ok, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:toggle-hide") {
      const ok = toggleHideSelectedNode()
      sendResponse({ ok, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:edit-text") {
      const ok = Boolean(selectedNode && beginTextEdit(selectedNode))
      sendResponse({ ok })
      return true
    }
    if (msg.type === "pp-dom:set-drag-reorder") {
      dragReorderActive = Boolean(msg.active)
      if (!dragReorderActive) clearDropIndicator()
      syncChrome()
      sendResponse({ ok: true, active: dragReorderActive })
      return true
    }
    if (msg.type === "pp-dom:undo") {
      const ok = runUndo()
      sendResponse({ ok, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:redo") {
      const ok = runRedo()
      sendResponse({ ok, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:reset-all") {
      resetAllDomEdits()
      sendResponse({ ok: true, selection: getSelectionInfo(), changes: serializeDomChanges() })
      return true
    }
    if (msg.type === "pp-dom:get-changes") {
      sendResponse({ ok: true, changes: serializeDomChanges() })
      return true
    }

    // ---- Viewport Frames RPCs ----
    if (msg.type === "pp-frames:get-state") {
      sendResponse({ ok: true, state: getFramesPublicState() })
      return true
    }
    if (msg.type === "pp-frames:add") {
      const created = addFrame(msg.options || {})
      sendResponse({ ok: Boolean(created), state: getFramesPublicState() })
      return true
    }
    if (msg.type === "pp-frames:remove") {
      removeFrame(msg.frameId)
      sendResponse({ ok: true, state: getFramesPublicState() })
      return true
    }
    if (msg.type === "pp-frames:rotate") {
      rotateFrame(msg.frameId)
      sendResponse({ ok: true, state: getFramesPublicState() })
      return true
    }
    if (msg.type === "pp-frames:reload") {
      reloadFrame(msg.frameId)
      sendResponse({ ok: true, state: getFramesPublicState() })
      return true
    }
    if (msg.type === "pp-frames:duplicate") {
      duplicateFrame(msg.frameId)
      sendResponse({ ok: true, state: getFramesPublicState() })
      return true
    }
    if (msg.type === "pp-frames:resize") {
      resizeFrameTo(msg.frameId, msg.width, msg.height, msg.presetId ?? null, msg.name ?? null)
      sendResponse({ ok: true, state: getFramesPublicState() })
      return true
    }
    if (msg.type === "pp-frames:fit") {
      fitFramesToViewport()
      sendResponse({ ok: true, state: getFramesPublicState() })
      return true
    }
    if (msg.type === "pp-frames:set-interact") {
      framesInteractMode = Boolean(msg.interact)
      applyFrameModes()
      broadcastFramesState()
      sendResponse({ ok: true, state: getFramesPublicState() })
      return true
    }
    if (msg.type === "pp-frames:exit") {
      exitFramesMode()
      sendResponse({ ok: true, state: getFramesPublicState() })
      return true
    }

    return false
  })
})()
