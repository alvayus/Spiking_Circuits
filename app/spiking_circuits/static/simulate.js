/* Simulate tab: simulation settings, results (comparison with the circuit, raster,
 * per-event table) and the stand-alone script. */
"use strict";

let lastResult = null;
let sim = { backend: "ideal", mode: "random" };

// the network that Simulate runs: the project's own network, or the one generated from the circuit
const currentProjectForSim = () => project;
// logic of the project (without positions): tells whether a result still applies
function simKey() {
  const c = project.circuit, n = project.network;
  return JSON.stringify([c.components.map((x) => [x.id, x.type, x.label, x.n, x.init]), c.wires.map((w) => [w.from, w.to]),
    n ? [n.sources.map((s) => [s.id, s.kind, s.input]), n.neurons.map((x) => [x.id, x.kind]), n.synapses.map((e) => [e.pre, e.post, e.type, e.delay]), n.probes] : null]);
}
// names of the input signals: spike sources of the network, or inputs of the circuit
function simInputs() {
  const d = project.network || genDoc;
  if (d) {
    const out = [];
    d.sources.forEach((s) => { if (s.kind !== "init") { const n = s.input || s.label || s.id; if (!out.includes(n)) out.push(n); } });
    return out;
  }
  return project.circuit.components.filter((c) => c.type === "INPUT").map((c) => c.label || c.id);
}
// minimum spacing of the input events that the network guarantees
function netGap() {
  const d = project.network || genDoc;
  if (d && d.meta && d.meta.min_gap) return d.meta.min_gap;
  return (typeof lastCheck !== "undefined" && lastCheck && lastCheck.network && lastCheck.network.min_gap) || 1;
}

// ------------------------------------------------------------------ simulation settings
function renderBackends() {
  const saved = load("sc_backend");
  const ok = (id) => info.backends.find((b) => b.id === id && b.available);
  sim.backend = saved && ok(saved) ? saved : "ideal";
  $("#backendList").innerHTML = info.backends.map((b) => `<label class="${b.available ? "" : "disabled"}">
    <input type="radio" name="backend" value="${b.id}" ${b.available ? "" : "disabled"} ${b.id === sim.backend ? "checked" : ""}>
    <span>${esc(b.label)}${b.desc ? `<small>${esc(b.desc)}</small>` : ""}${b.available ? "" : `<small class="why">${esc(b.reason)}</small>`}</span></label>`).join("");
  $$("input[name=backend]").forEach((r) => r.addEventListener("change", () => { sim.backend = r.value; store("sc_backend", r.value); updateTsfNote(); }));
}
// ------------------------------------------------------------------ spikes of each input
// one setting per input (by name), kept in the browser
const INPUT_DEFAULT = { mode: "random", n: 30, min_isi: 5, max_isi: 15, period: 10, start_ms: "", extra: "", manual: "" };
const INPUT_MODES = [["random", "Random intervals"], ["regular", "Regular train"], ["manual", "Typed times"], ["silent", "No spikes"]];
let inputSpecs = load("sc_inputs") || {};
const specOf = (name) => ({ ...INPUT_DEFAULT, ...(inputSpecs[name] || {}) });
function setSpec(name, patch) { inputSpecs[name] = { ...specOf(name), ...patch }; store("sc_inputs", inputSpecs); }

