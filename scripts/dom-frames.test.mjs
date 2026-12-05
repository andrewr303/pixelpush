import assert from "node:assert/strict"
import test from "node:test"
import {
  PRESETS,
  PRESET_GROUPS,
  groupOfPreset,
  matchPreset,
  presetById
} from "../extension/dom/presets.js"
import {
  AGENT_CONFIG_KEY,
  loadAgentConfig,
  normalizeOrigin,
  resolveProjectCwd,
  saveAgentConfig,
  saveProjectMapping
} from "../extension/agent/client.js"
import { buildEditPrompt, renderStyleChange } from "../bridge/prompt.mjs"
import {
  BOX_RINGS,
  formatBoxDisplay,
  needsBorderStyleEnable,
  normalizeBoxInput,
  parseBoxSides,
  splitShorthand
} from "../extension/panel/box-model.js"

function installMemoryChromeStorage() {
  const local = {}
  const listeners = new Set()
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          if (typeof key === "string") return key in local ? { [key]: structuredClone(local[key]) } : {}
          return structuredClone(local)
        },
        async set(obj) {
          Object.assign(local, structuredClone(obj))
        }
      },
      onChanged: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn)
      }
    },
    runtime: {
      async sendMessage() {
        return { ok: true }
      }
    }
  }
  return local
}

test("viewport frame presets cover Phone, Tablet, and Desktop groups with newest-first disambiguation", () => {
  assert.deepEqual(PRESET_GROUPS.map((g) => g.id), ["phone", "tablet", "desktop"])
  assert.equal(PRESETS.length, 23)
  assert.equal(presetById("iphone-17")?.width, 402)
  assert.equal(presetById("iphone-17")?.height, 874)
  assert.equal(groupOfPreset("ipad-pro-11")?.id, "tablet")

  // Un-preferred 402x874 resolves to newest device (iPhone 17), while preferId honors iPhone 16 & 17 Pro
  assert.equal(matchPreset(402, 874)?.id, "iphone-17")
  assert.equal(matchPreset(402, 874, "iphone-16-pro")?.id, "iphone-16-pro")
  // Landscape rotation still preserves preferred device identity
  assert.equal(matchPreset(852, 393, "iphone-14-pro")?.id, "iphone-14-pro")
  // Non-matching custom size drops preference cleanly
  assert.equal(matchPreset(555, 777, "iphone-16"), null)
})

test("agent client persists bridge config and maps origins to local project folders", async () => {
  const backing = installMemoryChromeStorage()
  assert.equal(normalizeOrigin("http://localhost:3000/dashboard?x=1"), "http://localhost:3000")
  assert.equal(normalizeOrigin("chrome://extensions"), "")

  const initial = await loadAgentConfig()
  assert.equal(initial.port, 58932)
  assert.equal(initial.defaultAgent, "claude")

  await saveAgentConfig({ port: 59001, defaultAgent: "codex", mode: "plan" })
  await saveProjectMapping("http://localhost:3000/app", "/Users/test/dev/web-app")

  const loaded = await loadAgentConfig()
  assert.equal(loaded.port, 59001)
  assert.equal(loaded.defaultAgent, "codex")
  assert.equal(loaded.mode, "plan")
  assert.equal(resolveProjectCwd(loaded, "http://localhost:3000/settings", "/fallback"), "/Users/test/dev/web-app")
  assert.equal(resolveProjectCwd(loaded, "http://localhost:4000/", "/fallback"), "/fallback")
  assert.ok(backing[AGENT_CONFIG_KEY])
})

