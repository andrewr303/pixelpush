import { listRepoFiles, readRepoFile } from "./client.js"

export const PROJECTS_STORAGE_KEY = "pixelpushRepoProjects"
export const MAX_CONTEXT_FILES = 5

const LOCK = "pixelpush:repo-projects"
const READ_MODE = { mode: "read" }
const MAX_FILE_BYTES = 32_768
const MAX_EXCERPT_LENGTH = 4_000
const MAX_DIRECTORY_ITEMS = 250
const BLOCKED_NAMES = new Set(["node_modules", "coverage", "dist", "__pycache__", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"])
const SOURCE_DIRECTORIES = new Set([".github", ".gitlab", ".storybook", ".vuepress"])
const TEXT_EXTENSIONS = new Set([
  "astro", "c", "cc", "clj", "conf", "cpp", "cs", "css", "dart", "ex", "exs", "go", "gql", "graphql",
  "h", "handlebars", "hpp", "html", "ini", "java", "js", "json", "jsx", "kt", "kts", "less", "lua",
  "md", "mdx", "mjs", "cjs", "php", "pl", "prisma", "proto", "py", "rb", "rs", "sass", "scss", "sh",
  "sql", "svelte", "swift", "toml", "ts", "tsx", "txt", "vue", "xml", "yaml", "yml"
])
const TEXT_NAMES = new Set(["dockerfile", "gemfile", "makefile", "rakefile", "procfile", "readme", "license"])
const preparedHandles = new Map()
let database

export function normalizeProjectUrl(value) {
  try {
    const url = new URL(value)
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error()
    return url.origin + url.pathname.replace(/\/+$/, "")
  } catch {
    throw new Error("Enter an HTTP or HTTPS site URL, including its port for a local dev server.")
  }
}

export function matchProject(pageUrl, projects) {
  let page
  try {
    page = normalizeProjectUrl(pageUrl)
  } catch {
    return null
  }
  let best = null
  for (const project of projects) {
    if ((page === project.url || page.startsWith(`${project.url}/`)) && (!best || project.url.length > best.url.length)) {
      best = project
    }
  }
  return best
}

function pathParts(path, allowRoot = false) {
  if (path === "" && allowRoot) return []
  if (typeof path !== "string" || path.length > 400) throw new Error("Enter a repository-relative file path.")
  const parts = path.split("/")
  if (parts.length > 24 || parts.some((part) => !part || (part.startsWith(".") && !SOURCE_DIRECTORIES.has(part)) ||
    /[\\:\x00-\x1f\x7f]/.test(part) || BLOCKED_NAMES.has(part.toLowerCase()) ||
    /(?:^|[._-])(?:secrets?|credentials?|tokens?|passwords?|private[._-]?keys?)(?:$|[._-])/i.test(part) ||
    /\.(?:pem|key|pfx|p12|kdbx|jks|keystore)$/i.test(part))) {
    throw new Error("This repository path is outside the supported source files.")
  }
  return parts
}

export function isContextFile(path) {
  try {
    const name = pathParts(path).at(-1).toLowerCase()
    return TEXT_NAMES.has(name) || TEXT_EXTENSIONS.has(name.slice(name.lastIndexOf(".") + 1))
  } catch {
    return false
  }
}

function contextPaths(value) {
  if (!Array.isArray(value)) return []
  const paths = [...new Set(value)]
  if (paths.length > MAX_CONTEXT_FILES) throw new Error(`Select up to ${MAX_CONTEXT_FILES} context files.`)
  if (paths.some((path) => !isContextFile(path))) throw new Error("Select supported text files to use as context.")
  return paths
}

async function storedProjects() {
  const values = await chrome.storage.local.get(PROJECTS_STORAGE_KEY)
  return Array.isArray(values[PROJECTS_STORAGE_KEY]) ? values[PROJECTS_STORAGE_KEY] : []
}

function publicProject({ folderId, ...project }) {
  return project
}

export async function getProjects() {
  return (await storedProjects()).map(publicProject)
}

function openHandles() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("pixelpush-repo-folders", 1)
    request.onupgradeneeded = () => request.result.createObjectStore("folders")
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); database = null }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  }).catch((error) => {
    database = null
    throw error
  })
  return database
}

