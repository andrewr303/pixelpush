export const issuePriorities = ["No priority", "Urgent", "High", "Medium", "Low"]

export const filingDefaults = {
  panelPriority: 3,
  capturePriority: 0,
  captureFullWindow: true,
  captureConsole: true,
  captureNetwork: true
}

const storageKeys = Object.keys(filingDefaults).map(storageKey)

function storageKey(setting) {
  return `pixelpushFiling:${setting}`
}

function valid(setting, value) {
  if (typeof filingDefaults[setting] === "boolean") return typeof value === "boolean"
  return Number.isInteger(value) && value >= 0 && value < issuePriorities.length
}

export async function readFilingSettings() {
  const stored = await chrome.storage.local.get(storageKeys)
  return Object.fromEntries(Object.entries(filingDefaults).map(([setting, fallback]) => {
    const value = stored[storageKey(setting)]
    return [setting, valid(setting, value) ? value : fallback]
  }))
}

export function watchFilingSettings(onChange, onError) {
  let current = true
  let generation = 0
  function read() {
    const ticket = ++generation
    readFilingSettings().then(
      (settings) => { if (current && generation === ticket) onChange(settings) },
      (error) => { if (current && generation === ticket) onError(error) }
    )
  }
  function listener(changes, area) {
    if (area === "local" && storageKeys.some((key) => Object.hasOwn(changes, key))) read()
  }
  chrome.storage.onChanged.addListener(listener)
  read()
  return () => {
    current = false
    chrome.storage.onChanged.removeListener(listener)
  }
}

export function setFilingSetting(setting, value) {
  if (!Object.hasOwn(filingDefaults, setting) || !valid(setting, value)) throw new Error("Invalid filing setting")
  return chrome.storage.local.set({ [storageKey(setting)]: value })
}
