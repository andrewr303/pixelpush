import assert from "node:assert/strict"
import { afterEach, beforeEach, test, mock } from "node:test"
import {
  activateWorkspace, cachedWorkspaceData, connectWorkspace, disconnectWorkspace,
  lastFieldsKey, queryWorkspace, saveLastFields, watchConnections
} from "../extension/linear/connection.js"
import { filingDefaults, readFilingSettings, setFilingSetting } from "../extension/linear/filing-settings.js"
import { defaultDraft } from "../extension/capture/model.js"

const tokens = {
  lin_api_alpha: ["alpha", "Alpha"],
  lin_api_alpha2: ["alpha", "Alpha"],
  lin_api_beta: ["beta", "Beta"]
}
let local
let calls

beforeEach(() => {
  local = {}
  calls = []
  let queue = Promise.resolve()
  const listeners = new Set()
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          return structuredClone(Object.fromEntries([keys].flat().map((key) => [key, local[key]])))
        },
        async set(items) {
          const next = structuredClone(items)
          const changes = Object.fromEntries(Object.entries(next).map(([key, newValue]) => [key, { oldValue: local[key], newValue }]))
          Object.assign(local, next)
          for (const listener of listeners) listener(changes, "local")
        }
      },
      onChanged: {
        addListener: (listener) => listeners.add(listener),
        removeListener: (listener) => listeners.delete(listener)
      }
    }
  }
  mock.method(globalThis, "fetch", async (url, options) => {
    const key = options.headers.Authorization
    const { query, variables } = JSON.parse(options.body)
    calls.push({ url, key, query, variables })
    const ws = tokens[key]
    if (!ws) return Response.json({ errors: [{ message: "Invalid key" }] }, { status: 401 })
    if (query.includes("PixelpushConnection")) {
      return Response.json({ data: { organization: { id: ws[0], name: ws[1] }, viewer: { name: "Fixture account" } } })
    }
    return Response.json({ data: { workspace: ws[0] } })
  })
  Object.defineProperty(globalThis.navigator, "locks", {
    configurable: true,
    value: { request(_name, action) {
      const result = queue.then(action)
      queue = result.catch(() => {})
      return result
    } }
  })
})

afterEach(() => mock.restoreAll())

function connections() {
  return new Promise((resolve, reject) => {
    const stop = watchConnections((state) => { stop(); resolve(state) }, (error) => { stop(); reject(error) })
  })
}

test("loads a previously saved workspace without exposing its key in metadata", async () => {
  local.linearAuth = {
    activeOrgId: "missing",
    workspaces: { alpha: { orgId: "alpha", name: "Alpha", credential: { kind: "apiKey", accessToken: "lin_api_alpha" } } }
  }
  const state = await connections()
  assert.equal(state.activeOrgId, "alpha")
  assert.deepEqual(state.workspaces[0], { orgId: "alpha", name: "Alpha", revision: null, accountName: undefined })
  assert.deepEqual(await queryWorkspace(state.workspaces[0], "query Example { workspace }"), { workspace: "alpha" })
})

test("adds both workspaces concurrently and keeps requests scoped after switching the active workspace", async () => {
  await Promise.all([connectWorkspace("lin_api_alpha"), connectWorkspace("lin_api_beta")])
  const state = await connections()
  assert.equal(state.workspaces.length, 2)
  assert.ok(state.workspaces.every((ws) => !("credential" in ws)))
  const alpha = state.workspaces.find((ws) => ws.orgId === "alpha")
  await activateWorkspace("beta")
  assert.equal((await connections()).activeOrgId, "beta")
  await queryWorkspace(alpha, "mutation Fixture { issueCreate }", { input: { teamId: "alpha-team" } })
  assert.equal(calls.at(-1).key, "lin_api_alpha")
  assert.equal(calls.at(-1).variables.input.teamId, "alpha-team")
})

test("rejects mismatched or duplicate credentials and retires pending cache writes after replacement", async () => {
  await connectWorkspace("lin_api_alpha")
  await connectWorkspace("lin_api_beta")
  const alpha = (await connections()).workspaces.find((ws) => ws.orgId === "alpha")
  await assert.rejects(connectWorkspace("lin_api_alpha"), /already connected/)
  await assert.rejects(connectWorkspace("lin_api_beta", alpha), /belongs to Beta/)
  await assert.rejects(connectWorkspace("lin_api_invalid", alpha), /rejected the credential/)
  assert.equal(local.linearAuth.workspaces.alpha.credential.accessToken, "lin_api_alpha")

  const loading = Promise.withResolvers()
  const started = Promise.withResolvers()
  const pending = cachedWorkspaceData(alpha, "capture", "teams", () => {
    started.resolve()
    return loading.promise
  })
  await started.promise
  await connectWorkspace("lin_api_alpha2", alpha)
  const stale = assert.rejects(pending, /connection changed/)
  loading.resolve(["old team"])
  await stale
  assert.equal(local.pixelpushCaptureLinear_alpha, null)
  const replacement = (await connections()).workspaces.find((ws) => ws.orgId === "alpha")
  await queryWorkspace(replacement, "query Example { workspace }")
  assert.equal(calls.at(-1).key, "lin_api_alpha2")
  await assert.rejects(queryWorkspace(alpha, "query Example { workspace }"), /connection changed/)
})

test("disconnect removes the workspace key and clears only its cached data and remembered fields", async () => {
  await connectWorkspace("lin_api_alpha")
  await connectWorkspace("lin_api_beta")
  const { workspaces: [alpha, beta] } = await connections()
  await Promise.all([
    cachedWorkspaceData(alpha, "panel", "teams", async () => ["alpha team"]),
    cachedWorkspaceData(beta, "panel", "teams", async () => ["beta team"]),
    saveLastFields(alpha, { teamId: "a" }),
    saveLastFields(beta, { teamId: "b" })
  ])
  await disconnectWorkspace(alpha)
  assert.equal((await connections()).activeOrgId, "beta")
  assert.deepEqual(Object.keys(local.linearAuth.workspaces), ["beta"])
  assert.equal(local[lastFieldsKey("alpha")], null)
  assert.equal(local.linearTeams_alpha, null)
  assert.deepEqual(local[lastFieldsKey("beta")], { teamId: "b" })
  assert.deepEqual(local.linearTeams_beta.entries.teams.value, ["beta team"])
})

test("filing preferences preserve defaults and apply only to new capture drafts", async () => {
  assert.deepEqual(await readFilingSettings(), filingDefaults)
  const capture = { kind: "element", console: [], network: [] }
  const existing = defaultDraft(capture)
  await Promise.all([
    setFilingSetting("capturePriority", 2), setFilingSetting("captureFullWindow", false),
    setFilingSetting("captureConsole", false), setFilingSetting("captureNetwork", false)
  ])
  const settings = await readFilingSettings()
  const newDraft = defaultDraft(capture, settings)
  assert.equal(settings.panelPriority, 3)
  assert.equal(existing.fields.priority, 0)
  assert.equal(existing.include.full, true)
  assert.equal(newDraft.fields.priority, 2)
  assert.deepEqual(newDraft.include, { shot: true, full: false, el: true, page: true, con: false, net: false })
  assert.throws(() => setFilingSetting("capturePriority", 99), /Invalid filing setting/)
})