test("prompt builder serializes styles, tokens, text, attributes, moves, structure, annotations, and frame context", () => {
  assert.equal(
    renderStyleChange({ property: "padding-top", from: "8px", to: "16px", tokenName: "--space-4" }),
    "padding-top: 8px → 16px  [token: --space-4]"
  )

  const prompt = buildEditPrompt({
    mode: "apply",
    page: { url: "http://localhost:3000/", title: "Home" },
    frame: { name: "iPhone 16", width: 393, height: 852 },
    visualChanges: [
      {
        selectorPath: "main > h1.hero",
        component: "HomeHero",
        changes: [{ property: "fontSize", from: "40px", to: "48px" }]
      }
    ],
    textChanges: [
      { selectorPath: "main > h1.hero", from: "Old heading", to: "New heading" }
    ],
    attrChanges: [
      {
        selectorPath: "main > img.banner",
        changes: [
          { attribute: "alt", from: null, to: "Hero banner" },
          { attribute: "loading", from: "eager", to: null }
        ]
      }
    ],
    moveChanges: [
      { selectorPath: "main > button.cta", newParentSelector: "main > header", beforeSelector: "main > header > nav", toIndex: 0 }
    ],
    structuralChanges: [
      { op: "delete", selectorPath: "main > div.promo", tagName: "div" },
      { op: "insert", selectorPath: "main > section > button", tagName: "button", text: "Get started", parentSelector: "main > section" }
    ],
    annotations: [
      { element: "button.cta", elementPath: "main > button.cta", kind: "feedback", intent: "fix", severity: "important", comment: "Center on mobile" }
    ],
    prompt: "Make sure mobile spacing stays tight."
  })

  assert.match(prompt, /Active viewport frame: iPhone 16 \(393 × 852px\)/)
  assert.match(prompt, /HomeHero/)
  assert.match(prompt, /fontSize: 40px → 48px/)
  assert.match(prompt, /From: "Old heading"/)
  assert.match(prompt, /To:\s+"New heading"/)
  assert.match(prompt, /alt: \(unset\) → "Hero banner"/)
  assert.match(prompt, /loading: "eager" → \(removed\)/)
  assert.match(prompt, /New parent: main > header/)
  assert.match(prompt, /\[DELETE\]/)
  assert.match(prompt, /\[INSERT\]/)
  assert.match(prompt, /Center on mobile/)
  assert.match(prompt, /Make sure mobile spacing stays tight\./)

  const planPrompt = buildEditPrompt({ mode: "plan", prompt: "Audit layout" })
  assert.match(planPrompt, /do NOT modify files/i)
})

test("box model editor helpers parse shorthands, enforce bounds/units, and detect border-style auto-enable", () => {
  assert.deepEqual(splitShorthand("12px 24px"), { top: "12px", right: "24px", bottom: "12px", left: "24px" })
  assert.deepEqual(splitShorthand("8px 16px 24px"), { top: "8px", right: "16px", bottom: "24px", left: "16px" })

  const paddingRing = BOX_RINGS.find((r) => r.id === "padding")
  const edited = new Map([["paddingTop", { original: "48px", current: "64px" }]])
  const sides = parseBoxSides({ padding: "48px 16px" }, edited, paddingRing)
  assert.equal(sides.top.current, "64px")
  assert.equal(sides.top.edited, true)
  assert.equal(sides.left.current, "16px")
  assert.equal(sides.left.edited, false)

  assert.equal(formatBoxDisplay("84.5px"), "84.5")
  assert.equal(formatBoxDisplay("0px"), "0")
  assert.equal(formatBoxDisplay("auto"), "auto")

  // Margin permits negatives & auto; padding clamps >= 0; border rejects % and negatives
  assert.equal(normalizeBoxInput("-12", "margin"), "-12px")
  assert.equal(normalizeBoxInput("auto", "margin"), "auto")
  assert.equal(normalizeBoxInput("-8", "padding"), "0px")
  assert.equal(normalizeBoxInput("24", "padding"), "24px")
  assert.equal(normalizeBoxInput("50%", "padding"), "50%")
  assert.equal(normalizeBoxInput("50%", "border"), null)
  assert.equal(normalizeBoxInput("2", "border"), "2px")
  assert.equal(normalizeBoxInput("thin", "border"), "thin")
  assert.equal(normalizeBoxInput("not-a-size", "padding"), null)

  // Border style auto-enable only when border width paints and style is unset/none
  assert.equal(needsBorderStyleEnable("border", "2px", "none"), true)
  assert.equal(needsBorderStyleEnable("border", "thin", ""), true)
  assert.equal(needsBorderStyleEnable("border", "0px", "none"), false)
  assert.equal(needsBorderStyleEnable("border", "2px", "solid"), false)
  assert.equal(needsBorderStyleEnable("padding", "16px", "none"), false)
})
