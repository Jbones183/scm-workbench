/* Native OS-action facade.
 *
 * Packaged windows use the worker RPC for actions that belong to the host OS.
 * Browser mode keeps the existing HTTP compatibility routes. Once a callable
 * native bridge is selected, its rejection is the action's result: never retry
 * the action through HTTP.
 */

import { getTauriInvoke } from "./transport.js";


function browserJson(path, options) {
  return fetch(path, options).then(response => response.json().catch(() => ({})));
}


// The browser server refuses side-effecting GETs without this header: a
// cross-origin page cannot add it without a CORS preflight the server rejects.
const BROWSER_ACTION = Object.freeze({ headers: { "X-SCM-Workbench-Action": "1" } });


function nativeOrBrowser(method, params, browserPath, options) {
  const invoke = getTauriInvoke();
  if (invoke) return invoke("wb_rpc", { method, params });
  return browserJson(browserPath, options);
}


function gameFolderFromPath(path) {
  if (typeof path !== "string") return null;
  const norm = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const m = norm.match(/(?:^|\/)game\/(front|double_sided|back|decklist|output)(?:\/.*)?$/);
  return m ? m[1] : null;
}

/** Open a file: native OS open in Tauri, direct browser download in web/hosted mode. */
export async function openFile(path) {
  const invoke = getTauriInvoke();
  if (invoke) return invoke("wb_rpc", { method: "file.open", params: { path } });
  const a = document.createElement("a");
  a.href = `/api/file?path=${encodeURIComponent(path)}&download=1`;
  a.download = String(path).split(/[\\/]/).pop() || "";
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  return { ok: true };
}


/** Reveal a path: native OS file manager in Tauri, built-in Card Files page in web/hosted mode. */
export async function revealPath(path) {
  const invoke = getTauriInvoke();
  if (invoke) return invoke("wb_rpc", { method: "file.reveal", params: { path } });
  const folder = gameFolderFromPath(path);
  if (folder) {
    const { go } = await import("./nav.js");
    go("files", { folder });
    return { ok: true };
  }
  return browserJson("/api/reveal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
}


/** Open a URL in the operating system's default browser. */
export function openExternalUrl(url) {
  return nativeOrBrowser(
    "url.open",
    { url },
    `/api/file?url=${encodeURIComponent(url)}`,
    BROWSER_ACTION,
  );
}

/** Save an artifact through the native parented dialog and worker grant. */
export function saveArtifact(grantId, suggestedName) {
  const invoke = getTauriInvoke();
  if (!invoke) return Promise.reject(new Error("artifact export requires the app window"));
  return invoke("wb_save_artifact", { grantId, suggestedName });
}
