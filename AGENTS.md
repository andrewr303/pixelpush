# Pixelpush

A Manifest V3 browser extension. `extension/` is loaded as it is: no build step, and no source tree for the compiled files.

## Skills

At the start of every task, and again when the task changes, load each skill whose trigger matches before you act. Repo skills are in `.claude/skills/<name>/SKILL.md`, with the same copies in `.agents/skills/`.

| When | Skill |
| --- | --- |
| Any coding task: writing, fixing, refactoring or reviewing code, or choosing a dependency | `ponytail` |
| Reviewing a diff, branch, commit or PR | `ponytail-review` |
| Auditing the repo or a folder, or asked what can be deleted | `ponytail-audit` |
| Listing deferred `shortcut:` comments | `ponytail-debt` |
| Asked what ponytail saves, or how to use it | `ponytail-gain`, `ponytail-help` |

Run `ponytail-task-to-pr` only when the user calls it by name, because it pushes and posts on GitHub.

For other work, check the skills your tool lists and the rest of these folders, and load the ones that fit. This file and the user's request override any skill, including on reply format, checks, review rounds and PR comments.

## Checks

- `npm run verify` is the only gate, and CI (`.github/workflows/ci.yml`) runs it on pull requests to `main`. It takes seconds and needs no `npm install`. Run it before you share a change.
- One test file: `node --test scripts/linear.test.mjs`. One test: add `--test-name-pattern="<name>"` before the path.
- `npm run preview` serves the side panel in a normal tab at `http://localhost:4173/__preview/?demo=1` with `chrome.*` stubbed. Use it for panel layout and styles. Selection, audit, capture and AI need the real extension.
- For the real extension, load `extension/` unpacked. After an edit, reload it in `chrome://extensions` and reopen the side panel. To automate this, use Chromium or Chrome for Testing: branded Chrome 137 and later ignores `--load-extension`.
- No check runs the audit detector. After changing a rule, scan both fixtures by hand as described in `docs/development.md` ("Run a scan against a fixture"). `clean.html` should stay quiet.

## Compiled files

- `panel/panel.js`, `background.js`, `content-scripts/inspector.js`, `content-scripts/audit.js` and `panel/tailwind.css` (all under `extension/`) are compiled output, and they are edited in place. Before editing one, read "Working with the compiled bundles" in `docs/development.md`.
- Recent features live in readable files next to the bundles, such as `panel/box-model.js`, with only a small edit in the bundle to connect them. Logic added to a bundle has to be written and maintained in minified code.
- Tailwind is not run here, so a utility class that is not already in `tailwind.css` has no effect. Put new styles in `panel/pixelpush.css` or the feature's own stylesheet.

## Traps

- `verify` rejects a fixed list of strings anywhere under `extension/`, including comments and UI text. One is the ordinary phrase "coding agent". The list is `forbidden` in `scripts/verify.mjs`.
- The isolated-world content scripts are listed in `manifest.json` and again in `background.js`, which injects them into tabs that are already open. Nothing checks that the two lists match.
- Content scripts cannot read `chrome.storage.local`, because `service-worker.js` limits it to trusted extension contexts. The limit keeps the stored API keys away from scripts that run in web pages. Content scripts get what they need by messaging the worker.
- The `chrome://*/*` host permission looks unused but is deliberate. `docs/privacy-and-permissions.md` gives the reason for each permission, so read it before changing one.

## Local bridge

`npm run bridge` starts `bridge/server.mjs`, which lets the extension run the user's installed CLI agents in a local repo.

- The `127.0.0.1` binding, the Host and Origin checks and the session token are the bridge's security boundary. Do not loosen them, because a job runs programs on the user's machine.
- A dispatched job starts a real CLI that can edit files and use paid quota. Plan mode sets a CLI flag only for Claude and Codex; the other CLIs get it as a prompt instruction. In tests, pass a stub `runCliAgent`, as `scripts/agent-bridge.test.mjs` does.

Before cutting a version, read "Release and packaging" in `docs/development.md`.
