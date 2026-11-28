import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import {
  browseRepos, connectGitHub, createGitHubIssue, disconnectGitHub, getConnections, githubConnectionsKey,
  listGitHubIssues, listRepoFiles, readRepoFile, tokenSetupUrl
} from "../extension/github/client.js"

const aliceToken = "github_pat_fixtureAlpha"
const bobToken = "ghp_fixtureBeta"
const fileSha = "1".repeat(40)
let storage
let traffic
let respond

beforeEach(() => {
  storage = {}
  traffic = []
  respond = () => Response.json({ message: "Missing fixture" }, { status: 404 })
  let queue = Promise.resolve()
  globalThis.chrome = { storage: { local: {
    async get(key) { return structuredClone({ [key]: storage[key] }) },
    async set(value) { Object.assign(storage, structuredClone(value)) }
  } } }
  mock.method(globalThis, "fetch", async (url, options) => {
    traffic.push({ url, options })
    if (url.pathname === "/user") {
      const login = { [`Bearer ${aliceToken}`]: "alice", [`Bearer ${bobToken}`]: "bob" }[options.headers.Authorization]
      return login ? Response.json({ login }) : Response.json({ message: options.headers.Authorization }, { status: 401 })
    }
    return respond(url, options)
  })
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request(_name, work) {
      const result = queue.then(work)
      queue = result.catch(() => {})
      return result
    } }
  })
})

afterEach(() => mock.restoreAll())

async function target(token = aliceToken) {
  const connection = await connectGitHub(token)
  return { connectionId: connection.id, owner: "demo-org", repo: "web-app", ref: "release/candidate" }
}

test("fine-grained setup asks only for read-only repository contents and write access to issues", () => {
  const url = new URL(tokenSetupUrl)
  assert.equal(url.origin, "https://github.com")
  assert.equal(url.pathname, "/settings/personal-access-tokens/new")
  assert.equal(url.searchParams.get("contents"), "read")
  assert.equal(url.searchParams.get("issues"), "write")
  assert.equal(url.searchParams.has("target_name"), false)
})

test("concurrent connections keep distinct tokens, expose safe metadata, and support disconnect", async () => {
  const [alice, bob] = await Promise.all([connectGitHub(` ${aliceToken} `, "Client A"), connectGitHub(bobToken)])
  assert.deepEqual(alice, { id: alice.id, login: "alice", label: "Client A" })
  assert.deepEqual(bob, { id: bob.id, login: "bob", label: "bob" })
  assert.deepEqual(await getConnections(), [alice, bob])
  await assert.rejects(connectGitHub(aliceToken), /already connected/)
  await disconnectGitHub(alice.id)
  assert.deepEqual(await getConnections(), [bob])
  assert.equal(storage[githubConnectionsKey].some((entry) => entry.token === aliceToken), false)
  const previousCount = traffic.length
  await assert.rejects(browseRepos(alice.id), /no longer connected/)
  assert.equal(traffic.length, previousCount)
})

test("returns a recoverable sign-in error without showing an echoed or invalid token", async () => {
  const rejectedToken = "github_pat_fixtureRejected"
  await assert.rejects(connectGitHub(rejectedToken), (error) => error.status === 401 && !error.message.includes(rejectedToken))
  await assert.rejects(connectGitHub("not a token"), /personal access token/)
  assert.equal(traffic.length, 1)
  assert.deepEqual(await getConnections(), [])
})

test("repository pagination and issue data stay scoped to the chosen credentials and canonical API paths", async () => {
  const repo = await target()
  const bob = await connectGitHub(bobToken)
  respond = (url) => {
    if (url.pathname === "/user/repos") {
      return Response.json([{
        owner: { login: "Demo-org" }, name: "web-app", default_branch: "main", private: true, has_issues: true
      }], { headers: { Link: '<https://untrusted.example/collect>; rel="next"' } })
    }
    return Response.json([
      { number: 19, title: "Keyboard focus", state: "closed", updated_at: "2025-01-01", html_url: "https://untrusted.example" },
      { number: 20, title: "Pull request", state: "closed", pull_request: {} }
    ])
  }
  assert.deepEqual(await browseRepos(bob.id, { page: 2 }), {
    items: [{ owner: "Demo-org", repo: "web-app", fullName: "Demo-org/web-app", defaultBranch: "main", private: true, hasIssues: true }],
    nextPage: 3
  })
  assert.deepEqual(await listGitHubIssues(repo, { state: "closed" }), {
    items: [{ number: 19, title: "Keyboard focus", state: "closed", url: "https://github.com/demo-org/web-app/issues/19", updatedAt: "2025-01-01" }],
    nextPage: null
  })
  const [repoRequest, issuesRequest] = traffic.slice(-2)
  assert.equal(repoRequest.options.headers.Authorization, `Bearer ${bobToken}`)
  assert.equal(repoRequest.url.searchParams.get("page"), "2")
  assert.equal(issuesRequest.options.headers.Authorization, `Bearer ${aliceToken}`)
  assert.equal(issuesRequest.url.searchParams.get("state"), "closed")
  assert.ok(traffic.every(({ url, options }) => url.origin === "https://api.github.com" &&
    options.redirect === "error" && options.credentials === "omit" && options.cache === "no-store"))
})

