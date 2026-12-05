// Zero-dependency git inspection, working-tree snapshot, per-job diff capture,
// and safe file revert for the Pixelpush local CLI bridge.
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

const MAX_SNAPSHOT_BYTES = 1024 * 1024 // 1 MiB per file cap for safe in-memory rollback
const MAX_DIFF_CHARS = 80_000

function git(cwd, args) {
  try {
    return {
      ok: true,
      out: execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 8 * 1024 * 1024
      })
    }
  } catch (err) {
    return { ok: false, out: "", error: err?.stderr ? String(err.stderr).trim() : String(err?.message || err) }
  }
}

export function isPathInside(rootDir, targetPath) {
  try {
    const canonRoot = realpathSync(resolve(rootDir))
    const absTarget = resolve(canonRoot, targetPath)
    let checkTarget = absTarget
    if (existsSync(absTarget)) {
      checkTarget = realpathSync(absTarget)
    } else {
      const parent = dirname(absTarget)
      if (existsSync(parent)) {
        checkTarget = join(realpathSync(parent), basename(absTarget))
      }
    }
    const rel = relative(canonRoot, checkTarget)
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
  } catch {
    return false
  }
}

function detectFramework(cwd) {
  const pkgPath = join(cwd, "package.json")
  if (!existsSync(pkgPath)) return null
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
    if (deps.next) return "Next.js"
    if (deps.nuxt) return "Nuxt"
    if (deps["@sveltejs/kit"] || deps.svelte) return "Svelte"
    if (deps.astro) return "Astro"
    if (deps.vite && deps.react) return "Vite + React"
    if (deps.vite && deps.vue) return "Vite + Vue"
    if (deps.vite) return "Vite"
    if (deps.react) return "React"
    if (deps.vue) return "Vue"
    return "Node"
  } catch {
    return null
  }
}

export function inspectRepo(cwdInput) {
  const cwd = resolve(String(cwdInput || process.cwd()))
  if (!existsSync(cwd)) {
    return { ok: false, error: `Directory does not exist: ${cwd}` }
  }
  let stats
  try {
    stats = statSync(cwd)
  } catch (err) {
    return { ok: false, error: String(err?.message || err) }
  }
  if (!stats.isDirectory()) {
    return { ok: false, error: `Not a directory: ${cwd}` }
  }
  const canonCwd = realpathSync(cwd)
  const top = git(canonCwd, ["rev-parse", "--show-toplevel"])
  const isGit = top.ok && top.out.trim().length > 0
  const branchRes = isGit ? git(canonCwd, ["rev-parse", "--abbrev-ref", "HEAD"]) : { ok: false, out: "" }
  const statusRes = isGit ? git(canonCwd, ["status", "--porcelain=v1", "-uall"]) : { ok: false, out: "" }
  const dirtyLines = statusRes.ok
    ? statusRes.out.split(/\r?\n/).filter((line) => line.trim().length > 0)
    : []
  return {
    ok: true,
    cwd: canonCwd,
    name: basename(canonCwd),
    isGit,
    gitRoot: isGit ? top.out.trim() : null,
    branch: branchRes.ok ? branchRes.out.trim() : null,
    dirtyCount: dirtyLines.length,
    framework: detectFramework(canonCwd)
  }
}

function parsePorcelain(output) {
  const entries = new Map()
  for (const raw of output.split(/\r?\n/)) {
    if (!raw || raw.length < 4) continue
    const code = raw.slice(0, 2)
    let filePath = raw.slice(3).trim()
    // Handle rename lines: "old -> new"
    const arrow = filePath.indexOf(" -> ")
    if (arrow !== -1) filePath = filePath.slice(arrow + 4)
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      try { filePath = JSON.parse(filePath) } catch {}
    }
    entries.set(filePath, code)
  }
  return entries
}

function safeReadBuffer(absPath) {
  try {
    const st = statSync(absPath)
    if (!st.isFile() || st.size > MAX_SNAPSHOT_BYTES) return null
    return readFileSync(absPath)
  } catch {
    return null
  }
}

export function snapshotWorkingTree(cwdInput) {
  const repo = inspectRepo(cwdInput)
  if (!repo.ok || !repo.isGit) {
    return { isGit: false, cwd: repo.cwd || resolve(cwdInput), gitRoot: null, dirty: new Map(), headExists: false }
  }
  const gitRoot = repo.gitRoot
  const headRes = git(gitRoot, ["rev-parse", "--verify", "HEAD"])
  const statusRes = git(gitRoot, ["status", "--porcelain=v1", "-uall"])
  const porcelain = statusRes.ok ? parsePorcelain(statusRes.out) : new Map()
  const dirty = new Map()
  for (const [relPath, code] of porcelain) {
    const absPath = join(gitRoot, relPath)
    dirty.set(relPath, {
      code,
      existed: existsSync(absPath),
      bytes: safeReadBuffer(absPath)
    })
  }
  return {
    isGit: true,
    cwd: repo.cwd,
    gitRoot,
    headExists: headRes.ok,
    dirty
  }
}

