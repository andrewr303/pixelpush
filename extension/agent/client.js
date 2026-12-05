// Client helper for talking to Pixelpush's local CLI bridge through the
// extension service worker, plus persisted local agent preferences and
// per-origin project directory mappings.

export const AGENT_CONFIG_KEY = "pixelpushLocalAgentConfig"

export const DEFAULT_AGENT_CONFIG = {
  port: 58932,
  defaultAgent: "claude",
  defaultModel: "",
  mode: "apply", // "apply" | "plan"
  customBinary: "",
  customArgs: [],
  projectMappings: {} // { [origin]: "/abs/path/to/repo" }
}

export function normalizeOrigin(urlString) {
  if (!urlString) return ""
  try {
    const u = new URL(urlString)
    if (u.protocol === "http:" || u.protocol === "https:") return u.origin
    return ""
  } catch {
    return ""
  }
}

export function sanitizeConfig(raw) {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_AGENT_CONFIG, projectMappings: {} }
  const port = Number(raw.port)
  const mappings = raw.projectMappings && typeof raw.projectMappings === "object" && !Array.isArray(raw.projectMappings)
    ? Object.fromEntries(
        Object.entries(raw.projectMappings).filter(
          ([k, v]) => typeof k === "string" && k.trim() && typeof v === "string" && v.trim()
        )
      )
    : {}
  return {
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_AGENT_CONFIG.port,
    defaultAgent: typeof raw.defaultAgent === "string" && raw.defaultAgent.trim() ? raw.defaultAgent.trim() : "claude",
    defaultModel: typeof raw.defaultModel === "string" ? raw.defaultModel.trim() : "",
    mode: raw.mode === "plan" ? "plan" : "apply",
    customBinary: typeof raw.customBinary === "string" ? raw.customBinary.trim() : "",
    customArgs: Array.isArray(raw.customArgs) ? raw.customArgs.map(String).filter(Boolean) : [],
    projectMappings: mappings
  }
}

export async function loadAgentConfig() {
  try {
    const res = await chrome.storage.local.get(AGENT_CONFIG_KEY)
    return sanitizeConfig(res?.[AGENT_CONFIG_KEY])
  } catch {
    return sanitizeConfig(null)
  }
}

export async function saveAgentConfig(partial) {
  const current = await loadAgentConfig()
  const next = sanitizeConfig({ ...current, ...partial })
  await chrome.storage.local.set({ [AGENT_CONFIG_KEY]: next })
  return next
}

export async function saveProjectMapping(originOrUrl, cwd) {
  const origin = normalizeOrigin(originOrUrl) || String(originOrUrl || "").trim()
  if (!origin) return loadAgentConfig()
  const current = await loadAgentConfig()
  const nextMappings = { ...current.projectMappings }
  if (cwd && String(cwd).trim()) {
    nextMappings[origin] = String(cwd).trim()
  } else {
    delete nextMappings[origin]
  }
  return saveAgentConfig({ projectMappings: nextMappings })
}

export function resolveProjectCwd(config, pageUrl, fallbackCwd = "") {
  const origin = normalizeOrigin(pageUrl)
  if (origin && config?.projectMappings?.[origin]) {
    return config.projectMappings[origin]
  }
  return fallbackCwd || ""
}

export function watchAgentConfig(callback) {
  let active = true
  loadAgentConfig().then((cfg) => {
    if (active) callback(cfg)
  })
  const onChanged = (changes, area) => {
    if (area === "local" && changes[AGENT_CONFIG_KEY]) {
      callback(sanitizeConfig(changes[AGENT_CONFIG_KEY].newValue))
    }
  }
  chrome.storage?.onChanged?.addListener(onChanged)
  return () => {
    active = false
    chrome.storage?.onChanged?.removeListener(onChanged)
  }
}

async function sendWorker(message) {
  try {
    const res = await chrome.runtime.sendMessage(message)
    return res || { ok: false, error: "No response from service worker." }
  } catch (err) {
    return { ok: false, error: err?.message || String(err) }
  }
}

export function checkBridgeHealth(port) {
  return sendWorker({ type: "PP_AGENT_HEALTH", port })
}

export function validateProjectDir(port, cwd) {
  return sendWorker({ type: "PP_AGENT_CHECK_DIR", port, cwd })
}

export function dispatchToAgent(port, payload) {
  return sendWorker({ type: "PP_AGENT_DISPATCH", port, payload })
}

export function getAgentJob(port, jobId) {
  return sendWorker({ type: "PP_AGENT_JOB", port, jobId })
}

export function listAgentJobs(port) {
  return sendWorker({ type: "PP_AGENT_JOBS", port })
}

export function cancelAgentJob(port, jobId) {
  return sendWorker({ type: "PP_AGENT_CANCEL", port, jobId })
}

export function revertAgentJob(port, jobId) {
  return sendWorker({ type: "PP_AGENT_REVERT", port, jobId })
}
