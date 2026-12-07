/* The project being edited (circuit + optional hand-edited network), its history
 * (undo / redo), and the files: new, open, save, recent files and the file dialog.
 * Also the helpers shared by the tabs to export images and show PyNN code.
 *
 *   project = {format, version, name, description, circuit: {components, wires},
 *              network: null | {network document}}
 *
 * The local server reads and writes the files (spiking_circuits/files.py). */
"use strict";

let project = null;
let undoStack = [], redoStack = [];
const listeners = [];              // f(what): "circuit" | "network" | "all" after a change
const MAX_RECENT = 8;
let filePath = null, dirty = false;

const emptyProject = () => ({ format: "spiking-circuits", version: 1, name: "New circuit", description: "",
  circuit: { components: [], wires: [] }, network: null });
function sanitizeProject(p) {
  if (!p || typeof p !== "object") return null;
  if (!p.circuit && Array.isArray(p.components)) p = { name: p.name, circuit: { components: p.components, wires: p.wires || [] } };
  if (!p.circuit || !Array.isArray(p.circuit.components)) return null;
  const out = { ...emptyProject(), ...p };
  out.circuit = { components: p.circuit.components.map((c) => ({ ...c })), wires: (p.circuit.wires || []).map((w) => ({ ...w })) };
  out.network = p.network && Array.isArray(p.network.neurons) ? p.network : null;
  return out;
}

// ---- history: one stack for the whole project (Design and Network tabs)
const snapshot = () => JSON.stringify(project);
function pushUndo() {
  undoStack.push(snapshot()); if (undoStack.length > 120) undoStack.shift();
  redoStack = []; syncUndoButtons();
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot()); project = JSON.parse(undoStack.pop());
  changed("all", false);
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot()); project = JSON.parse(redoStack.pop());
  changed("all", false);
}
function syncUndoButtons() {
  $$("[data-undo]").forEach((b) => (b.disabled = !undoStack.length));
  $$("[data-redo]").forEach((b) => (b.disabled = !redoStack.length));
}
// After every change: store the project, mark it unsaved and tell the tabs.
function changed(what = "circuit", markUnsaved = true) {
  store("sc_project", project);
  if (markUnsaved) markDirty(true); else renderFileName();
  syncUndoButtons();
  listeners.forEach((f) => f(what));
}

// ---- file name and dirty mark, at the top of every tab
const baseName = (p) => (p ? p.split(/[\\/]/).pop() : "");
const dirName = (p) => p.replace(/[\\/][^\\/]*$/, "");
function markDirty(on) { dirty = on; store("sc_dirty", on); renderFileName(); }
function renderFileName() {
  const el = $("#designName");
  if (el && project) {
    const file = filePath ? baseName(filePath) + (dirty ? " • unsaved changes" : "") : "not saved to a file";
    el.innerHTML = `<b>${esc(project.name || "Untitled circuit")}</b><span>${esc(file)}</span>`;
    el.title = filePath || "The project you are working on";
  }
  const f = $("#fileName");
  if (f) { f.textContent = filePath ? baseName(filePath) + (dirty ? " •" : "") : ""; f.title = filePath || ""; }
  const s = $("#btnSave");
  if (s) s.title = filePath ? `Save to ${baseName(filePath)} (Ctrl+S)` : "Save (Ctrl+S)";
}
function setFile(path) {
  filePath = path || null; store("sc_file", filePath);
  if (filePath) store("sc_dir", dirName(filePath));
  markDirty(false);
}
function restoreFile() { filePath = load("sc_file"); dirty = !!load("sc_dirty"); renderFileName(); }