test("lists directories and reads selected files by immutable blob identifier", async () => {
  const repo = await target()
  respond = (url) => {
    if (url.pathname === `/repos/demo-org/web-app/git/blobs/${fileSha}`) {
      return Response.json({ content: "aGVsbG8=\n", encoding: "base64" })
    }
    return Response.json([
      { name: "hello.js", path: "src/hello.js", type: "file", size: 5, sha: fileSha, download_url: "https://not-the-api.example" },
      { name: "components", path: "src/components", type: "dir", size: 0 },
      { name: "link", path: "src/link", type: "symlink", size: 4, sha: fileSha },
      { name: "module", path: "src/module", type: "file", submodule_git_url: "https://github.com/demo/module", size: 0, sha: fileSha }
    ])
  }
  assert.deepEqual(await listRepoFiles(repo, "src"), [
    { name: "hello.js", path: "src/hello.js", type: "file", size: 5 },
    { name: "components", path: "src/components", type: "dir", size: 0 }
  ])
  assert.equal(await readRepoFile(repo, "src/hello.js"), "hello")
  assert.equal(traffic.at(-2).url.searchParams.get("ref"), "release/candidate")
  assert.equal(traffic.at(-1).url.pathname, `/repos/demo-org/web-app/git/blobs/${fileSha}`)
  await assert.rejects(readRepoFile(repo, "src/hello.js", { maxBytes: 4 }), /4 bytes/)
  await assert.rejects(readRepoFile(repo, "src/link"), /regular file/)
  await assert.rejects(readRepoFile(repo, "src/../secret.txt"), /valid repository path/)
  await assert.rejects(listRepoFiles({ ...repo, repo: ".." }), /valid GitHub owner and repository/)
  assert.equal(traffic.filter(({ url, options }) => url.pathname.includes("/git/blobs/") && options.method === "GET").length, 1)
})

test("rejects binary or oversized blobs after checking directory metadata", async () => {
  const repo = await target()
  respond = (url) => url.pathname.includes("/git/blobs/")
    ? Response.json({ encoding: "base64", content: "AAE=" })
    : Response.json({ entries: [{ name: "file", path: "file", type: "file", size: 2, sha: fileSha }] })
  await assert.rejects(readRepoFile(repo, "file"), /UTF-8 text file/)
  respond = (url) => url.pathname.includes("/git/blobs/")
    ? Response.json({ encoding: "base64", content: "MTIzNA==" })
    : Response.json({ entries: [{ name: "file", path: "file", type: "file", size: 2, sha: fileSha }] })
  await assert.rejects(readRepoFile(repo, "file", { maxBytes: 2 }), /exceeds the size limit/)
})

test("posts only issue creation and does not resend an uncertain write", async () => {
  const repo = await target()
  respond = () => Response.json({ number: 23, title: "Layout fix", state: "open" }, { status: 201 })
  assert.deepEqual(await createGitHubIssue(repo, { title: " Layout fix ", body: "Observed in dev" }), {
    number: 23, title: "Layout fix", state: "open", url: "https://github.com/demo-org/web-app/issues/23"
  })
  const success = traffic.at(-1)
  assert.equal(success.options.method, "POST")
  assert.equal(success.url.pathname, "/repos/demo-org/web-app/issues")
  assert.deepEqual(JSON.parse(success.options.body), { title: "Layout fix", body: "Observed in dev" })

  respond = () => { throw new Error(aliceToken) }
  const before = traffic.length
  await assert.rejects(createGitHubIssue(repo, { title: "Unknown request" }), (error) =>
    error.uncertain && /Check the repository/.test(error.message) && !error.message.includes(aliceToken))
  assert.equal(traffic.length, before + 1)
})
