const AUTH_KEY = "linearAuth"
const LOCK = "pixelpush:linear-storage"
const ENDPOINT = "https://api.linear.app/graphql"
const CACHE_MS = 5 * 60 * 1000
const inFlight = new Map()

export const emptyConnections = { activeOrgId: null, workspaces: [] }

export class LinearError extends Error {
  constructor(message, { auth = false, transient = false } = {}) {
    super(message)
    this.name = "LinearError"
    this.auth = auth
    this.transient = transient
  }
}

function authState(raw) {
  const workspaces = Object.create(null)
  for (const [id, ws] of Object.entries(raw?.workspaces ?? {})) {
    const cred = ws?.credential
    if (id && id === ws?.orgId && typeof ws.name === "string" &&
        ["apiKey", "oauth"].includes(cred?.kind) && typeof cred.accessToken === "string" && cred.accessToken) {
      workspaces[id] = { ...ws, revision: ws.revision || null }
    }
  }
  const activeOrgId = workspaces[raw?.activeOrgId] ? raw.activeOrgId : Object.keys(workspaces)[0] ?? null
  return { workspaces, activeOrgId }
}

function metadata({ workspaces, activeOrgId }) {
  return {
    activeOrgId,
    workspaces: Object.values(workspaces).map(({ orgId, name, accountName, revision }) => ({ orgId, name, accountName, revision }))
  }
}

export function connectionScope(ws) {
  return ws ? JSON.stringify([ws.orgId, ws.revision]) : null
}

async function readAuth() {
  return authState((await chrome.storage.local.get(AUTH_KEY))[AUTH_KEY])
}

export function watchConnections(onChange, onError) {
  let current = true
  let changed = false
  function listener(changes, area) {
    if (area !== "local" || !changes[AUTH_KEY]) return
    changed = true
    onChange(metadata(authState(changes[AUTH_KEY].newValue)))
  }
  chrome.storage.onChanged.addListener(listener)
  readAuth().then(
    (state) => { if (current && !changed) onChange(metadata(state)) },
    (error) => { if (current && !changed) onError(error) }
  )
  return () => {
    current = false
    chrome.storage.onChanged.removeListener(listener)
  }
}

async function credentialFor(ws) {
  const saved = ws && (await readAuth()).workspaces[ws.orgId]
  if (!saved || saved.revision !== ws.revision) {
    throw new LinearError("This Linear connection changed. Reload the workspace before continuing.", { auth: true })
  }
  return saved.credential
}

async function graphql(credential, query, variables = {}) {
  const token = credential.accessToken
  let response
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: credential.kind === "oauth" ? `Bearer ${token}` : token
      },
      body: JSON.stringify({ query, variables }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000)
    })
  } catch (error) {
    const message = error.name === "TimeoutError" ? "Linear took too long to respond" : "Could not reach Linear"
    throw new LinearError(message, { transient: true })
  }
  if (response.status === 401 || response.status === 403) {
    throw new LinearError(`Linear rejected the credential (${response.status}). Check the key in Settings.`, { auth: true })
  }
  const transient = response.status === 429 || response.status >= 500
  let result
  try {
    result = await response.json()
  } catch {
    throw new LinearError(`Linear returned a non-JSON response (${response.status})`, { transient })
  }
  if (result?.errors?.length) {
    const error = result.errors[0]
    const message = typeof error?.message === "string" ? error.message.replaceAll(token, "[redacted]") : "Linear returned an error"
    const auth = /authenticat|unauthori[sz]ed|invalid[_ ]token|access token/i.test(message)
    throw new LinearError(message, { auth, transient: transient || error?.extensions?.code === "RATELIMITED" })
  }
  if (!response.ok) throw new LinearError(`Linear returned ${response.status}`, { transient })
  if (!result?.data) throw new LinearError("Linear returned no data")
  return result.data
}

export async function queryWorkspace(ws, query, variables) {
  return graphql(await credentialFor(ws), query, variables)
}

function cacheKeys(orgId) {
  return [`linearTeams_${orgId}`, `pixelpushCaptureLinear_${orgId}`]
}