// ---- recent files and examples. Web version (GitHub Pages, no server): Open uses the
// browser's file picker, Save downloads the file, the recent files are copies kept in the
// browser and the examples are the projects bundled with the site.
const WEB = !!window.FSM_WEB;
function recentList() { const l = load("sc_recent"); return Array.isArray(l) ? l : []; }
function addRecent(path) {
  const entry = { path, time: Date.now(), ...(WEB ? { project: JSON.parse(JSON.stringify(project)) } : {}) };
  store("sc_recent", [entry, ...recentList().filter((r) => r.path !== path)].slice(0, MAX_RECENT));
}
function loadProjectDoc(p, name, remember) {
  p = sanitizeProject(p);
  if (!p) return toast(`${name} is not a valid project`);
  pushUndo(); project = p; changed("all", false); showTab("design"); fitDesign();
  setFile(remember ? name : null); if (remember) addRecent(name);
  toast(`${baseName(name)} loaded`);
}
async function webOpen() {
  const f = await webPickFile(); if (!f) return;
  let p = null; try { p = JSON.parse(f.text); } catch (e) { /* checked by loadProjectDoc */ }
  loadProjectDoc(p, f.name, true);
}
function openDialog() { return WEB ? webOpen() : fileDialog("open"); }
async function toggleRecentMenu() {
  const menu = $("#recentMenu");
  if (!menu.hidden) { menu.hidden = true; return; }
  const list = recentList();
  const when = (t) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  let exHtml = "";
  if (WEB) {
    const examples = await webExamples;
    exHtml = examples.map((e) => `<button class="menu-item" data-example="${esc(e.file)}"><b>${esc(e.name)}</b><span>designs/${esc(e.file)}</span></button>`).join("");
  } else {
    const ex = await api("/api/fs/list", {});
    const examples = ex.ok ? ex.entries.filter((e) => !e.dir) : [];
    exHtml = examples.map((e) =>
      `<button class="menu-item" data-recent-path="${esc(ex.dir + ex.sep + e.name)}"><b>${esc(e.name.replace(/\.json$/i, "").replace(/_/g, " "))}</b><span>designs/${esc(e.name)}</span></button>`).join("");
  }
  menu.innerHTML = (exHtml ? `<div class="menu-head">Examples</div>` + exHtml : "")
    + `<div class="menu-head">Recent files</div>` + (list.length
      ? list.map((r) => `<button class="menu-item" data-recent-path="${esc(r.path)}" title="${esc(r.path)}"><b>${esc(baseName(r.path))}</b><span>${WEB ? "copy kept in this browser" : esc(dirName(r.path))} · ${when(r.time)}</span></button>`).join("")
        + `<button class="menu-item clear" data-recent-clear>Clear the list</button>`
      : `<div class="menu-empty">No recent files yet</div>`);
  menu.hidden = false;
}

