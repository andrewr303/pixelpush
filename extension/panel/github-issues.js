import {
  browseRepos, createGitHubIssue, getConnections, githubConnectionsKey, listGitHubIssues
} from "../github/client.js"
import { getProjects, matchProject, PROJECTS_STORAGE_KEY } from "../github/projects.js"

const emptyPage = { items: [], nextPage: null, error: "", loading: false }
const pendingIssues = new Set()

function repoKey(repo) {
  return `${repo.owner}/${repo.repo}`.toLowerCase()
}

function message(error) {
  return error instanceof Error ? error.message : "The GitHub request failed."
}

export function createGitHubIssues({ createElement: h, useCallback, useEffect, useId, useMemo, useRef, useState }) {
  function usePages(scope, load, keyFor, refreshKey) {
    const generation = useRef(0)
    const inFlight = useRef(false)
    const [result, setResult] = useState(null)
    const current = result?.scope === scope ? result : { ...emptyPage, scope, loading: !!scope }

    const request = useCallback(async (page) => {
      if (!scope || inFlight.current) return
      const requestId = ++generation.current
      const first = page === 1
      inFlight.current = true
      setResult((old) => ({
        ...(first || old?.scope !== scope ? emptyPage : old), scope, error: "", loading: true
      }))
      try {
        const response = await load(page)
        if (generation.current !== requestId) return
        setResult((old) => {
          const merged = new Map()
          for (const item of first || old?.scope !== scope ? [] : old.items) merged.set(keyFor(item), item)
          for (const item of response.items) merged.set(keyFor(item), item)
          return { scope, items: [...merged.values()], nextPage: response.nextPage, loading: false, error: "" }
        })
      } catch (error) {
        if (generation.current !== requestId) return
        setResult((old) => ({
          ...(old?.scope === scope ? old : emptyPage), scope, loading: false, error: message(error)
        }))
      } finally {
        if (generation.current === requestId) inFlight.current = false
      }
    }, [scope, load, keyFor])

    useEffect(() => {
      request(1)
      return () => {
        generation.current++
        inFlight.current = false
      }
    }, [request, refreshKey])

    return {
      ...current,
      refresh: () => request(1),
      more: () => { if (current.nextPage) request(current.nextPage) }
    }
  }

  function requestStatus(result, loadingText, noun) {
    if (result.error) return h("div", { className: "pp-github-issue-status" },
      h("p", { className: "hint", role: "alert" }, result.error),
      h("button", { type: "button", className: "link-btn", onClick: result.nextPage ? result.more : result.refresh }, `Retry ${noun}`)
    )
    if (result.loading) return h("p", { className: "hint", role: "status" }, loadingText)
    if (result.nextPage) return h("button", { type: "button", className: "link-btn", onClick: result.more }, `Load more ${noun}`)
    return null
  }

  const issueKey = (issue) => issue.number

  return function GitHubIssues({
    draft, onDraftChange, pageUrl, onOpenSettings, onCreated,
    onRewrite, rewriteAvailable, rewriting, rewriteError, repoContext, includeRepoContext, onIncludeRepoContextChange
  }) {
    const id = useId()
    const [catalog, setCatalog] = useState({ connections: [], projects: [], loading: true, error: "" })
    const [catalogRefresh, setCatalogRefresh] = useState(0)
    const [selection, setSelection] = useState(null)
    const [issueState, setIssueState] = useState("open")
    const [creation, setCreation] = useState(null)

    useEffect(() => {
      let generation = 0
      function refresh() {
        const request = ++generation
        Promise.all([getConnections(), getProjects()]).then(([connections, projects]) => {
          if (generation === request) setCatalog({ connections, projects, loading: false, error: "" })
        }).catch((error) => {
          if (generation === request) setCatalog({ connections: [], projects: [], loading: false, error: message(error) })
        })
      }
      function onChanged(changes, area) {
        if (area === "local" && (changes[githubConnectionsKey] || changes[PROJECTS_STORAGE_KEY])) refresh()
      }
      refresh()
      chrome.storage?.onChanged?.addListener(onChanged)
      return () => {
        generation++
        chrome.storage?.onChanged?.removeListener(onChanged)
      }
    }, [catalogRefresh])

    const { connections, projects } = catalog
    const mapped = matchProject(pageUrl, projects)
    const mappedTarget = mapped?.kind === "github" && connections.some(({ id }) => id === mapped.target?.connectionId)
      ? mapped.target : null
    const localSelection = selection?.pageUrl === pageUrl && connections.some(({ id }) => id === selection.connectionId)
      ? selection : null
    const connectionId = localSelection?.connectionId || mappedTarget?.connectionId || connections[0]?.id || ""
    const loadRepos = useCallback((page) => browseRepos(connectionId, { page }), [connectionId])
    const repositories = usePages(connectionId, loadRepos, repoKey)
    const defaultRepo = mappedTarget?.connectionId === connectionId ? mappedTarget : null
    const selectedKey = localSelection ? localSelection.repoKey : defaultRepo ? repoKey(defaultRepo) : ""
    const options = defaultRepo && !repositories.items.some((row) => repoKey(row) === repoKey(defaultRepo))
      ? [{ ...defaultRepo, fullName: `${defaultRepo.owner}/${defaultRepo.repo}` }, ...repositories.items]
      : repositories.items
    const chosen = options.find((row) => repoKey(row) === selectedKey)
    const owner = chosen?.owner
    const repository = chosen?.repo
    const target = useMemo(() => owner && repository ? { connectionId, owner, repo: repository } : null, [connectionId, owner, repository])
    const targetId = target ? JSON.stringify([target.connectionId, repoKey(target)]) : ""
    const currentCreation = creation?.targetId === targetId ? creation : null
    const pending = creation?.status === "pending"
    const hasIssues = !!target && chosen?.hasIssues !== false
    const loadIssues = useCallback((page) => listGitHubIssues(target, { page, state: issueState }), [target, issueState])
    const refreshKey = currentCreation?.status === "success" ? currentCreation.issue.number : null
    const issues = usePages(hasIssues ? `${targetId}:${issueState}` : "", loadIssues, issueKey, refreshKey)
    const title = draft.title.trim()
    const body = draft.description
    const signature = JSON.stringify([title, body])
    const sameAsCreated = currentCreation?.status === "success" && currentCreation.signature === signature

    async function submit() {
      if (pending || rewriting || !hasIssues || !title || sameAsCreated || pendingIssues.has(targetId)) return
      pendingIssues.add(targetId)
      setCreation({ targetId, status: "pending", signature })
      let issue
      try {
        issue = await createGitHubIssue(target, { title, body })
        setCreation({ targetId, status: "success", signature, issue })
      } catch (error) {
        setCreation({ targetId, status: "error", signature, error: message(error) })
        return
      } finally {
        pendingIssues.delete(targetId)
      }
      setIssueState("open")
      onCreated?.(issue)
    }

    if (catalog.loading) return h("p", { className: "hint", role: "status" }, "Loading GitHub connections…")
    if (catalog.error) return h("div", { className: "pp-github-issues" },
      h("p", { className: "hint", role: "alert" }, catalog.error),
      h("button", { type: "button", className: "link-btn", onClick: () => setCatalogRefresh((count) => count + 1) }, "Retry GitHub connections")
    )
    if (!connections.length) return h("div", { className: "pp-github-issues" },
      h("h2", { className: "list-title" }, "GitHub issues"),
      h("p", { className: "hint" }, "Connect a personal access token in Settings to create or view repository issues."),
      h("button", { type: "button", className: "btn btn-pill", onClick: onOpenSettings }, "Open GitHub Settings")
    )

    return h("div", { className: "pp-github-issues" },
      h("div", { className: "pp-github-issue-toolbar" },
        h("h2", { className: "list-title" }, "GitHub issues"),
        h("button", { type: "button", className: "link-btn", onClick: onOpenSettings, disabled: pending }, "Manage GitHub")
      ),
      h("div", { className: "pp-github-issue-destination" },
        h("label", { className: "f" },
          h("span", null, "GitHub connection"),
          h("select", {
            className: "input", value: connectionId, disabled: pending,
            onChange: (event) => setSelection({ pageUrl, connectionId: event.target.value, repoKey: "" })
          }, connections.map((connection) => h("option", { key: connection.id, value: connection.id },
            connection.label && connection.label !== connection.login
              ? `${connection.label} (${connection.login})` : connection.login)))
        ),
        h("label", { className: "f" },
          h("span", null, "Repository"),
          h("select", {
            className: "input", value: chosen ? selectedKey : "", disabled: pending || !options.length,
            onChange: (event) => setSelection({ pageUrl, connectionId, repoKey: event.target.value })
          },
          h("option", { value: "" }, "Choose a repository"),
          options.map((row) => h("option", { key: repoKey(row), value: repoKey(row) },
            row.hasIssues === false ? `${row.fullName} (issues disabled)` : row.fullName))
          )
        ),
        requestStatus(repositories, "Loading repositories…", "repositories"),
        !repositories.loading && !repositories.error && !options.length &&
          h("p", { className: "hint" }, "This connection has no accessible repositories."),
        target && !hasIssues && h("p", { className: "hint" }, "Issues are disabled for this repository.")
      ),
      h("section", { className: "pp-composer pp-github-issue-composer", "aria-labelledby": `${id}-composer` },
        h("div", { className: "pp-composer-head" },
          h("h3", { id: `${id}-composer`, className: "pp-composer-title" }, "New GitHub issue")
        ),
        h("div", { className: "pp-composer-body" },
          h("label", { className: "f" },
            h("span", null, "Issue title"),
            h("input", {
              className: "pp-composer-input", value: draft.title, maxLength: 256, "aria-required": true,
              placeholder: "Summarize the issue", disabled: pending || rewriting,
              onChange: (event) => onDraftChange({ ...draft, title: event.target.value })
            })
          ),
          h("label", { className: "f" },
            h("span", null, "Description"),
            h("textarea", {
              className: "pp-composer-desc", value: draft.description, maxLength: 65536,
              placeholder: "Describe what happened and what should change", disabled: pending || rewriting,
              onChange: (event) => onDraftChange({ ...draft, description: event.target.value })
            })
          ),
          onRewrite && h("div", { className: "pp-github-rewrite" },
            repoContext?.paths?.length > 0 && h("label", { className: "f settings-toggle" },
              h("input", {
                type: "checkbox", checked: !!includeRepoContext, disabled: pending || rewriting || !rewriteAvailable,
                onChange: (event) => onIncludeRepoContextChange?.(event.target.checked)
              }),
              h("span", null, `Send ${repoContext.paths.length} selected ${repoContext.paths.length === 1 ? "file" : "files"} from ${repoContext.name} to the configured AI provider`)
            ),
            h("button", {
              type: "button", className: "btn-ghost", onClick: onRewrite,
              disabled: pending || rewriting || !rewriteAvailable
            }, rewriting ? "Rewriting…" : "Rewrite with AI"),
            rewriteError && h("p", { className: "hint", role: "alert" }, rewriteError)
          )
        ),
        currentCreation?.status === "error" && h("p", { className: "hint pp-github-create-feedback", role: "alert" }, currentCreation.error),
        currentCreation?.status === "success" && h("p", { className: "hint pp-github-create-feedback", role: "status" },
          h("a", { href: currentCreation.issue.url, target: "_blank", rel: "noopener noreferrer" }, `Issue #${currentCreation.issue.number} created`)
        ),
        h("div", { className: "pp-composer-foot" },
          h("button", {
            type: "button", className: "btn btn-pill pp-create", onClick: submit,
            disabled: pending || rewriting || !hasIssues || !title || sameAsCreated
          }, pending ? "Creating…" : "Create GitHub issue")
        )
      ),
      hasIssues && h("section", { className: "pp-recent", "aria-labelledby": `${id}-recent` },
        h("div", { className: "pp-github-issue-toolbar" },
          h("h3", { className: "list-title", id: `${id}-recent` }, "Recent issues"),
          h("a", { className: "link-btn", href: `https://github.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/issues`,
            target: "_blank", rel: "noopener noreferrer" }, "View on GitHub")
        ),
        h("div", { className: "pp-segmented pp-github-issue-filter", role: "group", "aria-label": "Issue status" },
          ["open", "closed"].map((state) => h("button", {
            key: state, type: "button", "aria-pressed": state === issueState, disabled: pending,
            onClick: () => setIssueState(state)
          }, state === "open" ? "Open" : "Closed"))
        ),
        issues.items.length > 0 && h("ul", { className: "pp-issue-list" },
          issues.items.map((issue) => h("li", { key: issue.number },
            h("a", { className: "pp-issue-row", href: issue.url, target: "_blank", rel: "noopener noreferrer" },
              h("span", { className: "pp-issue-id" }, `#${issue.number}`),
              h("span", { className: "pp-issue-title", title: issue.title }, issue.title)
            )
          ))
        ),
        !issues.loading && !issues.error && !issues.items.length &&
          h("p", { className: "pp-issue-empty" }, `No ${issueState} issues on this page.`),
        requestStatus(issues, "Loading issues…", "issues")
      )
    )
  }
}
