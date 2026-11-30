/* pages/files — built-in File Manager & Custom Card Uploader for browser/hosted mode. */

import { $, PAGES, S, confirmModal, el, fmtBytes, ico, pageHead, toast } from "../core.js";
import { CUSTOM_ART_ACCEPT, chooseCustomArt, importCustomArtFiles } from "../custom-art-transport.js";
import { deleteImages } from "../fs-transport.js";
import { refreshInfo } from "../info.js";
import { go } from "../nav.js";

const FOLDERS = [
  { key: "front", label: "Fronts", rel: "game/front", kind: "images", uploadHint: "Drop custom card fronts here or click to browse (PNG, JPG, WebP — up to 256 files, 32 MiB each)" },
  { key: "double_sided", label: "Double-sided", rel: "game/double_sided", kind: "images", uploadHint: "Drop double-sided card backs here or click to browse (filenames match front art)" },
  { key: "back", label: "Card back", rel: "game/back", kind: "images", single: true, uploadHint: "Drop one shared card back image here or click to browse (replaces existing back)" },
  { key: "decklist", label: "Decklists", rel: "game/decklist", kind: "decklist", uploadHint: "Drop MPCFill .xml or decklist .txt files here or click to browse" },
  { key: "output", label: "Output PDFs", rel: "game/output", kind: "output", uploadHint: null },
];

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".jpe", ".jfif", ".png", ".apng", ".gif", ".webp", ".tif", ".tiff", ".bmp", ".avif"]);
const DECKLIST_ACCEPT = ".xml,.txt,.dec,.ydk,.ydke,.cod,.o8d,.json,.csv,text/xml,application/xml,text/plain";

function isImageName(name) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 && IMAGE_EXTS.has(name.slice(dot).toLowerCase());
}

function scmPath(rel) {
  const base = S.info?.scm?.path;
  if (!base) return rel;
  return `${base.replace(/[\\/]+$/, "")}/${rel.replace(/^\/+/, "")}`;
}

function downloadUrl(fullOrRelPath) {
  return `/api/file?path=${encodeURIComponent(fullOrRelPath)}&download=1`;
}

function previewUrl(fullOrRelPath) {
  return `/api/file?path=${encodeURIComponent(fullOrRelPath)}`;
}

function triggerDownload(fullOrRelPath, name) {
  const a = document.createElement("a");
  a.href = downloadUrl(fullOrRelPath);
  a.download = name || "";
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
}

async function listFolder(rel) {
  const target = scmPath(rel);
  const resp = await fetch(`/api/file?path=${encodeURIComponent(target)}`);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) return { files: [], total: 0, error: data.error || "Could not read folder" };
  const raw = Array.isArray(data.items) ? data.items : (Array.isArray(data.files) ? data.files : []);
  const files = raw.filter(f => f && !f.dir && String(f.name || "").toLowerCase() !== "readme.md");
  return { files, total: files.length, error: null };
}

async function deleteSingleFile(fullOrRelPath) {
  const resp = await fetch("/api/fs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op: "delete_file", path: fullOrRelPath }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) {
    throw new Error((data.errors && data.errors[0]) || data.error || "Could not delete file.");
  }
  return data;
}

