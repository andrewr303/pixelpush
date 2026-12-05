// Service worker entry. background.js is the compiled worker (side panel,
// audit relay, AI router); capture/worker.js adds quick capture; agent/worker.js
// bridges the panel to the local CLI daemon on 127.0.0.1.
chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {})
importScripts("background.js", "capture/worker.js", "agent/worker.js")
