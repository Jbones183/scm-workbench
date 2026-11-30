/* Card-back import boundary.
 *
 * Packaged windows use the dedicated no-argument parented picker command.
 * Browser compatibility accepts an explicit source path only. A selected
 * native bridge is authoritative and never retries through HTTP.
 */
import { getTauriInvoke } from "./transport.js";
import { chooseCustomArt } from "./custom-art-transport.js";

export function canImportBackImage(scope = typeof window === "undefined" ? null : window) {
  return true;
}

export async function importBackImage(path = null) {
  const invoke = getTauriInvoke();
  if (invoke) return invoke("wb_back_image_import", {});
  if (path) {
    const response = await fetch("/api/back-images/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error((result.errors || [result.error || "Import failed"])[0]);
    return result;
  }
  const imported = await chooseCustomArt("back");
  if (!imported) return null;
  if (!imported.imported) {
    throw new Error(imported.failed?.[0]?.error || "Card back upload failed.");
  }
  return { ok: true, name: imported.names?.[0] || "" };
}