// ---- file dialog: open a project, save it as, or save an image
// opt: {ext, title, name, dirKey (remembered folder), write(path, overwrite) -> server reply}
const fdlg = { mode: "open", dir: null, data: null, selected: null, confirm: null, opt: {} };
async function fileDialog(mode, opt = {}) {
  $("#recentMenu").hidden = true;
  opt = { ext: ".json", dirKey: "sc_dir", write: writeProject,
    title: mode === "open" ? "Open a project" : "Save the project as",
    name: filePath ? baseName(filePath) : slug(project.name) + ".json", ...opt };
  Object.assign(fdlg, { mode, selected: null, confirm: null, opt });
  $("#fileDlgTitle").textContent = opt.title;
  $("#fileDlgNameRow").hidden = mode === "open";
  $("#fileDlgName").value = opt.name;
  $("#fileDlgMsg").hidden = true;
  $("#fileModal").hidden = false;
  await fileDlgGo(load(opt.dirKey) || load("sc_dir") || null);
  (mode === "open" ? $("#fileDlgList") : $("#fileDlgName")).focus();
  if (mode === "save") { const n = $("#fileDlgName"); n.setSelectionRange(0, Math.max(0, n.value.length - opt.ext.length)); }
}
function closeFileDialog() { $("#fileModal").hidden = true; }
async function fileDlgGo(dir) {
  if (!fdlg.data) $("#fileDlgList").innerHTML = `<li class="file-empty">Loading…</li>`;
  const r = await api("/api/fs/list", { dir, ext: fdlg.opt.ext });
  fdlg.data = r; fdlg.dir = r.dir; fdlg.selected = null; fdlg.confirm = null;
  const sep = r.sep || "/", posix = r.dir.startsWith("/");
  let acc = "";
  const crumbs = r.dir.split(/[\\/]/).filter(Boolean).map((p, k) => {
    acc = k === 0 ? (posix ? sep + p : p + sep) : acc.replace(/[\\/]$/, "") + sep + p;
    return `<button class="crumb" data-dir="${esc(acc)}">${esc(p)}</button>`;
  });
  $("#fileDlgPath").innerHTML = `<button class="btn small icon" id="fileDlgUp" title="Parent folder" ${r.parent ? "" : "disabled"}>↑</button>` + crumbs.join(`<span class="crumb-sep">›</span>`);
  $("#fileDlgPlaces").innerHTML = (r.places || []).map((p) => `<button class="place${p.path === r.dir ? " active" : ""}" data-dir="${esc(p.path)}">${esc(p.name)}</button>`).join("");
  const when = (t) => new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  $("#fileDlgList").innerHTML = !r.ok ? `<li class="file-empty">${esc((r.errors || []).join(" "))}</li>`
    : r.entries.length ? r.entries.map((e, k) => `<li class="file-row${e.dir ? " dir" : ""}" data-k="${k}" tabindex="-1">
        <span class="file-ico">${e.dir ? "📁" : "📄"}</span><span class="file-n">${esc(e.name)}</span><span class="file-t">${e.dir ? "" : when(e.mtime)}</span></li>`).join("")
    : `<li class="file-empty">No folders or ${esc(fdlg.opt.ext)} files here</li>`;
  $("#fileDlgMsg").hidden = true;
  fileDlgSync();
}
function fileDlgSync() {
  $$("#fileDlgList .file-row").forEach((el) => el.classList.toggle("sel", +el.dataset.k === fdlg.selected));
  const e = fdlg.selected !== null ? fdlg.data.entries[fdlg.selected] : null;
  $("#fileDlgOk").disabled = fdlg.mode === "open" ? !e : !$("#fileDlgName").value.trim();
  if (fdlg.mode === "open" && e && e.dir) $("#fileDlgOk").textContent = "Open folder";
  else $("#fileDlgOk").textContent = fdlg.confirm ? "Replace" : fdlg.mode === "open" ? "Open" : "Save";
}
const joinPath = (dir, name) => dir.replace(/[\\/]$/, "") + (fdlg.data.sep || "/") + name;
function fileDlgMsg(text) { const m = $("#fileDlgMsg"); m.textContent = text; m.hidden = false; }
async function fileDlgOk() {
  const e = fdlg.selected !== null ? fdlg.data.entries[fdlg.selected] : null;
  if (e && e.dir && (fdlg.mode === "open" || document.activeElement !== $("#fileDlgName"))) return fileDlgGo(joinPath(fdlg.dir, e.name));
  if (fdlg.mode === "open") { if (e) { closeFileDialog(); openPath(joinPath(fdlg.dir, e.name)); } return; }
  let name = $("#fileDlgName").value.trim();
  if (!name) return;
  if (/[\\/]/.test(name)) return fileDlgMsg("Write only the file name; choose the folder above.");
  if (!name.toLowerCase().endsWith(fdlg.opt.ext)) name += fdlg.opt.ext;
  const path = joinPath(fdlg.dir, name);
  const r = await fdlg.opt.write(path, fdlg.confirm === path);
  if (r.exists) { fdlg.confirm = path; fileDlgMsg(`${name} already exists. Press Replace to overwrite it.`); fileDlgSync(); return; }
  if (r.ok) { store(fdlg.opt.dirKey, fdlg.dir); closeFileDialog(); }
}
function initFiles() {
  $("#fileDlgCancel").addEventListener("click", closeFileDialog);
  $("#fileModal").addEventListener("click", (e) => { if (e.target.id === "fileModal") closeFileDialog(); });
  $("#fileDlgOk").addEventListener("click", fileDlgOk);
  $("#fileDlgPath").addEventListener("click", (e) => {
    if (e.target.id === "fileDlgUp" && fdlg.data.parent) return fileDlgGo(fdlg.data.parent);
    const b = e.target.closest("[data-dir]"); if (b) fileDlgGo(b.dataset.dir);
  });
  $("#fileDlgPlaces").addEventListener("click", (e) => { const b = e.target.closest("[data-dir]"); if (b) fileDlgGo(b.dataset.dir); });
  const list = $("#fileDlgList");
  list.addEventListener("click", (e) => {
    const row = e.target.closest(".file-row"); if (!row) return;
    fdlg.selected = +row.dataset.k; fdlg.confirm = null; $("#fileDlgMsg").hidden = true;
    const en = fdlg.data.entries[fdlg.selected];
    if (fdlg.mode === "save" && !en.dir) $("#fileDlgName").value = en.name;
    fileDlgSync();
  });
  list.addEventListener("dblclick", (e) => {
    const row = e.target.closest(".file-row"); if (!row) return;
    const en = fdlg.data.entries[+row.dataset.k];
    if (en.dir) fileDlgGo(joinPath(fdlg.dir, en.name)); else fileDlgOk();
  });
  $("#fileDlgName").addEventListener("input", () => { fdlg.confirm = null; $("#fileDlgMsg").hidden = true; fdlg.selected = null; fileDlgSync(); });
  $("#fileModal").addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") closeFileDialog();
    else if (e.key === "Enter") { e.preventDefault(); fileDlgOk(); }
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && fdlg.data.entries.length && document.activeElement !== $("#fileDlgName")) {
      e.preventDefault();
      const n = fdlg.data.entries.length, cur = fdlg.selected ?? -1;
      fdlg.selected = Math.max(0, Math.min(n - 1, cur + (e.key === "ArrowDown" ? 1 : -1)));
      fileDlgSync(); $(`#fileDlgList .file-row[data-k="${fdlg.selected}"]`).scrollIntoView({ block: "nearest" });
    } else if (e.key === "Backspace" && document.activeElement !== $("#fileDlgName") && fdlg.data.parent) { e.preventDefault(); fileDlgGo(fdlg.data.parent); }
  });
  $("#btnNew").addEventListener("click", newProject);
  $("#btnOpen").addEventListener("click", openDialog);
  $("#btnSave").addEventListener("click", () => saveProject(false));
  $("#btnSaveAs").addEventListener("click", () => saveProject(true));
  $("#btnRecent").addEventListener("click", toggleRecentMenu);
  $("#recentMenu").addEventListener("click", (e) => {
    const b = e.target.closest("[data-recent-path], [data-recent-clear], [data-example]"); if (!b) return;
    $("#recentMenu").hidden = true;
    if (b.dataset.recentClear !== undefined) { store("sc_recent", []); return toast("Recent files cleared"); }
    if (b.dataset.example) {
      fetch("designs/" + b.dataset.example.split("/").map(encodeURIComponent).join("/")).then((r) => r.json())
        .then((p) => loadProjectDoc(p, b.dataset.example, false), () => toast(`Could not open ${b.dataset.example}`));
      return;
    }
    if (WEB) { const r = recentList().find((x) => x.path === b.dataset.recentPath); if (r) loadProjectDoc(r.project, r.path, true); return; }
    openPath(b.dataset.recentPath, !/[\\/]designs[\\/][^\\/]+$/.test(b.dataset.recentPath));
  });
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".split")) $$(".menu").forEach((m) => (m.hidden = true)); });
  $$("[data-undo]").forEach((b) => b.addEventListener("click", undo));
  $$("[data-redo]").forEach((b) => b.addEventListener("click", redo));
  // code viewer
  $("#codeClose").addEventListener("click", () => ($("#codeModal").hidden = true));
  $("#codeModal").addEventListener("click", (e) => { if (e.target.id === "codeModal") $("#codeModal").hidden = true; });
  $("#codeCopy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(codeCache.text); toast("Copied to the clipboard"); } catch (e) { toast("Could not copy"); }
  });
  $("#codeDownload").addEventListener("click", () => codeCache && download(codeCache.filename, codeCache.text, "text/x-python"));
  // global shortcuts for files and history
  document.addEventListener("keydown", (e) => {
    if (!$("#fileModal").hidden || !$("#codeModal").hidden || !$("#optModal").hidden) return;
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); saveProject(e.shiftKey); }
    else if (mod && e.key.toLowerCase() === "o") { e.preventDefault(); openDialog(); }
    else if (!typing && mod && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (!typing && mod && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) { e.preventDefault(); redo(); }
  });
}