function inputCard(name) {
  const s = specOf(name), dt = curDt();
  const num = (k, label, unit, min = 1) => `<label class="field">${label}${unit ? ` <span class="unit">${unit}</span>` : ""}<input type="number" min="${min}" step="1" data-k="${k}" value="${esc(s[k])}"></label>`;
  const first = `<label class="field">First spike <span class="unit">ms</span><input type="number" min="0" step="any" data-k="start_ms" value="${esc(s.start_ms)}" placeholder="${msText(info.timing.first_event * dt)}"></label>`;
  let body = "";
  if (s.mode === "random") body = `<div class="row3">${num("n", "Spikes", "", 0)}${num("min_isi", "Min. interval", "steps")}${num("max_isi", "Max. interval", "steps")}</div>${first}
    <p class="note">Intervals chosen at random from ${msText(Math.max(1, +s.min_isi) * dt)} to ${msText(Math.max(+s.min_isi, +s.max_isi) * dt)} ms, rounded up to the time grid.</p>`;
  else if (s.mode === "regular") body = `<div class="row3">${num("n", "Spikes", "", 0)}${num("period", "Period", "steps")}${first}</div>
    <p class="note">One spike every ${msText(Math.max(1, +s.period) * dt)} ms, rounded up to the time grid.</p>`;
  else if (s.mode === "manual") body = `<label class="field">Spike times <span class="unit">ms</span><textarea rows="2" data-k="manual" data-typed placeholder="e.g. 10, 25, 40">${esc(s.manual)}</textarea></label>`;
  else body = `<p class="note">This input never spikes.</p>`;
  if (s.mode === "random" || s.mode === "regular")
    body += `<label class="field">Extra spikes <span class="unit">ms, optional</span><textarea rows="1" data-k="extra" data-typed placeholder="e.g. 52, 53">${esc(s.extra)}</textarea></label>`;
  return `<div class="input-card" data-input="${esc(name)}">
    <div class="ic-head"><b title="${esc(name)}">${esc(name)}</b>
      <select data-k="mode">${INPUT_MODES.map(([k, l]) => `<option value="${k}"${s.mode === k ? " selected" : ""}>${l}</option>`).join("")}</select>
      <button class="btn small" data-all title="Use these settings for every input (each one keeps its own random sequence and its typed spikes)">To all</button></div>
    ${body}</div>`;
}
function renderManualFields() {              // the per-input cards
  const names = simInputs();
  $("#inputList").innerHTML = names.length ? names.map(inputCard).join("") : `<p class="note">The network has no input spike sources.</p>`;
  checkTyped();
}
function initInputCards() {
  const list = $("#inputList");
  const edit = (e, redraw) => {
    const card = e.target.closest(".input-card"), k = e.target.dataset.k;
    if (!card || !k) return;
    setSpec(card.dataset.input, { [k]: e.target.value });
    if (redraw) card.outerHTML = inputCard(card.dataset.input);
    checkTyped();
  };
  list.addEventListener("input", (e) => { if (e.target.dataset.k !== "mode") edit(e, false); });
  // the notes (intervals in ms) follow a value when the field is left; a new mode shows its fields
  list.addEventListener("change", (e) => { if (e.target.tagName !== "TEXTAREA") edit(e, true); });
  list.addEventListener("click", (e) => {
    const b = e.target.closest("[data-all]"); if (!b) return;
    const src = specOf(b.closest(".input-card").dataset.input);
    simInputs().forEach((n) => setSpec(n, { ...src, manual: specOf(n).manual, extra: specOf(n).extra }));
    renderManualFields(); toast("Settings applied to every input");
  });
  $("#grid").addEventListener("input", () => { store("sc_grid_steps", $("#grid").value); updateGapMs(); });
}

