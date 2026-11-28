import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import {
  PROJECTS_STORAGE_KEY, chooseLocalFolder, getProjects, grantLocalFolder, isContextFile, listProjectFiles,
  loadProjectContext, matchProject, normalizeProjectUrl, prepareLocalFolder, readProjectFile, removeProject, saveProject
} from "../extension/github/projects.js"

const target = { connectionId: "private", owner: "studio", repo: "design", ref: "main" }
let settings
const folders = new Map()

beforeEach(() => {
  settings = {}
  folders.clear()
  let queue = Promise.resolve()
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request(_name, callback) {
      const operation = queue.then(callback)
      queue = operation.catch(() => {})
      return operation
    }
  } })
  globalThis.chrome = { storage: { local: {
    async get(key) { return { [key]: structuredClone(settings[key]) } },
    async set(values) { Object.assign(settings, structuredClone(values)) }
  } } }
  globalThis.indexedDB = {
    open() {
      const request = {
        result: {
          transaction(_table, mode) {
            const transaction = {
              objectStore: () => ({
                get: (key) => ({ result: folders.get(key) }),
                put: (handle, key) => { assert.equal(mode, "readwrite"); folders.set(key, handle); return { result: key } },
                delete: (key) => { assert.equal(mode, "readwrite"); folders.delete(key); return {} }
              })
            }
            queueMicrotask(() => transaction.oncomplete())
            return transaction
          }
        }
      }
      queueMicrotask(() => request.onsuccess())
      return request
    }
  }
})

function folder(name, contents, permission = "granted") {
  return {
    kind: "directory",
    name,
    queryPermission: async (options) => { assert.deepEqual(options, { mode: "read" }); return permission },
    requestPermission(options) {
      assert.deepEqual(options, { mode: "read" })
      permission = "granted"
      return Promise.resolve(permission)
    },
    async *entries() {
      for (const [path, data] of Object.entries(contents)) yield [path, { kind: data.kind || "file" }]
    },
    async getFileHandle(path, options) {
      assert.deepEqual(options, { create: false })
      return { path, getFile: async () => new Blob([contents[path]]) }
    },
    async resolve(handle) { return handle.path in contents ? [handle.path] : null }
  }
}

test("maps the longest path prefix on the exact origin, preserving dev ports", async () => {
  assert.equal(normalizeProjectUrl("https://EXAMPLE.com:443/app/?query=1#section"), "https://example.com/app")
  assert.throws(() => normalizeProjectUrl("file:///tmp/repo"), /HTTP or HTTPS/)
  assert.throws(() => normalizeProjectUrl("https://user:password@example.com"), /HTTP or HTTPS/)

  const [site, app, dev] = await Promise.all([
    saveProject({ kind: "github", url: "https://example.com", target }),
    saveProject({ kind: "github", url: "https://example.com/app/", target }),
    saveProject({ kind: "github", url: "http://localhost:5173", target })
  ])
  const projects = await getProjects()
  assert.equal(projects.length, 3)
  assert.equal(matchProject("https://example.com/app/profile?q=1", projects).id, app.id)
  assert.equal(matchProject("https://example.com/application", projects).id, site.id)
  assert.equal(matchProject("http://localhost:5173/", projects).id, dev.id)
  assert.equal(matchProject("http://localhost:5174/", projects), null)
  assert.equal(matchProject("https://localhost:5173/", projects), null)
  assert.equal(matchProject("https://example.com.bad/", projects), null)
  await assert.rejects(saveProject({ kind: "github", url: "https://EXAMPLE.com/app#/branch", target }), /already has/)
})

