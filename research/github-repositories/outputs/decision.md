# Pixelpush GitHub integration research

Review performed manually using seven GitHub search queries, the Awesome directory and pinned default-branch source. The optional discovery and evaluation accelerators were unavailable. The Awesome directory returned no curated match for the combined request. Independent GitHub metadata and source records are in [sources](../sources/).

| Requirement | Pinned candidate | Observed pattern | Pixelpush decision |
| --- | --- | --- | --- |
| GitHub authentication | [`octokit/core.js@6432a6fa:src/index.ts`](https://github.com/octokit/core.js/blob/6432a6fa68e89c296e927cbbb6c02f16a1040ba1/src/index.ts) (`src_repo_1`) | Plugin-capable browser client | Keep the existing dependency-free extension and a fixed REST origin. |
| Pagination | [`octokit/plugin-paginate-rest.js@6c2cd8f2:src/iterator.ts`](https://github.com/octokit/plugin-paginate-rest.js/blob/6c2cd8f21dca5acf34c9dfd5a4971e524a3061b0/src/iterator.ts) (`src_repo_2`) | Extracts the next relation from the response Link header | Recognize the relation and construct the next URL locally. |
| Issue creation | [`cli/cli@aec38089:pkg/cmd/issue/create/create.go`](https://github.com/cli/cli/blob/aec38089147ae38264668843fa6126022c56a0e4/pkg/cmd/issue/create/create.go) (`src_repo_3`) | Explicit issue creation command | Use a repository and draft that stay visible through submission. |
| Repository reads | [`microsoft/vscode-pull-request-github@0f1375c0:src/github/githubRepository.ts`](https://github.com/microsoft/vscode-pull-request-github/blob/0f1375c0e0d6b9f73c5e2a4b9aa462dbc904ce25/src/github/githubRepository.ts) (`src_repo_4`) | Reads files for a selected ref and can fetch a Git blob | Use an exact parent-directory entry and fetch the corresponding blob SHA with a size cap. |
| Local folders | [`microsoft/vscode@6c61c4b6:src/vs/workbench/services/dialogs/browser/fileDialogService.ts`](https://github.com/microsoft/vscode/blob/6c61c4b6da58cf850ce332db40fe979e76f953e8/src/vs/workbench/services/dialogs/browser/fileDialogService.ts) (`src_repo_5`) | Uses browser file picker and directory handles | Remember read-only handles in the browser profile. |
| Directory access | [`GoogleChromeLabs/browser-fs-access@c1bb6886:src/fs-access/directory-open.mjs`](https://github.com/GoogleChromeLabs/browser-fs-access/blob/c1bb6886207690b72f5a4e82bc1e6aad09d2e1ec/src/fs-access/directory-open.mjs) (`src_repo_6`) | Opens a directory and enumerates file handles | Browse one directory at a time, with no scan during AI drafting. |
| Repository context | [`continuedev/continue@5522c6f4:docs/customize/deep-dives/custom-providers.mdx`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/docs/customize/deep-dives/custom-providers.mdx) (`src_repo_7`) | Documents tree and other explicit context providers | Show the filenames and require an opt-in before sending bounded excerpts. |
| Broad repository maps | [`Aider-AI/aider@5dc9490b:aider/repomap.py`](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/repomap.py) (`src_repo_8`) | Builds a repository map from source files | A broad map would read beyond the chosen files; keep file selection explicit. |

The screen used default-branch commit timestamps and changed-file counts. The 75-day window was relaxed to 180 days and 50 stars for the pagination and context references. Aider’s default-branch result fell outside the relaxed window and is included only as a historical comparison. The file receipts record available README, test, and license files. Pixelpush uses original code with no candidate source copied.

The token link uses GitHub’s documented prefill fields for read-only Contents and writable Issues. The issue client stays on the fixed API host and sends only explicit issue creation writes. The selected ref controls repository reads and the exact GitHub repository controls issue routing. [Token template fields](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#pre-filling-fine-grained-personal-access-token-details-using-url-parameters) · [Issue endpoints](https://docs.github.com/en/rest/issues/issues) · [Contents endpoints](https://docs.github.com/en/rest/repos/contents) · `clm_pat`, `clm_files`, `clm_issue`

Site link matching preserves scheme, host and development port and gives a longer, matching path prefix precedence. Browser-managed local directory handles support read-only access and remain local. Selected references are read on demand for drafting. [File System Access](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access) · [Chrome extension storage](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies) · `clm_local`

## Unresolved

Live organization approval and private-repository access depend on a real user token. Local directory permission behavior at the desktop picker was outside the unattended fixture tests. GitHub has no general screenshot upload endpoint in the issue creation flow used here.

## Refuted

A successful authentication check cannot establish that the user chose only the suggested repository permissions. Pixelpush verifies access through the selected repository operations and recommends the guided fine-grained token setup.