async function handleTransaction(mode, action) {
  const db = await openHandles()
  return new Promise((resolve, reject) => {
    const tx = db.transaction("folders", mode)
    const request = action(tx.objectStore("folders"))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
}

function readHandle(folderId) {
  return handleTransaction("readonly", (store) => store.get(folderId))
}

function storeHandle(folderId, handle) {
  return handleTransaction("readwrite", (store) => store.put(handle, folderId))
}

function deleteHandle(folderId) {
  return handleTransaction("readwrite", (store) => store.delete(folderId))
}

function repoTarget(target) {
  const connectionId = target?.connectionId
  const owner = target?.owner
  const repo = target?.repo
  const ref = typeof target?.ref === "string" ? target.ref.trim() : ""
  if (typeof connectionId !== "string" || !connectionId || typeof owner !== "string" || typeof repo !== "string" ||
      !/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo) || repo === "." || repo === "..") {
    throw new Error("Choose a GitHub repository and connection.")
  }
  return { connectionId, owner, repo, ...(ref ? { ref } : {}) }
}

function targetScope(target) {
  return target ? [target.connectionId, target.owner, target.repo, target.ref ?? ""] : null
}

function scope(project) {
  return JSON.stringify([project.url, project.kind, targetScope(project.target), project.folderId, project.contextPaths])
}

export function saveProject(input, { handle } = {}) {
  return navigator.locks.request(LOCK, async () => {
    const projects = await storedProjects()
    const existing = input.id ? projects.find((project) => project.id === input.id) : null
    if (input.id && !existing) throw new Error("This repository link was removed. Add a new link to continue.")
    const url = normalizeProjectUrl(input.url)
    if (projects.some((project) => project.url === url && project.id !== input.id)) {
      throw new Error("This URL already has a repository link. Edit the existing link.")
    }
    if (input.kind !== "github" && input.kind !== "local") throw new Error("Choose a GitHub repository or a local folder.")
    const project = { id: existing?.id ?? crypto.randomUUID(), url, kind: input.kind, contextPaths: [] }
    const selectedPaths = contextPaths(input.contextPaths ?? existing?.contextPaths)
    let newFolderId
    if (input.kind === "github") {
      project.target = repoTarget(input.target ?? existing?.target)
      project.name = `${project.target.owner}/${project.target.repo}`
      if (!existing || (existing.kind === "github" &&
        JSON.stringify(targetScope(existing.target)) === JSON.stringify(targetScope(project.target)))) {
        project.contextPaths = selectedPaths
      }
    } else {
      if (handle && handle.kind !== "directory") throw new Error("Choose a repository folder.")
      if (handle) {
        newFolderId = crypto.randomUUID()
        project.folderId = newFolderId
        project.name = handle.name
      } else if (existing?.folderId) {
        project.folderId = existing.folderId
        project.name = existing.name
        project.contextPaths = selectedPaths
      } else {
        throw new Error("Choose the local repository folder before saving.")
      }
    }
    if (newFolderId) await storeHandle(newFolderId, handle)
    const updated = existing ? projects.map((row) => row.id === existing.id ? project : row) : [...projects, project]
    try {
      await chrome.storage.local.set({ [PROJECTS_STORAGE_KEY]: updated })
    } catch (error) {
      if (newFolderId) await deleteHandle(newFolderId).catch(() => {})
      throw error
    }
    if (existing?.folderId && existing.folderId !== project.folderId) {
      preparedHandles.delete(project.id)
      await deleteHandle(existing.folderId)
    }
    return publicProject(project)
  })
}

export function removeProject(id) {
  return navigator.locks.request(LOCK, async () => {
    const projects = await storedProjects()
    const project = projects.find((row) => row.id === id)
    if (!project) return
    await chrome.storage.local.set({ [PROJECTS_STORAGE_KEY]: projects.filter((row) => row.id !== id) })
    preparedHandles.delete(id)
    if (project.folderId) await deleteHandle(project.folderId)
  })
}

export function chooseLocalFolder() {
  if (typeof globalThis.showDirectoryPicker !== "function") {
    throw new Error("Open Pixelpush Settings in Chrome to choose a local repository folder.")
  }
  return globalThis.showDirectoryPicker(READ_MODE)
}

async function localHandle(project) {
  if (!project?.folderId) throw new Error("This local repository is no longer linked. Choose its folder in Settings.")
  const handle = await readHandle(project.folderId)
  if (!handle) throw new Error("The local folder could not be restored. Choose it again in Settings.")
  return handle
}

export async function prepareLocalFolder(projectId) {
  const project = (await storedProjects()).find((row) => row.id === projectId)
  const handle = await localHandle(project)
  preparedHandles.set(projectId, { handle, folderId: project.folderId })
  return handle.queryPermission(READ_MODE)
}

export function grantLocalFolder(projectId) {
  const prepared = preparedHandles.get(projectId)
  if (!prepared) return Promise.reject(new Error("Open the local repository first, then grant folder access."))
  return prepared.handle.requestPermission(READ_MODE).then(async (permission) => {
    const current = (await storedProjects()).find((row) => row.id === projectId)
    if (current?.folderId !== prepared.folderId) throw new Error("This repository link changed. Reopen the local repository.")
    return permission
  })
}

async function browseDirectory(project, parts) {
  const current = (await storedProjects()).find((row) => row.id === project.id && row.kind === "local")
  const root = await localHandle(current)
  if (await root.queryPermission(READ_MODE) !== "granted") {
    throw new Error("Grant read access to this repository folder in Settings.")
  }
  let directory = root
  for (const part of parts) directory = await directory.getDirectoryHandle(part, { create: false })
  return { directory, root }
}

function visibleEntry(entry) {
  if (entry.type === "file") return isContextFile(entry.path)
  if (entry.type !== "dir") return false
  try {
    return pathParts(entry.path).length > 0
  } catch {
    return false
  }
}

export async function listProjectFiles(project, path = "") {
  const parts = pathParts(path, true)
  if (project.kind === "github") {
    return (await listRepoFiles(project.target, path)).filter(visibleEntry).slice(0, MAX_DIRECTORY_ITEMS)
  }
  const { directory } = await browseDirectory(project, parts)
  const entries = []
  let seen = 0
  for await (const [name, entry] of directory.entries()) {
    const row = { name, path: [...parts, name].join("/"), type: entry.kind === "directory" ? "dir" : entry.kind }
    if (visibleEntry(row)) entries.push(row)
    if (entries.length >= MAX_DIRECTORY_ITEMS || ++seen >= 2000) break
  }
  return entries.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name))
}