function readHeadBuffer(gitRoot, relPath) {
  try {
    return execFileSync("git", ["show", `HEAD:${relPath.split(sep).join("/")}`], {
      cwd: gitRoot,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: MAX_SNAPSHOT_BYTES * 2
    })
  } catch {
    return null
  }
}

function countPatchStats(patch) {
  let additions = 0
  let deletions = 0
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("+++") || line.startsWith("---")) continue
    if (line.startsWith("+")) additions++
    else if (line.startsWith("-")) deletions++
  }
  return { additions, deletions }
}

export function captureJobDiff(baseline) {
  if (!baseline?.isGit || !baseline.gitRoot) {
    return { filesChanged: [], diffs: [], revertPlan: null }
  }
  const { gitRoot, dirty: beforeDirty, headExists } = baseline
  const afterRes = git(gitRoot, ["status", "--porcelain=v1", "-uall"])
  if (!afterRes.ok) {
    return { filesChanged: [], diffs: [], revertPlan: null }
  }
  const afterMap = parsePorcelain(afterRes.out)
  const candidatePaths = new Set([...beforeDirty.keys(), ...afterMap.keys()])
  const filesChanged = []
  const diffs = []
  const revertEntries = []
  let diffBudget = MAX_DIFF_CHARS

  for (const relPath of [...candidatePaths].sort()) {
    const absPath = join(gitRoot, relPath)
    if (!isPathInside(gitRoot, absPath)) continue

    const hadPreDirty = beforeDirty.has(relPath)
    const preEntry = beforeDirty.get(relPath)
    const beforeBytes = hadPreDirty
      ? preEntry.bytes
      : headExists
        ? readHeadBuffer(gitRoot, relPath)
        : null
    const existedBefore = hadPreDirty ? preEntry.existed : beforeBytes !== null

    const existsNow = existsSync(absPath)
    const afterBytes = existsNow ? safeReadBuffer(absPath) : null

    // Skip files unchanged relative to pre-job snapshot
    if (existedBefore === existsNow) {
      if (!existsNow) continue
      if (beforeBytes && afterBytes && Buffer.compare(beforeBytes, afterBytes) === 0) continue
    }

    const status = !existedBefore && existsNow
      ? "added"
      : existedBefore && !existsNow
        ? "deleted"
        : "modified"

    let patch = ""
    if (status === "added" && afterBytes) {
      const text = afterBytes.toString("utf8")
      const lines = text.split(/\r?\n/).slice(0, 200)
      patch = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}`
    } else if (status === "deleted" && beforeBytes) {
      const text = beforeBytes.toString("utf8")
      const lines = text.split(/\r?\n/).slice(0, 200)
      patch = `--- a/${relPath}\n+++ /dev/null\n@@ -1,${lines.length} +0,0 @@\n${lines.map((l) => `-${l}`).join("\n")}`
    } else {
      const diffRes = git(gitRoot, ["diff", "--no-color", "--", relPath])
      patch = diffRes.ok ? diffRes.out : ""
    }

    if (patch.length > diffBudget) {
      patch = `${patch.slice(0, Math.max(0, diffBudget))}\n… (diff truncated)`
    }
    diffBudget = Math.max(0, diffBudget - patch.length)

    const { additions, deletions } = countPatchStats(patch)
    filesChanged.push(relPath)
    diffs.push({ path: relPath, status, additions, deletions, patch })

    // Record exact revert instruction when we have a trustworthy pre-job baseline
    if (!existedBefore) {
      revertEntries.push({ path: relPath, action: "delete" })
    } else if (beforeBytes !== null) {
      revertEntries.push({ path: relPath, action: "write", bytes: beforeBytes })
    }
  }

  return {
    filesChanged,
    diffs,
    revertPlan: revertEntries.length ? { gitRoot, entries: revertEntries } : null
  }
}

export function revertJob(revertPlan) {
  if (!revertPlan || !revertPlan.gitRoot || !Array.isArray(revertPlan.entries) || revertPlan.entries.length === 0) {
    return { ok: false, error: "No revertable file snapshots are available for this run." }
  }
  const reverted = []
  for (const entry of revertPlan.entries) {
    const absPath = join(revertPlan.gitRoot, entry.path)
    if (!isPathInside(revertPlan.gitRoot, absPath)) {
      return { ok: false, error: `Refused to revert path outside repo: ${entry.path}` }
    }
    if (entry.action === "delete") {
      if (existsSync(absPath)) rmSync(absPath, { force: true })
      reverted.push(entry.path)
    } else if (entry.action === "write" && entry.bytes) {
      mkdirSync(dirname(absPath), { recursive: true })
      writeFileSync(absPath, entry.bytes)
      reverted.push(entry.path)
    }
  }
  return { ok: true, reverted }
}