// ------------------------------------------------------------------ timing hints (in ms)
const curDt = () => (parseFloat($("#dt").value) > 0 ? parseFloat($("#dt").value) : 1);
const msText = (x) => String(+x.toFixed(3));
const DT_LADDER = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10];
let dtBefore = null;
function dtArrow(e) {
  const el = $("#dt"), v = parseFloat(el.value);
  if (!e.inputType && dtBefore > 0 && v > 0 && v !== dtBefore) {
    const next = v > dtBefore ? DT_LADDER.find((x) => x > dtBefore + 1e-9)
                              : [...DT_LADDER].reverse().find((x) => x < dtBefore - 1e-9);
    el.value = next ?? dtBefore;
  }
  dtBefore = parseFloat(el.value);
}
const roundSteps = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; };
const minTsf = (dt) => Math.max(1, Math.ceil(1 / dt - 1e-9));
function updateTsfNote() {
  const spinn = sim.backend !== "ideal";
  $("#tsf").disabled = !spinn;
  $("#tsfField").classList.toggle("disabled", !spinn);
  if (!spinn) { $("#tsfNote").innerHTML = " Only for SpiNNaker."; return; }
  const need = minTsf(curDt()), v = parseInt($("#tsf").value, 10);
  $("#tsfNote").innerHTML = v >= 1 && v < need
    ? ` <b class="warn-text">With a ${msText(curDt())} ms step SpiNNaker needs a factor of at least ${need}.</b>`
    : ` With a ${msText(curDt())} ms step: ${v >= 1 ? v : need}.`;
}
const gridSteps = () => (parseInt($("#grid").value, 10) >= 1 ? parseInt($("#grid").value, 10) : null);
// note of the time grid, and the ms of every card
function updateGapMs() {
  const g = netGap(), grid = gridSteps() || g, dt = curDt();
  $("#gridNote").innerHTML = ` Now ${grid} step${grid === 1 ? "" : "s"} (${msText(grid * dt)} ms).`
    + (g > 1 ? ` This network guarantees correct behaviour for input events at least <b>${g}</b> steps apart (a flip-flop must store its new state before the next event reads it).${grid < g ? ` <b class="warn-text">The grid is below it.</b>` : ""}`
             : " This network accepts input events on consecutive steps.");
  $$("#inputList .input-card").forEach((c) => (c.outerHTML = inputCard(c.dataset.input)));
}
// typed spikes are checked as they are written
function checkTyped() {
  const box = $("#manualCheck");
  const dt = curDt(), gap = netGap(), ready = info.timing.ready_step;
  const byStep = new Map(), offGrid = [];
  $$("#inputList textarea[data-typed]").forEach((t) => {
    const name = t.closest(".input-card").dataset.input;
    (t.value.match(/-?\d+(?:\.\d+)?/g) || []).forEach((v) => {
      const ms = parseFloat(v), step = roundSteps(ms / dt);
      if (step < 1) return;
      if (Math.abs(ms / dt - step) > 1e-6) offGrid.push(`${msText(ms)} ms (${name}) → ${msText(step * dt)} ms`);
      if (!byStep.has(step)) byStep.set(step, []);
      byStep.get(step).push(`${msText(ms)} ms (${name})`);
    });
  });
  const steps = [...byStep.keys()].sort((a, b) => a - b);
  const what = (st) => byStep.get(st).join(" + ");
  const issues = [];
  if (offGrid.length) issues.push(`Not a multiple of the ${msText(dt)} ms time step, moved to the nearest step: ${offGrid.slice(0, 4).join(", ")}${offGrid.length > 4 ? ` and ${offGrid.length - 4} more` : ""}.`);
  for (const st of steps) if (st <= ready) issues.push(`${what(st)} comes before the flip-flops are initialised: use ${msText((ready + 1) * dt)} ms or later.`);
  for (let k = 1; gap > 1 && k < steps.length; k++) {
    const a = steps[k - 1], b = steps[k];
    if (b - a < gap) issues.push(`${what(b)} is only ${msText((b - a) * dt)} ms after ${what(a)}: correct behaviour is guaranteed from ${msText(gap * dt)} ms apart.`);
  }
  box.innerHTML = issues.slice(0, 6).map((m) => `<div class="msg warn">${esc(m)}</div>`).join("")
    + (issues.length > 6 ? `<div class="msg warn">…and ${issues.length - 6} more.</div>` : "");
}

function collectParams() {
  const inputs = {};
  simInputs().forEach((n) => (inputs[n] = specOf(n)));
  const p = {
    backend: sim.backend, dt: curDt(), inputs, grid: gridSteps(),
    time_scale_factor: sim.backend !== "ideal" && parseInt($("#tsf").value, 10) >= 1 ? parseInt($("#tsf").value, 10) : null,
    total_time: parseFloat($("#totalTime").value) > 0 ? parseFloat($("#totalTime").value) : null,
  };
  store("sc_sim", { dt: p.dt, tsf: parseInt($("#tsf").value, 10) || null, total_time: p.total_time });
  return p;
}
function restoreSimFields() {
  const g = load("sc_grid_steps"); if (g) $("#grid").value = g;
  const s = load("sc_sim"); if (!s) return;
  if (s.dt > 0) $("#dt").value = s.dt;
  if (s.tsf >= 1) $("#tsf").value = s.tsf;
  if (s.total_time > 0) $("#totalTime").value = s.total_time;
}

