/* Spiking circuits builder (vanilla JS, no external dependencies): tab switching, the
 * reactions to every change of the project, and start-up. Load order: util, viewport,
 * project, shapes, design, network, simulate, energy, app. */
"use strict";

let info = null;                // /api/info: simulators, default project, timing
let activeTab = "design";

// ------------------------------------------------------------------ tabs
function showTab(name) {
  activeTab = name;
  $$(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$(".tabpane").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
  if (name === "design" && designFitPending) { designFitPending = false; requestAnimationFrame(fitDesign); }
  if (name === "network") loadNetwork();
  if (name === "simulate") prepareSimulate();
  if (name === "energy") loadEnergy();
}
async function prepareSimulate() {
  if (!project.network) { try { await refreshGenerated(); } catch (e) { /* inputs of the circuit */ } }
  renderManualFields(); updateGapMs();
  if (lastResult) drawRaster();
}

// ------------------------------------------------------------------ reactions to changes
// what: "circuit" (logic), "layout" (positions), "meta" (name), "network", "network-meta",
// "network-layout" or "all" (another project, undo, redo)
function onChange(what) {
  const circuit = what === "circuit" || what === "all";
  if (circuit || what === "layout") renderDesign();
  if (circuit) scheduleCheck();
  if (what === "all") {
    sel = { comps: new Set([...sel.comps].filter((id) => compById(id))), wire: sel.wire && wireById(sel.wire) ? sel.wire : null };
    renderInspector();
    nsel.n.clear(); nsel.e.clear();
  }
  if (circuit || what.startsWith("network")) {
    if (activeTab === "network") {
      if (what === "network-meta") return;                // the inspector redraws itself
      if (what === "network-layout") { renderNetwork(); return; }
      (project.network ? Promise.resolve() : refreshGenerated()).then(() => { renderNetwork(); runNetCheck(); });
    }
    if (activeTab === "simulate") prepareSimulate();
  }
}

// ------------------------------------------------------------------ init
async function init() {
  info = await api("/api/info");
  project = sanitizeProject(load("sc_project")) || sanitizeProject(info.default_project) || emptyProject();
  initFiles();
  initDesign();
  initNetwork();
  restoreFile();
  listeners.push(onChange);
  renderDesign(); renderInspector(); runCheck(); syncUndoButtons();
  requestAnimationFrame(fitDesign);
  renderBackends(); restoreSimFields(); renderManualFields();

  $$(".tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  [["#helpCard", "sc_help_open"], ["#netHelpCard", "sc_net_help_open"]].forEach(([id, key]) => {
    const el = $(id);
    if (load(key) === false) el.open = false;
    el.addEventListener("toggle", () => store(key, el.open));
  });

  initOptimise();
  initInputCards();
  $("#btnSimulate").addEventListener("click", simulate);
  $("#btnScript").addEventListener("click", () => showCode(true));
  $("#showAll").addEventListener("change", drawRaster);
  $("#showExpected").addEventListener("change", drawRaster);
  $("#zoom").addEventListener("input", drawRaster);
  $("#btnSimSave").addEventListener("click", () => ($("#simSaveMenu").hidden = !$("#simSaveMenu").hidden));
  $("#simSaveMenu").addEventListener("click", (e) => { const b = e.target.closest("[data-img]"); if (b) saveSimImage(b.dataset.img); });
  const sc = [$("#rasterScroll"), $("#rasterExpScroll")];
  sc.forEach((a, i) => a.addEventListener("scroll", () => { const b = sc[1 - i]; if (b.scrollLeft !== a.scrollLeft) b.scrollLeft = a.scrollLeft; }));
  ["pointerdown", "keydown"].forEach((ev) => $("#dt").addEventListener(ev, () => (dtBefore = parseFloat($("#dt").value))));
  $("#dt").addEventListener("input", (e) => { dtArrow(e); checkTyped(); updateGapMs(); updateTsfNote(); });
  $("#tsf").addEventListener("input", updateTsfNote);
  updateGapMs(); updateTsfNote();
  window.addEventListener("resize", () => { if (lastResult && activeTab === "simulate") drawRaster(); });
}
init();
