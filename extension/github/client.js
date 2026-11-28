const API = "https://api.github.com"
const API_VERSION = "2026-03-10"
const AUTH_LOCK = "pixelpush:github-storage"
const REQUEST_MS = 15_000
const MAX_FILE_BYTES = 32_768
const TOKEN = /^(?:github_pat_[a-zA-Z0-9_]+|ghp_[a-zA-Z0-9]+)$/
const REPO_OWNER = /^[a-zA-Z0-9-]{1,100}$/
const REPO_NAME = /^[a-zA-Z0-9_.-]{1,100}$/
const GIT_SHA = /^[a-f0-9]{40}$/i

export const githubConnectionsKey = "pixelpushGitHubConnections"
export const tokenSetupUrl = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: "Pixelpush",
  description: "Read repository files and file issues from Pixelpush",
  contents: "read",
  issues: "write"
})}`

class GitHubError extends Error {
  constructor(message, { status, uncertain = false } = {}) {
    super(message)
    this.name = "GitHubError"
    this.status = status
    this.uncertain = uncertain
  }
}

function unknownIssueResult(status) {
  return new GitHubError("GitHub did not confirm whether the issue was created. Check the repository’s issues before trying again.", {
    status, uncertain: true
  })
}

function responseError(response, writing) {
  const { status, headers } = response
  if (writing && (status === 408 || status >= 500)) return unknownIssueResult(status)
  if (status === 401) return new GitHubError("GitHub rejected this token. Check whether it expired or was revoked.", { status })
  if (status === 429 || (status === 403 && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")))) {
    return new GitHubError("GitHub’s rate limit was reached. Wait before trying again.", { status })
  }
  if (status === 403 || status === 404) {
    return new GitHubError("GitHub could not grant access to this resource. Check the token’s repository selection, permissions, and organization approval.", { status })
  }
  if (status === 410) return new GitHubError("Issues may be disabled for this GitHub repository.", { status })
  if (status === 422) return new GitHubError("GitHub could not accept these values. Check the issue title and description before trying again.", { status })
  return new GitHubError(`GitHub returned HTTP ${status}.`, { status })
}

async function request(token, path, { query, body } = {}) {
  const url = new URL(`${API}${path}`)
  if (query) url.search = new URLSearchParams(query)
  const writing = body !== undefined
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": API_VERSION
  }
  if (writing) headers["Content-Type"] = "application/json"
  let response
  try {
    response = await fetch(url, {
      method: writing ? "POST" : "GET",
      headers,
      ...(writing && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(REQUEST_MS),
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store"
    })
  } catch (error) {
    if (writing) throw unknownIssueResult()
    throw new GitHubError(error?.name === "TimeoutError" ? "GitHub took too long to respond." : "Could not reach GitHub.")
  }
  if (!response.ok) throw responseError(response, writing)
  try {
    return { data: await response.json(), headers: response.headers }
  } catch {
    if (writing) throw unknownIssueResult(response.status)
    throw new GitHubError("GitHub returned a response Pixelpush could not read.", { status: response.status })
  }
}

async function readConnections() {
  const { [githubConnectionsKey]: saved } = await chrome.storage.local.get(githubConnectionsKey)
  if (!Array.isArray(saved)) return []
  return saved.filter((connection) => {
    const { id, login, label, token } = connection ?? {}
    return typeof id === "string" && typeof login === "string" && typeof label === "string" && typeof token === "string" && TOKEN.test(token)
  })
}

function connectionMetadata({ id, login, label }) {
  return { id, login, label }
}

export async function getConnections() {
  return (await readConnections()).map(connectionMetadata)
}

export async function connectGitHub(raw, label = "") {
  const token = typeof raw === "string" ? raw.trim() : ""
  if (token.length > 512 || !TOKEN.test(token)) throw new GitHubError("Enter a GitHub personal access token.")
  const { data: user } = await request(token, "/user")
  if (typeof user?.login !== "string" || !REPO_OWNER.test(user.login)) {
    throw new GitHubError("GitHub did not return an account for that token.")
  }
  return navigator.locks.request(AUTH_LOCK, async () => {
    const connections = await readConnections()
    if (connections.some((entry) => entry.token === token)) throw new GitHubError("This GitHub token is already connected.")
    const name = typeof label === "string" ? label.trim().slice(0, 80) : ""
    const connection = { id: crypto.randomUUID(), login: user.login, label: name || user.login, token }
    await chrome.storage.local.set({ [githubConnectionsKey]: [...connections, connection] })
    return connectionMetadata(connection)
  })
}

export function disconnectGitHub(id) {
  return navigator.locks.request(AUTH_LOCK, async () => {
    const connections = await readConnections()
    const remaining = connections.filter((connection) => connection.id !== id)
    if (remaining.length !== connections.length) await chrome.storage.local.set({ [githubConnectionsKey]: remaining })
  })
}

async function tokenFor(id) {
  const binding = (await readConnections()).find((connection) => connection.id === id)
  if (!binding) throw new GitHubError("This GitHub token is no longer connected. Choose an available connection in Settings.")
  return binding.token
}

function repoPath(target) {
  const { owner, repo } = target ?? {}
  if (typeof owner !== "string" || typeof repo !== "string" || !REPO_OWNER.test(owner) || !REPO_NAME.test(repo) ||
      repo === "." || repo === "..") {
    throw new GitHubError("Choose a valid GitHub owner and repository.")
  }
  return `/repos/${owner}/${repo}`
}

function fileSegments(path) {
  if (typeof path !== "string" || path.length > 1024) throw new GitHubError("Choose a valid repository path.")
  if (path === "") return []
  const parts = path.split("/")
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\\u0000-\u001f\u007f]/.test(part))) {
    throw new GitHubError("Choose a valid repository path.")
  }
  return parts
}

function contentRoute(target, path) {
  const suffix = fileSegments(path).map(encodeURIComponent).join("/")
  return `${repoPath(target)}/contents${suffix ? `/${suffix}` : ""}`
}

function refQuery({ ref }) {
  if (ref === undefined || ref === "") return undefined
  if (typeof ref !== "string" || ref.length > 255 || /[\u0000-\u001f\u007f]/.test(ref)) throw new GitHubError("Choose a valid GitHub branch or ref.")
  return { ref }
}

function paged(response, page, items) {
  // Use our own endpoint and increments. Link values are never fetched.
  const hasNext = /;\s*rel="?next"?(?=\s*[,;]|\s*$)/i.test(response.headers.get("link") ?? "")
  return { items, nextPage: hasNext ? page + 1 : null }
}

function requireArray(data) {
  if (!Array.isArray(data)) throw new GitHubError("GitHub returned an unexpected result.")
  return data
}

function validPage(page) {
  if (!Number.isSafeInteger(page) || page < 1) throw new GitHubError("Choose a valid GitHub page.")
  return page
}

export async function browseRepos(connectionId, { page = 1 } = {}) {
  validPage(page)
  const response = await request(await tokenFor(connectionId), "/user/repos", {
    query: { page, per_page: 50, sort: "updated", affiliation: "owner,collaborator,organization_member" }
  })
  const items = requireArray(response.data).flatMap((repo) => {
    const owner = repo?.owner?.login
    const name = repo?.name
    if (typeof owner !== "string" || typeof name !== "string" || !REPO_OWNER.test(owner) || !REPO_NAME.test(name) || name === "." || name === "..") return []
    return [{
      owner, repo: name, fullName: `${owner}/${name}`, defaultBranch: typeof repo.default_branch === "string" ? repo.default_branch : "",
      private: repo.private === true, hasIssues: repo.has_issues === true
    }]
  })
  return paged(response, page, items)
}

async function directoryEntries(token, target, path) {
  const { data } = await request(token, contentRoute(target, path), { query: refQuery(target) })
  const entries = Array.isArray(data) ? data : data?.entries
  if (!Array.isArray(entries)) throw new GitHubError("GitHub did not return a repository directory.")
  const prefix = path ? `${path}/` : ""
  return entries.filter((entry) => {
    const name = entry?.name
    return typeof name === "string" && name && !/[\/\\\u0000-\u001f\u007f]/.test(name) &&
      name !== "." && name !== ".." && entry.path === prefix + name &&
      (entry.type === "dir" || (entry.type === "file" && !entry.submodule_git_url))
  })
}

export async function listRepoFiles(target, path = "") {
  const entries = await directoryEntries(await tokenFor(target?.connectionId), target, path)
  return entries.map(({ name, path, type, size }) => ({ name, path, type, size }))
}

export async function readRepoFile(target, path, { maxBytes = MAX_FILE_BYTES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new GitHubError("Choose a valid file size limit.")
  const limit = Math.min(maxBytes, MAX_FILE_BYTES)
  const segments = fileSegments(path)
  if (!segments.length) throw new GitHubError("Choose a repository file.")
  const token = await tokenFor(target?.connectionId)
  const entries = await directoryEntries(token, target, segments.slice(0, -1).join("/"))
  const entry = entries.find((item) => item.path === path && item.type === "file")
  // Resolve the selected file through its listed blob SHA. The contents endpoint
  // can follow symlinks, and its download URLs can point outside the API origin.
  if (!entry || !GIT_SHA.test(entry.sha ?? "")) throw new GitHubError("GitHub did not return a regular file at that path.")
  if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > limit) {
    throw new GitHubError(`Choose a text file no larger than ${limit.toLocaleString()} bytes.`)
  }
  const { data } = await request(token, `${repoPath(target)}/git/blobs/${entry.sha}`)
  if (data?.encoding !== "base64" || typeof data.content !== "string") throw new GitHubError("GitHub did not return text file contents.")
  const encoded = data.content.replace(/\s/g, "")
  if (encoded.length > Math.ceil(limit / 3) * 4) throw new GitHubError("That repository file exceeds the size limit.")
  try {
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
    if (bytes.length > limit || bytes.includes(0)) throw new Error()
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new GitHubError("Choose a UTF-8 text file within the size limit.")
  }
}

function issueSummary(target, item) {
  if (!Number.isSafeInteger(item?.number) || item.number < 1 || typeof item.title !== "string" ||
      !["open", "closed"].includes(item.state) ||
      item.pull_request) return null
  return {
    number: item.number,
    title: item.title,
    state: item.state,
    url: `https://github.com/${target.owner}/${target.repo}/issues/${item.number}`
  }
}

export async function listGitHubIssues(target, { page = 1, state = "open" } = {}) {
  validPage(page)
  if (!["open", "closed", "all"].includes(state)) throw new GitHubError("Choose a valid GitHub issue state.")
  const path = `${repoPath(target)}/issues`
  const response = await request(await tokenFor(target.connectionId), path, { query: { page, state, per_page: 30 } })
  const items = requireArray(response.data).flatMap((issue) => {
    const summary = issueSummary(target, issue)
    return summary ? [{ ...summary, updatedAt: typeof issue.updated_at === "string" ? issue.updated_at : "" }] : []
  })
  return paged(response, page, items)
}

export async function createGitHubIssue(target, { title, body = "" } = {}) {
  const heading = typeof title === "string" ? title.trim() : ""
  if (!heading || heading.length > 256) throw new GitHubError("Enter an issue title of up to 256 characters.")
  if (typeof body !== "string" || body.length > 65_536) throw new GitHubError("Enter an issue description of up to 65,536 characters.")
  const path = `${repoPath(target)}/issues`
  const { data } = await request(await tokenFor(target.connectionId), path, { body: { title: heading, body } })
  const issue = issueSummary(target, data)
  if (!issue) throw unknownIssueResult()
  return issue
}