// ------------------------------------------------------------------ run simulation
async function simulate() {
  const p = collectParams();
  busy(true, sim.backend === "ideal" ? "Simulating…" : "Simulating with PyNN (" + sim.backend + "). This may take a while…");
  const cancel = $("#busyCancel");
  p.job = Math.random().toString(36).slice(2);
  Object.assign(cancel, { hidden: true, disabled: false, textContent: "Cancel" });
  const showCancel = setTimeout(() => (cancel.hidden = false), sim.backend === "ideal" ? 1500 : 0);
  cancel.onclick = async () => {
    Object.assign(cancel, { disabled: true, textContent: "Cancelling…" });
    $("#busyText").textContent = sim.backend === "ideal" ? "Cancelling…"
      : "Cancelling: SpiNNaker stops at its next safe point and closes cleanly. It cannot be interrupted while it loads the network on the board, so this may take a few seconds.";
    try { await api("/api/cancel", { job: p.job }); } catch (e) { /* the run reports it */ }
  };
  try {
    const r = await api("/api/simulate", { project: currentProjectForSim(), params: p });
    if (r.cancelled) { toast("Simulation cancelled"); return; }
    if (!r.ok) { toast((r.errors || ["Simulation error"]).join(" · "), 6000); if (r.invalid_circuit) showTab("design"); return; }
    r.key = simKey();
    lastResult = r; renderResults();
  } catch (e) { toast("Could not reach the server: " + e.message, 6000); }
  finally { clearTimeout(showCancel); busy(false); cancel.hidden = true; cancel.onclick = null; }
}
function spikeDiffs(r) {
  return r.rows.filter((row) => row.expected).map((row) => {
    const exp = new Set(row.expected), got = new Set(row.spikes);
    return { label: row.label, missing: row.expected.filter((t) => !got.has(t)), extra: row.spikes.filter((t) => !exp.has(t)) };
  }).filter((d) => d.missing.length || d.extra.length);
}
function stepRanges(steps) {
  const out = [];
  for (const t of steps) {
    const last = out[out.length - 1];
    if (last && t === last[1] + 1) last[1] = t; else out.push([t, t]);
  }
  return out;
}
function rangesText(steps, dt) {
  if (!steps.length) return "—";
  const rs = stepRanges(steps).map(([a, b]) => (a === b ? `${msText(a * dt)}` : `${msText(a * dt)}–${msText(b * dt)}`) + " ms");
  return esc(rs.slice(0, 4).join(", ") + (rs.length > 4 ? ` and ${rs.length - 4} more` : "")) + ` <span class="muted">(${steps.length})</span>`;
}
function renderDiffs(r, diffs) {
  if (!diffs.length) { $("#simDiffs").innerHTML = ""; return; }
  const nMiss = diffs.reduce((a, d) => a + d.missing.length, 0), nExtra = diffs.reduce((a, d) => a + d.extra.length, 0);
  const chip = (n, cls, what) => `<span class="diff-chip ${n ? cls : "none"}">${n} ${what} spike${n === 1 ? "" : "s"}</span>`;
  $("#simDiffs").innerHTML = `<div class="card"><h3>Differences with the circuit</h3>
    <p class="note">Each output is compared with the circuit shifted by its processing time: an output spikes as many steps after the input event as levels it has in the network, and a flip-flop is active from a fixed number of steps after the event that sets it.</p>
    <div class="diff-totals">${chip(nMiss, "miss", "missing")}${chip(nExtra, "extra", "extra")}</div>
    <div class="tbl-wrap"><table class="tbl diff-tbl"><thead><tr><th></th><th>Missing spikes</th><th>Extra spikes</th></tr></thead><tbody>
    ${diffs.map((d) => `<tr><td><b>${esc(d.label)}</b></td><td class="miss">${rangesText(d.missing, r.dt)}</td><td class="extra">${rangesText(d.extra, r.dt)}</td></tr>`).join("")}
    </tbody></table></div></div>`;
}