function newProject() {
  pushUndo();
  project = emptyProject();
  changed("all"); setFile(null); showTab("design");
  toast("New project (Ctrl+Z to undo)");
}
async function openPath(path, remember = true) {
  const r = await api("/api/fs/read", { path });
  if (!r.ok) {
    if (r.missing) store("sc_recent", recentList().filter((x) => x.path !== path));
    return toast((r.errors || ["Could not open the file"]).join(" "), 4500);
  }
  let p = null; try { p = sanitizeProject(JSON.parse(r.text)); } catch (e) { /* checked below */ }
  if (!p) return toast(`${r.name} is not a valid project`);
  pushUndo(); project = p; changed("all", false); showTab("design"); fitDesign();
  setFile(remember ? r.path : null); if (remember) addRecent(r.path);
  toast(`${r.name} loaded`);
}
async function writeProject(path, overwrite) {
  const r = await api("/api/fs/write", { path, overwrite, text: JSON.stringify(project, null, 2) });
  if (r.ok) { setFile(r.path); addRecent(r.path); toast(`Saved to ${r.name}`); }
  else if (!r.exists) toast("Could not save: " + (r.errors || ["unknown error"]).join(" "), 5000);
  return r;
}
function saveProject(saveAs = false) {
  if (WEB) {                                        // the browser downloads the file
    const name = filePath && !saveAs ? baseName(filePath) : slug(project.name) + ".json";
    download(name, JSON.stringify(project, null, 2));
    setFile(name); addRecent(name); toast(`Downloaded ${name}`);
    return;
  }
  if (saveAs || !filePath) return fileDialog("save");
  writeProject(filePath, true);
}