test("blocks ambiguous, hidden, dependency, credential, and binary file paths", async () => {
  for (const name of [".env", "config/.npmrc", "private/credentials.json", "config/aws-secrets.yml", "node_modules/lib/index.js",
    "settings/id_ed25519", "cert.key", "src/../outside.js", "/README.md", "C:/foo.ts", "src\\input.ts", "photo.png"]) {
    assert.equal(isContextFile(name), false, name)
  }
  for (const name of ["README.md", "src/ProviderPortal.tsx", "pages/a b.vue", "Makefile", ".github/workflows/check.yml"]) {
    assert.equal(isContextFile(name), true, name)
  }
  await assert.rejects(saveProject({ kind: "github", url: "https://example.com", target, contextPaths: ["config/.env"] }), /supported text/)
  await assert.rejects(saveProject({
    kind: "github", url: "https://example.com", target, contextPaths: ["a", "b", "c", "d", "e", "f"].map((name) => name + ".md")
  }), /up to 5/)
})

test("keeps context selections for a linked GitHub ref across storage key ordering", async () => {
  const project = await saveProject({ kind: "github", url: "https://example.com", target })
  const saved = settings[PROJECTS_STORAGE_KEY][0]
  saved.target = { connectionId: target.connectionId, owner: target.owner, ref: target.ref, repo: target.repo }

  const updated = await saveProject({ ...project, contextPaths: ["src/App.tsx"] })
  assert.deepEqual(updated.contextPaths, ["src/App.tsx"])
  assert.deepEqual((await getProjects())[0].contextPaths, ["src/App.tsx"])
  const switched = await saveProject({ ...updated, target: { ...target, ref: "different-branch" } })
  assert.deepEqual(switched.contextPaths, [])
})

test("persists an explicit read-only folder and bounds selected source context", async () => {
  const handle = folder("project", { "README.md": "safe contents", "ignored.txt": "not selected", ".env": "never", "big.ts": "X".repeat(32769) }, "prompt")
  globalThis.showDirectoryPicker = (options) => {
    assert.deepEqual(options, { mode: "read" })
    return Promise.resolve(handle)
  }
  const project = await saveProject({ kind: "local", url: "http://localhost:4321/" }, { handle: await chooseLocalFolder() })
  assert.deepEqual(await getProjects(), [project])
  assert.equal(project.name, "project")
  assert.equal(Object.hasOwn(project, "folderId"), false)
  assert.equal(folders.size, 1)
  assert.equal(await prepareLocalFolder(project.id), "prompt")
  await assert.rejects(listProjectFiles(project), /Grant read access/)
  assert.equal(await grantLocalFolder(project.id), "granted")
  assert.deepEqual((await listProjectFiles(project)).map((file) => file.path), ["big.ts", "ignored.txt", "README.md"])
  const selected = await saveProject({ ...project, contextPaths: ["README.md"] })
  assert.deepEqual(await loadProjectContext(selected), [{ label: "README.md", text: "safe contents" }])
  await assert.rejects(readProjectFile(selected, "big.ts"), /too large/)

  const replacement = await saveProject(selected, { handle: folder("other", { "README.md": "new content" }) })
  assert.deepEqual(replacement.contextPaths, [])
  await assert.rejects(loadProjectContext(selected), /repository link changed/)
  assert.equal(folders.size, 1)
  await removeProject(project.id)
  assert.deepEqual(settings[PROJECTS_STORAGE_KEY], [])
  assert.equal(folders.size, 0)
})

test("rejects copied credential material and clips explicitly chosen file content", async () => {
  const project = await saveProject({ kind: "local", url: "https://example.com" }, { handle: folder("repo", {
    "signing.txt": "-----BEGIN PRIVATE KEY-----",
    "real-source.js": "x".repeat(6000),
    "binary.md": "x\0x"
  }) })
  await assert.rejects(readProjectFile(project, "signing.txt"), /contain credentials/)
  await assert.rejects(readProjectFile(project, "binary.md"), /not UTF-8/)
  const selected = await saveProject({ ...project, contextPaths: ["real-source.js", "real-source.js"] })
  assert.deepEqual(await loadProjectContext(selected), [{ label: "real-source.js", text: "x".repeat(4000) }])
})