function renderResults() {
  const r = lastResult, m = r.metrics;
  $("#simEmpty").hidden = true; $("#simOut").hidden = false;
  const diffs = spikeDiffs(r);
  const compared = m.compared;
  const good = compared && !diffs.length && m.agreement === 1;
  renderDiffs(r, diffs);
  $$(".lg-diff").forEach((e) => (e.hidden = !diffs.length));
  const msgs = (r.warnings || []).map((w) => `<div class="msg warn">${esc(w)}</div>`)
    .concat((r.notes || []).map((n) => `<div class="msg info">${esc(n)}</div>`));
  if (!compared) msgs.unshift(`<div class="msg info">This network is not compared with the circuit (it was built by hand, or the circuit has changed since it was generated). The raster shows its spikes.</div>`);
  else if (!good) msgs.unshift(`<div class="msg err">The network does not behave like the circuit: the differences are listed below and highlighted in the plot (extra spikes in red, missing spikes in orange).</div>`);
  else msgs.unshift(`<div class="msg ok">The network behaves exactly like the circuit${r.backend === "ideal" ? "" : " on " + esc(r.backend)}: ${m.events} input event${m.events === 1 ? "" : "s"}, all outputs as expected.</div>`);
  $("#simMessages").innerHTML = msgs.join("");
  $("#showExpectedField").hidden = !compared;
  const typed = new Set(r.manual_steps || []);           // typed spikes (typed times or extra spikes)
  const vals = (o) => { const ks = Object.keys(o); return ks.length ? ks.map((k) => `<span class="${o[k] ? "v1" : "v0"}">${esc(k)}=${o[k] ? 1 : 0}</span>`).join(" ") : "—"; };
  if (compared) {
    const rows = r.per_event.map((e) => `<tr class="${e.ok ? "" : "bad"}"><td class="num">${msText(e.step * r.dt)}</td><td>${esc(e.inputs.join(", "))}${typed.has(e.step) ? ' <span class="tag">manual</span>' : ""}</td><td class="vals">${vals(e.expected)}</td><td class="vals">${vals(e.obtained)}</td><td>${e.ok ? "✓" : "✗"}</td></tr>`).join("");
    $("#eventTable").innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="num">Time (ms)</th><th>Inputs that spike</th><th>Expected outputs</th><th>Obtained outputs</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  } else {
    $("#eventTable").innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="num">Time (ms)</th><th>Inputs that spike</th></tr></thead><tbody>${r.events.map(([s, ins]) => `<tr><td class="num">${msText(s * r.dt)}</td><td>${esc(ins.join(", "))}</td></tr>`).join("")}</tbody></table></div>`;
  }
  $("#savedTo").textContent = [`Random seed ${r.seed}`, r.saved_to ? "results saved in " + r.saved_to : ""]
    .filter(Boolean).join(" · ").replace(/^r/, "R");
  drawRaster();
}

// Raster in the style of the papers' figures: inputs at the bottom, then OP, a separator,
// the flip-flops (all latch neurons on one row) and the outputs on top.
const RASTER_COLOR = {
  input: "#6c8ebf", init: "#666666", op: "#d79b00", state: "#82b366", latch: "#82b366", output: "#9673a6",
  relay: "#d79b00", delay_line: "#d6b656", not: "#b85450", nor: "#b85450", and: "#9673a6", or: "#6d5cae",
  set: "#5a9a4a", reset: "#c06a3a", neuron: "#56606e",
};
const RASTER_ORDER = ["input", "init", "relay", "op", "delay_line", "not", "nor", "and", "or", "neuron", "set", "reset", "latch", "state", "output"];
const isSourceKind = (k) => k === "input" || k === "init" || k === "relay" || k === "op";

function drawRaster() {
  const r = lastResult; if (!r) return;
  const showAll = $("#showAll").checked, showExp = $("#showExpected").checked && r.metrics.compared;
  const rows = showAll
    ? r.rows.filter((x) => x.kind === "input").concat(r.all_rows.map((x, i) => [x, i])
        .sort((a, b) => RASTER_ORDER.indexOf(a[0].kind) - RASTER_ORDER.indexOf(b[0].kind) || a[1] - b[1]).map((x) => x[0]))
    : r.rows;
  const avail = Math.max(600, $("#rasterScroll").clientWidth - 2), zoom = +$("#zoom").value;
  const left = showAll ? 170 : 90, right = 16;
  const W = Math.max(avail, (avail - left - right) * zoom + left + right);
  const geo = { W, left, right, T: r.duration, dt: r.dt };
  plotRaster($("#raster"), rows.map((row) => {
    const exp = new Set(row.expected || []), got = new Set(row.spikes);
    return { row, name: row.label, spikes: row.spikes,
             extra: row.expected ? row.spikes.filter((t) => !exp.has(t)) : [],
             missing: row.expected ? row.expected.filter((t) => !got.has(t)) : [] };
  }), { ...geo, rowH: showAll ? 14 : 26,
        split: (a, b) => showAll ? a.kind !== b.kind && !(isSourceKind(a.kind) && isSourceKind(b.kind))
                                 : isSourceKind(a.kind) && !isSourceKind(b.kind) });
  $("#expectedBox").hidden = !showExp;
  if (showExp) {
    const cRows = r.rows.filter((x) => x.kind === "input" || x.ideal);
    plotRaster($("#rasterExp"), cRows.map((row) => ({ row, name: row.label, spikes: row.kind === "input" ? row.spikes : [], bars: row.ideal || [] })),
      { ...geo, rowH: 26, split: (a, b) => (a.kind === "input") !== (b.kind === "input") });
    $("#rasterExpScroll").scrollLeft = $("#rasterScroll").scrollLeft;
  }
}

function plotRaster(svg, items, { W, left, right, T, dt, rowH, split }) {
  const top = 14, n = items.length;
  const plotH = (n + 1) * rowH;
  const sx = (W - left - right) / T;
  const X = (t) => left + t * sx;
  const Y = (k) => top + plotH - (k + 1) * rowH;
  const tick = Math.max(0.5, rowH * 0.32);
  const bw = Math.max(1.6, Math.min(sx * 0.6, 3));
  const parts = [];
  items.forEach((it, k) => parts.push(`<line x1="${left}" x2="${W - right}" y1="${Y(k)}" y2="${Y(k)}" stroke="#c3b5d6" stroke-width=".8" stroke-dasharray="1.5 2.5"/>`));
  for (let k = 1; k < n; k++)
    if (split(items[k - 1].row, items[k].row)) parts.push(`<line x1="${left}" x2="${W - right}" y1="${Y(k) + rowH / 2}" y2="${Y(k) + rowH / 2}" stroke="#4b3f72" stroke-width=".6"/>`);
  items.forEach((it, k) => {
    const { row, name } = it, y = Y(k), col = RASTER_COLOR[row.kind] || "#334155";
    const extra = it.extra || [], missing = it.missing || [], bad = new Set(extra);
    parts.push(`<line x1="${left - 6}" x2="${left}" y1="${y}" y2="${y}" stroke="#111" stroke-width="1.4"/>`);
    parts.push(`<text x="${left - 10}" y="${y + 4}" text-anchor="end">${esc(name.length > 26 ? name.slice(0, 25) + "…" : name)}<title>${esc(name)}</title></text>`);
    const band = (steps, fill) => stepRanges(steps).forEach(([a, b]) => parts.push(
      `<rect x="${X(a) - Math.max(3, bw)}" y="${y - rowH / 2 + 1}" width="${X(b) - X(a) + 2 * Math.max(3, bw)}" height="${rowH - 2}" fill="${fill}"/>`));
    band(missing, "var(--miss-bg)"); band(extra, "var(--extra-bg)");
    for (const [a, b] of it.bars || []) parts.push(
      `<rect x="${X(a)}" y="${y - tick}" width="${Math.max(X(b) - X(a), bw)}" height="${2 * tick}" fill="${col}"><title>${esc(name)}: 1 from ${fmt(a * dt, 1)} to ${fmt(b * dt, 1)} ms</title></rect>`);
    for (const t of it.spikes) {
      const wrong = bad.has(t);
      parts.push(`<rect x="${X(t) - bw / 2}" y="${y - tick}" width="${bw}" height="${2 * tick}" fill="${wrong ? "var(--extra)" : col}"><title>${esc(name)}: ${fmt(t * dt, 1)} ms${wrong ? " (extra spike)" : ""}</title></rect>`);
    }
    for (const t of missing) parts.push(`<rect x="${X(t) - bw / 2 - .75}" y="${y - tick}" width="${bw + 1.5}" height="${2 * tick}" fill="none" stroke="var(--miss)" stroke-width="1.5"><title>${esc(name)}: ${fmt(t * dt, 1)} ms (missing spike)</title></rect>`);
  });
  const yA = top + plotH;
  parts.push(`<rect x="${left}" y="${top}" width="${W - left - right}" height="${plotH}" fill="none" stroke="#111" stroke-width="1.4"/>`);
  const msTick = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].find((s) => (s / dt) * sx >= 70) || 20000;
  for (let ms = 0; ms <= T * dt + 1e-9; ms += msTick) {
    const x = X(ms / dt);
    parts.push(`<line x1="${x}" x2="${x}" y1="${yA}" y2="${yA + 5}" stroke="#111" stroke-width="1.4"/><text x="${x}" y="${yA + 18}" text-anchor="middle">${+ms.toFixed(2)}</text>`);
  }
  parts.push(`<text x="${(left + W - right) / 2}" y="${yA + 36}" text-anchor="middle">Time (ms)</text>`);
  svg.setAttribute("width", W); svg.setAttribute("height", yA + 46); svg.innerHTML = parts.join("");
}

// ------------------------------------------------------------------ export the plots
function simSvgText() {
  const plots = [["Network activity", $("#raster")]];
  if (!$("#expectedBox").hidden) plots.push(["Expected circuit (ideal, without synaptic delays)", $("#rasterExp")]);
  const NS = "http://www.w3.org/2000/svg", out = document.createElementNS(NS, "svg");
  const W = Math.max(...plots.map(([, s]) => +s.getAttribute("width")));
  let y = 0;
  const bg = document.createElementNS(NS, "rect");
  out.appendChild(bg);
  for (const [title, live] of plots) {
    const t = document.createElementNS(NS, "text");
    Object.entries({ x: 12, y: y + 20, "font-family": "Segoe UI, Arial, sans-serif", "font-size": 13, "font-weight": 700, fill: "#1e293b" })
      .forEach(([k, v]) => t.setAttribute(k, v));
    t.textContent = title; out.appendChild(t);
    const g = document.createElementNS(NS, "g"), clone = live.cloneNode(true);
    const L = $$("*", live), C = $$("*", clone);
    L.forEach((el, i) => C[i].setAttribute("style", SVG_PROPS.map((k) => `${k}:${getComputedStyle(el).getPropertyValue(k)}`).join(";")));
    clone.querySelectorAll("title").forEach((x) => x.remove());
    g.setAttribute("transform", `translate(0 ${y + 28})`);
    [...clone.childNodes].forEach((c) => g.appendChild(c));
    out.appendChild(g);
    y += 28 + +live.getAttribute("height") + 10;
  }
  const H = Math.round(y);
  Object.entries({ x: 0, y: 0, width: W, height: H, fill: "#ffffff" }).forEach(([k, v]) => bg.setAttribute(k, v));
  out.setAttribute("xmlns", NS); out.setAttribute("width", W); out.setAttribute("height", H);
  out.setAttribute("viewBox", `0 0 ${W} ${H}`);
  return { text: '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(out), W, H };
}
function saveSimImage(kind) {
  $("#simSaveMenu").hidden = true;
  if (!lastResult) return toast("Run a simulation first");
  const { text, W, H } = simSvgText();
  writeImage(kind, text, W, H, "_simulation", "the simulation plots");
}