// ---- images and code, shared by the tabs
const SVG_PROPS = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-dasharray", "stroke-linejoin", "stroke-linecap",
  "font-family", "font-size", "font-weight", "font-style", "text-anchor", "dominant-baseline", "opacity"];
function pngBase64(text, W, H, scale = 2) {
  return new Promise((ok, ko) => {
    const img = new Image(), url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
    img.onload = () => {
      const cv = document.createElement("canvas");
      cv.width = W * scale; cv.height = H * scale;
      const ctx = cv.getContext("2d"); ctx.scale(scale, scale); ctx.drawImage(img, 0, 0, W, H);
      URL.revokeObjectURL(url); ok(cv.toDataURL("image/png").split(",")[1]);
    };
    img.onerror = () => { URL.revokeObjectURL(url); ko(new Error("Could not render the PNG image")); };
    img.src = url;
  });
}
// Copy of a live SVG element with its computed styles inlined, cropped to box {x0, y0, x1, y1}.
function svgExport(live, layerSel, box) {
  const clone = live.cloneNode(true);
  const L = $$(layerSel + " *", live), C = $$(layerSel + " *", clone);
  L.forEach((el, i) => {
    const cs = getComputedStyle(el);
    C[i].setAttribute("style", SVG_PROPS.map((k) => `${k}:${cs.getPropertyValue(k)}`).join(";"));
    ["class"].forEach((a) => C[i].removeAttribute(a));
  });
  clone.querySelectorAll("title, .hit, .port-hit").forEach((x) => x.remove());
  const layer = clone.querySelector(layerSel);
  layer.removeAttribute("transform");
  const W = Math.round(box.x1 - box.x0), H = Math.round(box.y1 - box.y0);
  ["class", "tabindex", "aria-label", "style"].forEach((a) => clone.removeAttribute(a));
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("viewBox", `${box.x0} ${box.y0} ${W} ${H}`);
  clone.setAttribute("width", W); clone.setAttribute("height", H);
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  Object.entries({ x: box.x0, y: box.y0, width: W, height: H, fill: "#ffffff" }).forEach(([k, v]) => bg.setAttribute(k, v));
  clone.insertBefore(bg, clone.firstChild.nextSibling || clone.firstChild);
  return { text: '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone), W, H };
}
async function writeImage(kind, text, W, H, suffix, what) {
  let body;
  try { body = kind === "svg" ? { text } : { base64: await pngBase64(text, W, H) }; }
  catch (e) { return toast(e.message); }
  const ext = "." + kind;
  const base = (filePath ? baseName(filePath).replace(/\.json$/i, "") : slug(project.name)) + suffix;
  if (WEB) {                                        // the browser downloads the image
    if (kind === "svg") download(base + ext, text, "image/svg+xml");
    else {
      const bin = atob(body.base64), buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([buf], { type: "image/png" }));
      a.download = base + ext; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    return toast(`Downloaded ${base + ext}`);
  }
  fileDialog("save", {
    ext, name: base + ext, dirKey: "sc_img_dir", title: `Save ${what} as ${kind.toUpperCase()}`,
    write: async (path, overwrite) => {
      const r = await api("/api/fs/write", { path, overwrite, ...body });
      if (r.ok) toast(`Image saved as ${r.name}`);
      else if (!r.exists) toast("Could not save the image: " + (r.errors || ["unknown error"]).join(" "), 5000);
      return r;
    },
  });
}
function highlightPython(src) {
  const re = /("""[\s\S]*?"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|#[^\n]*|\b(?:import|as|def|return|for|in|if|else|elif|from|with|not|and|or|None|True|False|lambda|try|except|pass|while)\b|\b(?:print|sorted|int|float|round|dict|list|range|len|set|min|max|open)\b(?=\()|\b\d+(?:\.\d+)?\b)/g;
  let out = "", last = 0, m;
  while ((m = re.exec(src))) {
    out += esc(src.slice(last, m.index));
    const t = m[0];
    const cls = t.startsWith("#") ? "c" : /^['"]/.test(t) ? "s" : /^\d/.test(t) ? "n" : /^(print|sorted|int|float|round|dict|list|range|len|set|min|max|open)$/.test(t) ? "b" : "k";
    out += `<span class="py-${cls}">${esc(t)}</span>`;
    last = m.index + t.length;
  }
  return out + esc(src.slice(last));
}
let codeCache = null;
async function showCode(simulation) {
  const r = await api("/api/code", { project: currentProjectForSim(), params: collectParams(), simulation });
  if (!r.ok) return toast((r.errors || ["Error"]).join(" · "), 5000);
  codeCache = r;
  $("#codeTitle").textContent = simulation ? "PyNN script of the simulation" : "PyNN code of the network";
  $("#codeNote").innerHTML = esc(r.note) + ` Run it on the computer connected to the SpiNNaker board: <code>python ${esc(r.filename)}</code>.`;
  $("#codeName").textContent = r.filename;
  $("#codeView").innerHTML = highlightPython(r.text);
  $("#codeModal").hidden = false;
}