export async function readProjectFile(project, path) {
  if (!isContextFile(path)) throw new Error("Choose a supported repository text file.")
  let text
  if (project.kind === "github") {
    text = await readRepoFile(project.target, path, { maxBytes: MAX_FILE_BYTES })
  } else {
    const parts = pathParts(path)
    const name = parts.pop()
    const { directory, root } = await browseDirectory(project, parts)
    const handle = await directory.getFileHandle(name, { create: false })
    const relative = await root.resolve(handle)
    if (!relative || relative.join("/") !== path) throw new Error("This file is outside the linked folder.")
    const file = await handle.getFile()
    if (file.size > MAX_FILE_BYTES) throw new Error("This file is too large for repository context.")
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await file.slice(0, MAX_FILE_BYTES).arrayBuffer())
    } catch {
      throw new Error("This file is not UTF-8 text.")
    }
  }
  if (text.includes("\0") || text.includes("\ufffd")) throw new Error("This file is not UTF-8 text.")
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/.test(text)) {
    throw new Error("This file appears to contain credentials and cannot be used as context.")
  }
  return text
}

export async function loadProjectContext(project) {
  const current = (await storedProjects()).find((row) => row.id === project?.id)
  if (!current || scope(publicProject(current)) !== scope(project)) {
    throw new Error("This repository link changed. Reopen the draft to review its context files.")
  }
  const files = await Promise.all(contextPaths(current.contextPaths).map(async (path) => {
    try {
      const text = await readProjectFile(current, path)
      return { label: path, text: text.slice(0, MAX_EXCERPT_LENGTH) }
    } catch (error) {
      throw new Error(`${path}: ${error.message}`)
    }
  }))
  const latest = (await storedProjects()).find((row) => row.id === current.id)
  if (!latest || scope(latest) !== scope(current)) throw new Error("The repository link changed while reading context.")
  return files
}