async function uploadDecklistFiles(files, onProgress) {
  let uploaded = 0;
  const failed = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    onProgress({ completed: i, total: files.length });
    try {
      const q = new URLSearchParams({ name: file.name });
      const resp = await fetch(`/api/decklists/upload?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) throw new Error((data.errors && data.errors[0]) || data.error || "Upload failed");
      uploaded += 1;
    } catch (err) {
      failed.push({ name: file.name, error: err.message || "Upload failed" });
    }
  }
  onProgress({ completed: files.length, total: files.length });
  return { imported: uploaded, failed };
}

PAGES.files = () => {
  const wrap = el("div", {});
  wrap.append(pageHead(
    "Card files",
    "Upload custom card art, manage front/back/double-sided folders, and download finished PDFs directly in your browser.",
  ));

  if (!S.info?.scm?.found) {
    wrap.append(el("div", { class: "banner err" },
      el("span", { class: "b-ico" }, ico("alert")),
      el("span", { class: "grow" }, "SCM repo is not connected. Connect silhouette-card-maker in Settings first.")));
    return wrap;
  }

  let activeKey = (S.filesFolder && FOLDERS.some(f => f.key === S.filesFolder)) ? S.filesFolder : "front";
  S.filesFolder = activeKey;
  let searchQuery = "";
  let busy = false;
  let folderItems = [];
  const selected = new Set();
  const counts = {};

  const card = el("section", { class: "card" });
  const tabsBar = el("div", { class: "fm-tabs", role: "tablist" });
  const uploadHost = el("div", { class: "fm-upload-host" });
  const progressHost = el("div", { class: "fm-progress", hidden: true });
  const toolbar = el("div", { class: "fm-toolbar" });
  const searchInput = el("input", {
    type: "search",
    class: "fm-search",
    placeholder: "Filter files by name…",
    oninput: () => { searchQuery = searchInput.value.trim().toLowerCase(); renderList(); },
  });
  const countMeta = el("span", { class: "small faint fm-count" }, "");
  const deleteSelBtn = el("button", { type: "button", class: "btn danger btn-sm", hidden: true, onclick: () => handleDeleteSelected() }, ico("trash"), "Delete selected");
  const refreshBtn = el("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => loadAll() }, ico("refresh"), "Refresh");
  const clearBtn = el("button", { type: "button", class: "btn danger btn-sm", hidden: true, onclick: () => handleClearFolder() }, ico("trash"), "Clear all images");
  toolbar.append(searchInput, countMeta, deleteSelBtn, refreshBtn, clearBtn);

  const listHost = el("div", { class: "fm-list-host" });
  const footer = el("div", { class: "runbar" },
    el("span", { class: "rb-note" }, "Uploads are saved straight into the server's game/ folders and ready immediately."),
    el("button", { type: "button", class: "btn btn-ghost", onclick: () => go("postprocess", { scope: "both" }) }, ico("sparkle"), "Image post-processing"),
    el("button", { type: "button", class: "btn primary", onclick: () => go("pdf") }, ico("arrow"), "Go to Create PDF"),
  );

  card.append(tabsBar, uploadHost, progressHost, toolbar, listHost, footer);
  wrap.append(card);

  const currentFolder = () => FOLDERS.find(f => f.key === activeKey) || FOLDERS[0];

  function renderTabs() {
    tabsBar.replaceChildren();
    for (const f of FOLDERS) {
      const cnt = counts[f.key];
      const badge = typeof cnt === "number" ? ` (${cnt})` : "";
      tabsBar.append(el("button", {
        type: "button",
        role: "tab",
        "aria-selected": f.key === activeKey ? "true" : "false",
        class: `fm-tab ${f.key === activeKey ? "active" : ""}`,
        onclick: () => {
          if (activeKey === f.key) return;
          activeKey = f.key;
          S.filesFolder = activeKey;
          selected.clear();
          searchQuery = "";
          searchInput.value = "";
          renderTabs();
          renderUploadZone();
          loadActiveFolder();
        },
      }, f.label, el("span", { class: "fm-tab-cnt" }, badge)));
    }
  }

  async function handleUploadFiles(files) {
    if (busy || !files.length) return;
    const f = currentFolder();
    if (f.key === "back" && files.length > 1) {
      toast("warn", "Choose exactly one image for the shared card back.");
      return;
    }
    if (f.key === "back" && folderItems.length > 0) {
      const ok = await confirmModal({
        title: "Replace the card back image?",
        text: "This replaces the current card back in game/back/.",
        okLabel: "Replace card back",
        icon: "image",
      });
      if (!ok) return;
    }
    busy = true;
    progressHost.hidden = false;
    const updateProgress = p => {
      progressHost.replaceChildren(
        el("p", { class: "small" }, `Uploading to ${f.rel}/: ${p.completed} of ${p.total}…`),
        el("progress", { class: "custom-art-progress", max: p.total, value: p.completed }),
      );
    };
    updateProgress({ completed: 0, total: files.length });
    try {
      let res;
      if (f.kind === "images") {
        res = await importCustomArtFiles(f.key, files, updateProgress);
      } else if (f.kind === "decklist") {
        res = await uploadDecklistFiles(files, updateProgress);
      }
      if (res) {
        const failCount = (res.failed || []).length;
        if (res.imported > 0) {
          toast(failCount ? "warn" : "ok", `Uploaded ${res.imported} file${res.imported === 1 ? "" : "s"} to ${f.rel}/${failCount ? ` (${failCount} failed)` : ""}.`);
        } else if (failCount) {
          toast("err", res.failed[0]?.error || "Upload failed.");
        }
      }
      await refreshInfo({ keepForms: true }).catch(() => {});
      await loadAll();
    } catch (err) {
      toast("err", err.message || "Upload failed.");
    } finally {
      busy = false;
      progressHost.hidden = true;
      progressHost.replaceChildren();
    }
  }

  function pickAndUpload() {
    if (busy) return;
    const f = currentFolder();
    if (f.kind === "images") {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = !f.single;
      input.accept = CUSTOM_ART_ACCEPT;
      input.hidden = true;
      input.onchange = () => {
        const picked = Array.from(input.files || []);
        input.remove();
        if (picked.length) handleUploadFiles(picked);
      };
      document.body.append(input);
      input.click();
      return;
    }
    if (f.kind === "decklist") {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = DECKLIST_ACCEPT;
      input.hidden = true;
      input.onchange = () => {
        const picked = Array.from(input.files || []);
        input.remove();
        if (picked.length) handleUploadFiles(picked);
      };
      document.body.append(input);
      input.click();
    }
  }

  function syncSelectionUi() {
    const n = selected.size;
    deleteSelBtn.hidden = n === 0;
    if (n > 0) {
      deleteSelBtn.replaceChildren(ico("trash"), `Delete selected (${n})`);
    }
  }

  function renderUploadZone() {
    uploadHost.replaceChildren();
    const f = currentFolder();
    clearBtn.hidden = f.kind !== "images";
    if (!f.uploadHint) return;
    const zone = el("div", { class: "fm-dropzone" },
      el("button", {
        type: "button",
        class: "custom-art-drop fm-drop-btn",
        onclick: () => pickAndUpload(),
      },
        ico(f.kind === "images" ? "image" : "upload"),
        el("strong", {}, f.single ? `Upload ${f.label.toLowerCase()}` : `Upload to ${f.rel}/`),
        el("span", { class: "small" }, f.uploadHint),
      ),
    );
    zone.addEventListener("dragover", e => {
      e.preventDefault();
      if (!busy) zone.classList.add("drag-over");
    });
    zone.addEventListener("dragleave", e => {
      if (!zone.contains(e.relatedTarget)) zone.classList.remove("drag-over");
    });
    zone.addEventListener("drop", e => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove("drag-over");
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length) handleUploadFiles(files);
    });
    uploadHost.append(zone);
  }

  async function handleClearFolder() {
    const f = currentFolder();
    if (!folderItems.length) {
      toast("ok", `${f.rel}/ is already empty.`);
      return;
    }
    const ok = await confirmModal({
      title: `Delete all images in ${f.rel}/?`,
      text: `This permanently deletes all ${folderItems.length} image file${folderItems.length === 1 ? "" : "s"} in ${f.rel}/.`,
      okLabel: "Delete all",
      danger: true,
      icon: "trash",
      iconCls: "warn",
    });
    if (!ok) return;
    try {
      const res = await deleteImages(f.rel);
      if (!res || res.ok === false) {
        throw new Error((res?.errors && res.errors[0]) || `Could not clear ${f.rel}/.`);
      }
      selected.clear();
      toast("ok", `Deleted ${res.deleted ?? folderItems.length} image${(res.deleted ?? folderItems.length) === 1 ? "" : "s"} from ${f.rel}/.`);
      await refreshInfo({ keepForms: true }).catch(() => {});
      await loadAll();
    } catch (err) {
      toast("err", err.message || `Could not clear ${f.rel}/.`);
    }
  }

  async function handleDeleteSelected() {
    const f = currentFolder();
    const names = Array.from(selected);
    if (!names.length) return;
    const ok = await confirmModal({
      title: `Delete ${names.length} selected file${names.length === 1 ? "" : "s"}?`,
      text: `Permanently remove ${names.length} file${names.length === 1 ? "" : "s"} from ${f.rel}/.`,
      okLabel: `Delete ${names.length}`,
      danger: true,
      icon: "trash",
      iconCls: "warn",
    });
    if (!ok) return;
    let deleted = 0;
    const failed = [];
    for (const name of names) {
      try {
        await deleteSingleFile(`${f.rel}/${name}`);
        deleted += 1;
        selected.delete(name);
      } catch (err) {
        failed.push(`${name}: ${err.message || "failed"}`);
      }
    }
    if (deleted) {
      toast(failed.length ? "warn" : "ok", `Deleted ${deleted} file${deleted === 1 ? "" : "s"}${failed.length ? ` (${failed.length} failed)` : ""}.`);
    } else if (failed.length) {
      toast("err", failed[0]);
    }
    await refreshInfo({ keepForms: true }).catch(() => {});
    await loadAll();
  }

  async function handleDeleteOne(file) {
    const f = currentFolder();
    const relPath = `${f.rel}/${file.name}`;
    const ok = await confirmModal({
      title: `Delete ${file.name}?`,
      text: `Permanently remove ${relPath} from the server.`,
      okLabel: "Delete",
      danger: true,
      icon: "trash",
      iconCls: "warn",
    });
    if (!ok) return;
    try {
      await deleteSingleFile(relPath);
      selected.delete(file.name);
      toast("ok", `Deleted ${file.name}`);
      await refreshInfo({ keepForms: true }).catch(() => {});
      await loadAll();
    } catch (err) {
      toast("err", err.message || "Could not delete file.");
    }
  }

  function renderList() {
    listHost.replaceChildren();
    syncSelectionUi();
    const f = currentFolder();
    const filtered = searchQuery
      ? folderItems.filter(item => item.name.toLowerCase().includes(searchQuery))
      : folderItems;

    countMeta.textContent = searchQuery
      ? `${filtered.length} of ${folderItems.length} in ${f.rel}/`
      : `${folderItems.length} file${folderItems.length === 1 ? "" : "s"} in ${f.rel}/`;

    if (!filtered.length) {
      listHost.append(el("div", { class: "empty" },
        ico("folder"),
        searchQuery ? `No files matching “${searchQuery}”.` : `${f.rel}/ is empty.`));
      return;
    }

    if (f.kind === "images") {
      const grid = el("div", { class: "fm-grid" });
      for (const file of filtered) {
        const filePath = file.path || scmPath(`${f.rel}/${file.name}`);
        const isSel = selected.has(file.name);
        const cb = el("input", {
          type: "checkbox",
          class: "fm-check",
          checked: isSel,
          "aria-label": `Select ${file.name}`,
          onchange: () => {
            if (cb.checked) selected.add(file.name);
            else selected.delete(file.name);
            tile.classList.toggle("selected", cb.checked);
            syncSelectionUi();
          },
        });
        const thumb = isImageName(file.name)
          ? el("img", {
            class: "fm-thumb",
            src: previewUrl(filePath),
            alt: file.name,
            loading: "lazy",
          })
          : el("div", { class: "fm-thumb fm-thumb-ph" }, ico("card"));
        const tile = el("div", { class: `fm-card ${isSel ? "selected" : ""}` },
          el("div", { class: "fm-thumb-shell" },
            el("label", { class: "fm-check-wrap", title: "Select for batch delete" }, cb),
            el("a", {
              class: "fm-thumb-wrap",
              href: previewUrl(filePath),
              target: "_blank",
              rel: "noopener",
              title: `Open ${file.name} full size`,
            }, thumb),
          ),
          el("div", { class: "fm-meta" },
            el("div", { class: "fm-name", title: file.name }, file.name),
            el("div", { class: "small faint" }, fmtBytes(file.size || 0)),
          ),
          el("div", { class: "fm-actions" },
            el("button", {
              type: "button",
              class: "btn btn-ghost btn-sm",
              title: `Download ${file.name}`,
              onclick: () => triggerDownload(filePath, file.name),
            }, ico("download")),
            el("button", {
              type: "button",
              class: "btn btn-ghost btn-sm fm-del",
              title: `Delete ${file.name}`,
              onclick: () => handleDeleteOne(file),
            }, ico("trash"), "Delete"),
          ),
        );
        grid.append(tile);
      }
      listHost.append(grid);
      return;
    }

    const table = el("div", { class: "fm-rows" });
    for (const file of filtered) {
      const filePath = file.path || scmPath(`${f.rel}/${file.name}`);
      table.append(el("div", { class: "fm-row" },
        el("span", { class: "fm-row-ico" }, ico(f.key === "output" ? "pdf" : "file")),
        el("div", { class: "fm-row-main" },
          el("div", { class: "fm-row-name mono" }, file.name),
          el("div", { class: "small faint" }, fmtBytes(file.size || 0)),
        ),
        el("button", {
          type: "button",
          class: "btn primary btn-sm",
          onclick: () => triggerDownload(filePath, file.name),
        }, ico("download"), "Download"),
        el("button", {
          type: "button",
          class: "btn btn-ghost btn-sm fm-del",
          title: `Delete ${file.name}`,
          onclick: () => handleDeleteOne(file),
        }, ico("trash"), "Delete"),
      ));
    }
    listHost.append(table);
  }

  async function loadActiveFolder() {
    const f = currentFolder();
    listHost.replaceChildren(el("div", { class: "empty" }, `Loading ${f.rel}/…`));
    const res = await listFolder(f.rel);
    folderItems = res.files;
    counts[f.key] = res.total;
    renderTabs();
    renderList();
  }

  async function loadAll() {
    await Promise.all(FOLDERS.map(async f => {
      const res = await listFolder(f.rel);
      counts[f.key] = res.total;
      if (f.key === activeKey) folderItems = res.files;
    }));
    renderTabs();
    renderUploadZone();
    renderList();
  }

  wrap.__patch = () => {
    renderTabs();
    renderUploadZone();
    loadAll();
  };

  return wrap;
};
