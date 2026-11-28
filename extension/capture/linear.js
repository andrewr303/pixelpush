// Linear operations specific to the capture composer.
import { cachedWorkspaceData, LinearError, queryWorkspace as query } from "../linear/connection.js"

export function teams(ws, fresh = false) {
  return cachedWorkspaceData(ws, "capture", "teams", async () => {
    const data = await query(ws, `query PixelpushCaptureTeams { teams(first: 100) { nodes { id name key color } } }`)
    return (data.teams?.nodes || []).sort((a, b) => a.name.localeCompare(b.name))
  }, { fresh })
}

const STATE_ORDER = ["triage", "backlog", "unstarted", "started", "completed", "canceled"]

export function teamMeta(ws, teamId, fresh = false) {
  return cachedWorkspaceData(ws, "capture", `team:${teamId}`, async () => {
    const data = await query(
      ws,
      `query PixelpushCaptureTeam($id: String!) {
        team(id: $id) {
          id name key color
          defaultIssueState { id }
          states(first: 100) { nodes { id name type position color } }
          projects(first: 100) { nodes { id name completedAt canceledAt } }
          members(first: 150) { nodes { id name displayName active } }
          labels(first: 150) { nodes { id name color } }
        }
        issueLabels(first: 150) { nodes { id name color team { id } } }
      }`,
      { id: teamId }
    )
    const t = data.team
    if (!t) throw new LinearError("Linear did not return that team")
    const states = (t.states?.nodes || []).sort(
      (a, b) => STATE_ORDER.indexOf(a.type) - STATE_ORDER.indexOf(b.type) || a.position - b.position
    )
    const teamLabels = t.labels?.nodes || []
    const workspaceLabels = (data.issueLabels?.nodes || []).filter((l) => !l.team)
    const labels = [...teamLabels, ...workspaceLabels.filter((w) => !teamLabels.some((l) => l.id === w.id))]
    return {
      id: t.id,
      name: t.name,
      key: t.key,
      color: t.color,
      defaultStateId: t.defaultIssueState?.id || states.find((s) => s.type === "backlog")?.id || states[0]?.id || null,
      states,
      projects: (t.projects?.nodes || []).filter((p) => !p.completedAt && !p.canceledAt).sort((a, b) => a.name.localeCompare(b.name)),
      members: (t.members?.nodes || []).filter((m) => m.active !== false).sort((a, b) => (a.name || "").localeCompare(b.name || "")),
      labels: labels.map(({ id, name, color }) => ({ id, name, color })).sort((a, b) => a.name.localeCompare(b.name))
    }
  }, { fresh })
}

export async function uploadImage(ws, blob, filename) {
  const data = await query(
    ws,
    `mutation PixelpushCaptureUpload($contentType: String!, $filename: String!, $size: Int!) {
      fileUpload(contentType: $contentType, filename: $filename, size: $size) {
        success
        uploadFile { uploadUrl assetUrl headers { key value } }
      }
    }`,
    { contentType: blob.type || "image/png", filename, size: blob.size }
  )
  const file = data.fileUpload?.uploadFile
  if (!data.fileUpload?.success || !file?.uploadUrl || !file.assetUrl) throw new LinearError("Linear did not accept the screenshot upload")
  const headers = { "Content-Type": blob.type || "image/png", "Cache-Control": "public, max-age=31536000" }
  for (const h of file.headers || []) headers[h.key] = h.value
  const put = await fetch(file.uploadUrl, { method: "PUT", headers, body: blob, signal: AbortSignal.timeout(30_000) })
  if (!put.ok) throw new LinearError(`The screenshot upload failed (${put.status})`)
  return file.assetUrl
}

export async function createIssue(ws, input) {
  const data = await query(
    ws,
    `mutation PixelpushCaptureCreate($input: IssueCreateInput!) {
      issueCreate(input: $input) { success issue { id identifier title url team { name } } }
    }`,
    { input }
  )
  const issue = data.issueCreate?.issue
  if (data.issueCreate?.success !== true || !issue?.id || !issue.identifier || !issue.url) throw new LinearError("Linear declined to create the issue")
  return issue
}

export async function attachLink(ws, issueId, url, title) {
  try {
    await query(
      ws,
      `mutation PixelpushCaptureLink($issueId: String!, $url: String!, $title: String) {
        attachmentLinkURL(issueId: $issueId, url: $url, title: $title) { success }
      }`,
      { issueId, url, title }
    )
  } catch {}
}
