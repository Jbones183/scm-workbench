/* Decklist import boundary.
 *
 * Packaged Tauri windows invoke the dedicated no-argument native command.
 * Standalone browser mode exposes a standard file picker that uploads the
 * selected decklist (.xml, .txt, etc.) to /api/decklists/upload.
 */
import { getTauriInvoke } from "./transport.js";

const DECKLIST_ACCEPT = ".xml,.txt,.dec,.ydk,.ydke,.cod,.o8d,.json,.csv,text/xml,application/xml,text/plain";

export function canImportDecklist(scope = typeof window === "undefined" ? null : window) {
  return true;
}

export async function importDecklist(path = null) {
  const invoke = getTauriInvoke();
  if (invoke) return invoke("wb_decklist_import", {});
  if (path) {
    const response = await fetch("/api/decklists/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error((result.errors || [result.error || "Import failed"])[0]);
    return result;
  }

  // Browser file picker -> upload bytes to /api/decklists/upload
  const input = document.createElement("input");
  input.type = "file";
  input.accept = DECKLIST_ACCEPT;
  input.hidden = true;
  const file = await new Promise((resolve, reject) => {
    const done = value => { input.remove(); resolve(value); };
    input.onchange = () => done((input.files && input.files[0]) || null);
    input.oncancel = () => done(null);
    input.onerror = () => { input.remove(); reject(new Error("Could not open the file picker.")); };
    document.body.append(input);
    input.click();
  });
  if (!file) return null;

  const query = new URLSearchParams({ name: file.name });
  const response = await fetch(`/api/decklists/upload?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((result.errors || [result.error || "Upload failed"])[0]);
  return result;
}