export async function connectWorkspace(apiKey, replacement = null) {
  const accessToken = apiKey.trim()
  if (!/^lin_api_[A-Za-z0-9]+$/.test(accessToken)) throw new LinearError("Enter a Linear personal API key starting with lin_api_.")
  const credential = { kind: "apiKey", accessToken }
  const { organization, viewer } = await graphql(credential, "query PixelpushConnection { organization { id name } viewer { name } }")
  if (typeof organization?.id !== "string" || !organization.id || typeof organization.name !== "string") {
    throw new LinearError("Linear returned no workspace")
  }
  const orgId = organization.id
  if (replacement && replacement.orgId !== orgId) {
    throw new LinearError(`This key belongs to ${organization.name}. Add it as a separate workspace.`)
  }
  return navigator.locks.request(LOCK, async () => {
    const state = await readAuth()
    const previous = state.workspaces[orgId]
    if (replacement && (!previous || previous.revision !== replacement.revision)) {
      throw new LinearError("This connection changed. Select Replace key again to retry.")
    }
    if (!replacement && previous) throw new LinearError(`${previous.name} is already connected. Use Replace key to update it.`)
    const ws = {
      orgId, name: organization.name, accountName: typeof viewer?.name === "string" ? viewer.name : null,
      credential, revision: crypto.randomUUID()
    }
    state.workspaces[orgId] = ws
    state.activeOrgId ??= orgId
    await chrome.storage.local.set({
      [AUTH_KEY]: state,
      ...Object.fromEntries(cacheKeys(orgId).map((key) => [key, null]))
    })
    return ws.name
  })
}

export function activateWorkspace(orgId) {
  return navigator.locks.request(LOCK, async () => {
    const state = await readAuth()
    if (!state.workspaces[orgId]) throw new LinearError("That Linear workspace was disconnected.")
    if (state.activeOrgId === orgId) return
    await chrome.storage.local.set({ [AUTH_KEY]: { ...state, activeOrgId: orgId } })
  })
}

export function disconnectWorkspace(ws) {
  return navigator.locks.request(LOCK, async () => {
    const state = await readAuth()
    const current = state.workspaces[ws.orgId]
    if (!current || current.revision !== ws.revision) throw new LinearError("This connection changed. Select Remove again to retry.")
    delete state.workspaces[ws.orgId]
    if (state.activeOrgId === ws.orgId) state.activeOrgId = Object.keys(state.workspaces)[0] ?? null
    const keys = [...cacheKeys(ws.orgId), lastFieldsKey(ws.orgId)]
    await chrome.storage.local.set({ [AUTH_KEY]: state, ...Object.fromEntries(keys.map((key) => [key, null])) })
  })
}

export function lastFieldsKey(orgId) {
  return `pixelpushCaptureFields_${orgId}`
}

export async function saveLastFields(ws, fields) {
  await navigator.locks.request(LOCK, async () => {
    await credentialFor(ws)
    await chrome.storage.local.set({ [lastFieldsKey(ws.orgId)]: fields })
  })
}

export async function cachedWorkspaceData(ws, surface, entry, load, { fresh = false } = {}) {
  const storeKey = cacheKeys(ws.orgId)[surface === "panel" ? 0 : 1]
  const key = JSON.stringify([storeKey, ws.revision, entry])
  await credentialFor(ws)
  const stored = (await chrome.storage.local.get(storeKey))[storeKey]
  const hit = stored?.revision === ws.revision ? stored.entries?.[entry] : null
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value
  if (inFlight.has(key)) return inFlight.get(key)

  const request = (async () => {
    let value
    try {
      value = await load()
    } catch (error) {
      // An explicit retry is allowed to surface the actual failure.
      if (!fresh && hit && error.transient && !error.auth) return hit.value
      throw error
    }
    await navigator.locks.request(LOCK, async () => {
      await credentialFor(ws)
      const latest = (await chrome.storage.local.get(storeKey))[storeKey]
      const entries = latest?.revision === ws.revision ? latest.entries : {}
      await chrome.storage.local.set({ [storeKey]: { revision: ws.revision, entries: { ...entries, [entry]: { at: Date.now(), value } } } })
    })
    return value
  })()
  inFlight.set(key, request)
  try {
    return await request
  } finally {
    inFlight.delete(key)
  }
}
