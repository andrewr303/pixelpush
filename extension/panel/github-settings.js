import { browseRepos, connectGitHub, disconnectGitHub, getConnections, githubConnectionsKey, tokenSetupUrl } from "../github/client.js"
import {
  MAX_CONTEXT_FILES, PROJECTS_STORAGE_KEY,
  chooseLocalFolder, getProjects, grantLocalFolder, listProjectFiles, prepareLocalFolder,
  readProjectFile, removeProject, saveProject
} from "../github/projects.js"

function initialSiteUrl(pageUrl) {
  try {
    const url = new URL(pageUrl)
    return ["https:", "http:"].includes(url.protocol) ? url.origin : ""
  } catch {
    return ""
  }
}

function sourceName(project) {
  return project.kind === "github" ? `${project.target.owner}/${project.target.repo}` : project.name
}

// React is provided by the side panel bundle.
export function createGitHubSettings({ createElement: h, useEffect, useRef, useState }) {
  function button(text, props = {}) {
    return h("button", { type: "button", className: "link-btn", ...props }, text)
  }

  function field(label, element, props) {
    return h("label", { className: "f", ...props }, h("span", null, label), element)
  }

  function feedback(error, status) {
    return h("div", { className: "pp-project-feedback" },
      error && h("p", { className: "hint pp-project-error", role: "alert" }, error),
      status && h("p", { className: "hint", role: "status" }, status)
    )
  }

  function useAction() {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState("")
    const running = useRef(false)
    async function run(action) {
      if (running.current) return
      running.current = true
      setBusy(true)
      setError("")
      try {
        await action()
      } catch (error) {
        if (error.name !== "AbortError") setError(error.message)
      } finally {
        running.current = false
        setBusy(false)
      }
    }
    return { busy, error, run }
  }

  function ConnectionForm({ onConnect, onCancel }) {
    const [label, setLabel] = useState("")
    const [token, setToken] = useState("")
    const { busy, error, run } = useAction()
    return h("form", {
      className: "pp-project-form",
      onSubmit: (event) => {
        event.preventDefault()
        if (!token.trim()) return
        run(async () => {
          const account = await connectGitHub(token, label.trim())
          setToken("")
          onConnect(account)
        })
      }
    },
    field("Connection name (optional)", h("input", {
      className: "input", value: label, disabled: busy, maxLength: 80, placeholder: "Design team",
      onChange: (event) => setLabel(event.target.value)
    })),
    field("GitHub personal access token", h("input", {
      className: "input mono", type: "password", value: token, disabled: busy, required: true,
      autoComplete: "off", spellCheck: false, placeholder: "github_pat_…", "aria-invalid": !!error,
      onChange: (event) => setToken(event.target.value)
    })),
    feedback(error),
    h("div", { className: "pp-project-actions" },
      button(busy ? "Checking token…" : "Connect account", { type: "submit", className: "btn btn-pill", disabled: busy || !token.trim() }),
      button("Cancel", { disabled: busy, onClick: onCancel })
    ))
  }

  function RepositoryPicker({ connection, selected, onSelect }) {
    const [items, setItems] = useState([])
    const [nextPage, setNextPage] = useState(null)
    const [pageError, setPageError] = useState("")
    const [loading, setLoading] = useState(true)
    const { busy, error, run } = useAction()

    useEffect(() => {
      let active = true
      browseRepos(connection).then((result) => {
        if (!active) return
        setItems(result.items)
        setNextPage(result.nextPage)
      }, (error) => {
        if (active) setPageError(error.message)
      }).finally(() => { if (active) setLoading(false) })
      return () => { active = false }
    }, [connection])

    async function loadMore(page) {
      const result = await browseRepos(connection, { page })
      setItems((existing) => [...new Map([...existing, ...result.items].map((item) => [item.fullName, item])).values()])
      setNextPage(result.nextPage)
      setPageError("")
    }

    const options = [...new Map([
      ...(selected ? [{ owner: selected.owner, repo: selected.repo, fullName: `${selected.owner}/${selected.repo}` }] : []),
      ...items
    ].map((item) => [item.fullName, item])).values()]
    return h("div", { className: "pp-project-form" },
      field("Repository", h("select", {
        className: "input", "aria-label": "Repository", value: selected ? `${selected.owner}/${selected.repo}` : "", required: true,
        disabled: loading || busy, onChange: (event) => {
          const repo = items.find((item) => item.fullName === event.target.value)
          onSelect(repo ? {
            connectionId: connection, owner: repo.owner, repo: repo.repo
          } : null)
        }
      },
      h("option", { value: "" }, loading ? "Loading repositories…" : "Choose a repository"),
      options.map((repo) => h("option", { key: repo.fullName, value: repo.fullName },
        repo.private ? `${repo.fullName} (private)` : repo.fullName))
      )),
      !loading && !items.length && !pageError && h("p", { className: "hint" }, "No repositories available to this account."),
      feedback(error || pageError),
      nextPage && button(busy ? "Loading…" : "Load more repositories", { onClick: () => run(() => loadMore(nextPage)), disabled: busy }),
      pageError && button("Retry loading repositories", { onClick: () => run(() => loadMore(1)), disabled: busy })
    )
  }

  function ProjectEditor({ accounts, project, pageUrl, onSave, onCancel }) {
    const [kind, setKind] = useState(project?.kind || (accounts.length ? "github" : "local"))
    const [url, setUrl] = useState(project?.url || initialSiteUrl(pageUrl))
    const [connection, setConnection] = useState(project?.target?.connectionId || accounts[0]?.id || "")
    const [target, setTarget] = useState(project?.target || null)
    const [folder, setFolder] = useState(null)
    const { busy, error, run } = useAction()

    function submit(event) {
      event.preventDefault()
      if (invalidSource) return
      run(async () => {
        const unchanged = kind === project?.kind && (kind === "local"
          ? !folder
          : ["connectionId", "owner", "repo", "ref"].every((key) => target[key] === project.target[key]))
        const saved = await saveProject({
          id: project?.id, url, kind, target: kind === "github" ? target : undefined,
          name: kind === "local" ? (folder?.name || project?.name) : `${target.owner}/${target.repo}`,
          contextPaths: unchanged ? project.contextPaths : []
        }, folder && kind === "local" ? { handle: folder } : {})
        onSave(saved)
      })
    }

    const useExistingFolder = project?.kind === "local"
    const accountAvailable = accounts.some((account) => account.id === connection)
    const invalidSource = kind === "github" ? !accountAvailable || !target : !folder && !useExistingFolder
    return h("form", { className: "pp-project-form pp-project-card", onSubmit: submit },
      field("Site URL", h("input", {
        className: "input", type: "url", value: url, required: true, disabled: busy,
        placeholder: "https://app.example.com", onChange: (event) => setUrl(event.target.value)
      })),
      h("p", { className: "hint" }, "Use a site or dev server URL, such as https://app.example.com or http://localhost:3000. Add a path to match only that part of the site."),
      field("Repository source", h("select", { className: "input", "aria-label": "Repository source", value: kind, disabled: busy, onChange: (event) => setKind(event.target.value) },
        h("option", { value: "github" }, "GitHub repository"),
        h("option", { value: "local" }, "Local folder")
      )),
      kind === "github" && (accounts.length ? h("div", { className: "pp-project-form" },
        field("GitHub account", h("select", {
          className: "input", "aria-label": "GitHub account", value: accountAvailable ? connection : "", disabled: busy, required: true,
          onChange: (event) => { setConnection(event.target.value); setTarget(null) }
        },
        h("option", { value: "" }, "Choose an account"),
        accounts.map((account) => h("option", { key: account.id, value: account.id }, account.label ? `${account.label} (@${account.login})` : `@${account.login}`))
        )),
        accountAvailable && h(RepositoryPicker, { key: connection, connection, selected: target, onSelect: setTarget }),
        target && accountAvailable && field("Branch, tag, or commit (optional)", h("input", {
          className: "input mono", value: target.ref || "", disabled: busy, placeholder: "Default branch",
          onChange: (event) => setTarget((current) => ({ ...current, ref: event.target.value || undefined }))
        }))
      ) : h("p", { className: "hint" }, "Connect a GitHub account to choose a repository.")),
      kind === "local" && h("div", { className: "pp-project-actions" },
        button(folder || useExistingFolder ? "Change folder" : "Choose folder", {
          className: "btn btn-pill", disabled: busy, onClick: () => run(async () => setFolder(await chooseLocalFolder()))
        }),
        h("span", { className: "hint" }, folder?.name || (useExistingFolder ? project.name : "Read-only access"))
      ),
      feedback(error),
      h("div", { className: "pp-project-actions" },
        button(busy ? "Working…" : "Save site link", { type: "submit", className: "btn btn-pill", disabled: busy || invalidSource }),
        button("Cancel", { disabled: busy, onClick: onCancel })
      )
    )
  }

  function ProjectFiles({ project, onSave, onClose }) {
    const [directory, setDirectory] = useState("")
    const [permission, setPermission] = useState(project.kind === "local" ? "checking" : "granted")
    const [selected, setSelected] = useState(project.contextPaths || [])
    const [listing, setListing] = useState({ status: "loading" })
    const [preview, setPreview] = useState(null)
    const [refresh, setRefresh] = useState(0)
    const { busy, error, run } = useAction()

    useEffect(() => {
      if (project.kind !== "local") return undefined
      let current = true
      prepareLocalFolder(project.id).then((state) => {
        if (current) setPermission(state)
      }, () => {
        if (current) setPermission("unavailable")
      })
      return () => { current = false }
    }, [project])

    useEffect(() => {
      if (permission !== "granted") return undefined
      let current = true
      setListing({ status: "loading" })
      listProjectFiles(project, directory).then((files) => {
        if (current) setListing({ status: "ready", files })
      }, (error) => {
        if (current) setListing({ status: "error", error: error.message })
      })
      return () => { current = false }
    }, [project, directory, permission, refresh])

    function openDirectory(next) {
      setPreview(null)
      setDirectory(next)
    }

    function select(path, checked) {
      setSelected((current) => {
        if (!checked) return current.filter((file) => file !== path)
        return current.includes(path) || current.length >= MAX_CONTEXT_FILES ? current : [...current, path]
      })
    }

    return h("div", { className: "pp-project-form pp-project-card" },
      h("h3", { className: "list-title" }, `Files in ${sourceName(project)}`),
      h("p", { className: "hint" }, `Choose up to ${MAX_CONTEXT_FILES} files. Their excerpts can be sent to your AI provider when you opt in during drafting.`),
      permission === "checking" && h("p", { className: "hint", role: "status" }, "Checking folder access…"),
      permission === "unavailable" && h("p", { className: "hint", role: "alert" }, "The folder is unavailable. Edit the site link and select the folder again."),
      ["prompt", "denied"].includes(permission) && button("Grant folder access", {
        className: "btn btn-pill", disabled: busy,
        onClick: () => run(async () => setPermission(await grantLocalFolder(project.id)))
      }),
      permission === "granted" && h("div", { className: "pp-project-form" },
        h("div", { className: "pp-project-actions" },
          directory && button("Up one folder", {
            disabled: busy, onClick: () => openDirectory(directory.split("/").slice(0, -1).join("/"))
          }),
          h("span", { className: "hint mono pp-project-path" }, directory || "Repository root")
        ),
        listing.status === "loading" && h("p", { className: "hint", role: "status" }, "Loading files…"),
        listing.status === "error" && h("div", null,
          feedback(listing.error),
          button("Retry loading files", { onClick: () => setRefresh((current) => current + 1) })
        ),
        listing.files && (listing.files.length ? h("ul", { className: "pp-project-files" },
          listing.files.map((file) => h("li", { key: file.path },
            file.type === "dir"
              ? button(`${file.name}/`, { disabled: busy, onClick: () => openDirectory(file.path), "aria-label": `Open folder ${file.name}` })
              : h("div", { className: "pp-project-file" },
                h("label", null,
                  h("input", {
                    type: "checkbox", checked: selected.includes(file.path),
                    disabled: busy || (selected.length >= MAX_CONTEXT_FILES && !selected.includes(file.path)),
                    onChange: (event) => select(file.path, event.target.checked)
                  }),
                  h("span", null, file.name)
                ),
                button("Preview", {
                  disabled: busy, "aria-label": `Preview ${file.name}`,
                  onClick: () => run(async () => setPreview({ path: file.path, text: await readProjectFile(project, file.path) }))
                })
              )
          ))
        ) : h("p", { className: "hint" }, "No supported files in this folder.")),
        preview && h("div", { className: "pp-project-form pp-project-preview" },
          h("div", { className: "pp-project-actions" },
            h("strong", { className: "pp-project-path" }, preview.path),
            button("Close preview", { onClick: () => setPreview(null) })
          ),
          h("pre", { tabIndex: 0, "aria-label": `Preview of ${preview.path}` }, preview.text.slice(0, 4500))
        )
      ),
      h("p", { className: "hint", role: "status" }, `${selected.length} of ${MAX_CONTEXT_FILES} files selected`),
      selected.length > 0 && h("ul", { className: "pp-project-selected" }, selected.map((path) =>
        h("li", { key: path },
          h("span", { className: "mono pp-project-path" }, path),
          button("Remove", { disabled: busy, "aria-label": `Remove ${path} from AI context`, onClick: () => select(path, false) })
        ))),
      feedback(error),
      h("div", { className: "pp-project-actions" },
        button(busy ? "Working…" : "Save context files", {
          className: "btn btn-pill", disabled: busy, onClick: () => run(async () => {
            const saved = await saveProject({ ...project, contextPaths: selected })
            onSave(saved)
          })
        }),
        button("Close", { disabled: busy, onClick: onClose })
      )
    )
  }

  return function GitHubSettings({ pageUrl }) {
    const [accounts, setAccounts] = useState([])
    const [projects, setProjects] = useState([])
    const [loading, setLoading] = useState(true)
    const [loadError, setLoadError] = useState("")
    const [connectOpen, setConnectOpen] = useState(false)
    const [editing, setEditing] = useState(null)
    const [filesFor, setFilesFor] = useState(null)
    const [message, setMessage] = useState("")
    const [confirm, setConfirm] = useState(null)
    const { busy, error, run } = useAction()

    useEffect(() => {
      let active = true
      let request = 0
      function refresh() {
        const ticket = ++request
        function current() { return active && ticket === request }
        Promise.all([getConnections(), getProjects()]).then(([connections, rows]) => {
          if (!current()) return
          setAccounts(connections)
          setProjects(rows)
          setLoadError("")
        }, (error) => {
          if (current()) setLoadError(error.message)
        }).finally(() => { if (current()) setLoading(false) })
      }
      function onChanged(changes, area) {
        if (area === "local" && (githubConnectionsKey in changes || PROJECTS_STORAGE_KEY in changes)) refresh()
      }
      chrome.storage.onChanged.addListener(onChanged)
      refresh()
      return () => {
        active = false
        chrome.storage.onChanged.removeListener(onChanged)
      }
    }, [])

    function projectSaved(project, status = "Site link saved.") {
      setProjects((current) => current.some((entry) => entry.id === project.id)
        ? current.map((entry) => entry.id === project.id ? project : entry)
        : [...current, project])
      setEditing(null)
      setFilesFor(null)
      setMessage(status)
    }

    function remove(kind, item) {
      run(async () => {
        if (kind === "account") {
          await disconnectGitHub(item.id)
          setAccounts((current) => current.filter((account) => account.id !== item.id))
          setMessage("GitHub account disconnected.")
        } else {
          await removeProject(item.id)
          setProjects((current) => current.filter((project) => project.id !== item.id))
          setMessage("Site link removed.")
        }
        setConfirm(null)
      })
    }

    function removeControl(kind, item, label, affected) {
      if (confirm?.id !== item.id || confirm.kind !== kind) {
        return button("Remove", { disabled: busy, "aria-label": `Remove ${label}`, onClick: () => setConfirm({ id: item.id, kind }) })
      }
      return h("div", { className: "pp-project-form pp-project-confirm" },
        h("p", { className: "hint" }, affected ? `Remove ${label}? Its site links will need another account.` : `Remove ${label}?`),
        h("div", { className: "pp-project-actions" },
          button(kind === "account" ? "Disconnect account" : "Remove site link", {
            className: "btn btn-pill", disabled: busy, onClick: () => remove(kind, item)
          }),
          button("Cancel", { disabled: busy, onClick: () => setConfirm(null) })
        )
      )
    }

    return h("div", { className: "pp-github-settings" },
      h("section", { className: "pp-project-form", "aria-labelledby": "pp-github-heading" },
        h("h2", { className: "list-title", id: "pp-github-heading" }, "GitHub"),
        h("div", { className: "pp-project-form" },
          h("a", { href: tokenSetupUrl, target: "_blank", rel: "noreferrer" }, "Create a fine-grained token"),
          h("p", { className: "hint" }, "Select the resource owner and the repositories you want to use. The link preselects read access to Contents and write access to Issues. Save the token here after GitHub creates it.")
        ),
        loading && h("p", { className: "hint", role: "status" }, "Loading GitHub accounts and site links…"),
        accounts.length > 0 && h("ul", { className: "pp-project-cards" }, accounts.map((account) => {
          const label = account.label || `@${account.login}`
          return h("li", { key: account.id, className: "pp-project-card" },
            h("strong", { className: "pp-project-path" }, label),
            account.label && h("p", { className: "hint" }, `@${account.login}`),
            removeControl("account", account, label, projects.some((project) => project.target?.connectionId === account.id))
          )
        })),
        connectOpen ? h(ConnectionForm, {
          onConnect: (account) => {
            setAccounts((current) => [...current.filter((entry) => entry.id !== account.id), account])
            setConnectOpen(false)
            setMessage(`Connected @${account.login}.`)
          },
          onCancel: () => setConnectOpen(false)
        }) : button("Add GitHub account", { className: "btn btn-pill", disabled: loading, onClick: () => setConnectOpen(true) })
      ),
      h("section", { className: "pp-project-form", "aria-labelledby": "pp-site-links-heading" },
        h("h2", { className: "list-title", id: "pp-site-links-heading" }, "Site links"),
        h("p", { className: "hint" }, "Link a production or dev URL to a GitHub repository or a local folder. For a linked site, Pixelpush can offer the files you select as AI context."),
        projects.length > 0 && h("ul", { className: "pp-project-cards" }, projects.map((project) =>
          h("li", { key: project.id, className: "pp-project-card" },
            h("strong", { className: "pp-project-path" }, sourceName(project)),
            h("p", { className: "hint mono pp-project-path" }, project.url),
            h("p", { className: "hint" }, project.kind === "github" ? `GitHub · ${project.target.ref || "Default branch"}` : "Local folder",
              project.contextPaths?.length ? ` · ${project.contextPaths.length} context ${project.contextPaths.length === 1 ? "file" : "files"}` : ""),
            h("div", { className: "pp-project-actions" },
              button("Browse files", {
                disabled: busy, "aria-label": `Browse files for ${project.url}`,
                onClick: () => { setEditing(null); setConfirm(null); setFilesFor(project.id) }
              }),
              button("Edit", {
                disabled: busy, "aria-label": `Edit site link for ${project.url}`,
                onClick: () => { setFilesFor(null); setConfirm(null); setEditing(project) }
              }),
              removeControl("link", project, project.url)
            ),
            filesFor === project.id && h(ProjectFiles, {
              project, onSave: (saved) => projectSaved(saved, "Context files saved."), onClose: () => setFilesFor(null)
            }),
            editing?.id === project.id && h(ProjectEditor, {
              project: editing, accounts, pageUrl, onSave: projectSaved, onCancel: () => setEditing(null)
            })
          )
        )),
        editing && !editing.id ? h(ProjectEditor, {
          accounts, pageUrl,
          onSave: projectSaved, onCancel: () => setEditing(null)
        }) : button("Add site link", { className: "btn btn-pill", disabled: loading, onClick: () => { setFilesFor(null); setEditing({}) } }),
        feedback(error || loadError, message)
      )
    )
  }
}
