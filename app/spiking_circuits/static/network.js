/* Network tab: the spiking network, generated from the circuit or built by hand, as an
 * editable graph (neurons, input spike sources, excitatory and inhibitory synapses). */
"use strict";

const NET_STYLE = {
  input: { fill: "#dae8fc", stroke: "#6c8ebf", name: "Input spike sources" },
  init: { fill: "#f5f5f5", stroke: "#666666", name: "Initialisation source" },
  relay: { fill: "#ffe6cc", stroke: "#d79b00", name: "Alternative OR gate (inputs of OP)" },
  op: { fill: "#ffe6cc", stroke: "#d79b00", name: "Event signal (OP)" },
  delay_line: { fill: "#fff2cc", stroke: "#d6b656", name: "Delay neurons" },
  not: { fill: "#f8cecc", stroke: "#b85450", name: "NOT gates (Q̄ of the flip-flops)" },
  nor: { fill: "#f8cecc", stroke: "#b85450", name: "NOR gates" },
  and: { fill: "#e1d5e7", stroke: "#9673a6", name: "AND gates (inhibition-based)" },
  or: { fill: "#dcd0f5", stroke: "#6d5cae", name: "OR gates" },
  set: { fill: "#d5e8d4", stroke: "#5a9a4a", name: "Set of the flip-flops" },
  reset: { fill: "#f4d6c6", stroke: "#c06a3a", name: "Reset of the flip-flops" },
  latch: { fill: "#d5e8d4", stroke: "#82b366", name: "Latches (flip-flops)" },
  neuron: { fill: "#eef1f5", stroke: "#56606e", name: "Neurons added by hand" },
};
// colours the user can give to neurons, sources and groups (the role colours above are
// the default: the part of the papers' blocks each neuron of a generated network belongs to)
const NET_COLORS = {
  blue: { fill: "#dae8fc", stroke: "#6c8ebf", name: "Blue" },
  teal: { fill: "#d0f0ec", stroke: "#2a9d8f", name: "Teal" },
  green: { fill: "#d5e8d4", stroke: "#82b366", name: "Green" },
  yellow: { fill: "#fff2cc", stroke: "#d6b656", name: "Yellow" },
  orange: { fill: "#ffe6cc", stroke: "#d79b00", name: "Orange" },
  red: { fill: "#f8cecc", stroke: "#b85450", name: "Red" },
  pink: { fill: "#fbd5e8", stroke: "#c2407e", name: "Pink" },
  purple: { fill: "#e1d5e7", stroke: "#9673a6", name: "Purple" },
  grey: { fill: "#eef1f5", stroke: "#56606e", name: "Grey" },
  dark: { fill: "#64748b", stroke: "#1e293b", name: "Dark" },
};
let netNewColor = null;                 // colour of the neurons added from now on (null: by role)
let netClip = null, netLastNudge = 0;
const NR = 14, NGAP = 1.5;
// columns: one per time step after an input event (as the layout of the generated networks)
const COL_X0 = 70, COL_DX = 130;
const colX = (L) => COL_X0 + COL_DX * L;
const colOf = (x) => Math.max(0, Math.round((x - COL_X0) / COL_DX));
let netVp = null, genDoc = null, genKey = null, genErrors = null, netCheckRes = null;
let ntool = "select";
const nsel = { n: new Set(), e: new Set() };
const netHidden = new Set();
let netHoverId = null;

const netDoc = () => project.network || genDoc;
const nodeList = (d) => [...(d.sources || []).map((s) => ({ ...s, src: true })), ...(d.neurons || [])];
const nodeById = (d, id) => (d.sources || []).find((s) => s.id === id) || (d.neurons || []).find((n) => n.id === id);
const isSource = (d, id) => (d.sources || []).some((s) => s.id === id);
const styleOf = (n, src) => NET_COLORS[n.color] || NET_STYLE[src ? (n.kind === "init" ? "init" : "input") : n.kind] || NET_STYLE.neuron;
const swatches = (cur, auto = "By role") => `<div class="swatches">` +
  `<button class="sw auto${!cur ? " on" : ""}" data-color="" title="${esc(auto)}">${esc(auto)}</button>` +
  Object.entries(NET_COLORS).map(([k, c]) => `<button class="sw${cur === k ? " on" : ""}" data-color="${k}" title="${c.name}" style="background:${c.fill};border-color:${c.stroke}"></button>`).join("") + `</div>`;

// ------------------------------------------------------------------ data
async function refreshGenerated(force = false) {
  const key = JSON.stringify([project.circuit.components.map((c) => [c.id, c.type, c.label, c.n, c.init]), project.circuit.wires.map((w) => [w.from, w.to])]);
  if (!force && key === genKey && (genDoc || genErrors)) return;
  const r = await api("/api/generate", { project });
  genKey = key;
  if (r.ok) {
    // keep the positions the user gave to the generated network, if nothing else changed
    genDoc = r.network; genErrors = null;
  } else { genDoc = null; genErrors = r.errors; }
}
async function loadNetwork() {
  if (!project.network) await refreshGenerated();
  renderNetwork(); netFitIfNew(); runNetCheck();
}
// The first edit of a generated network makes it the project's own network.
function ownNetwork() {
  if (!project.network) project.network = JSON.parse(JSON.stringify(genDoc));
  return project.network;
}
function newNetId(d, prefix) { const ids = new Set(nodeList(d).map((x) => x.id).concat(d.synapses.map((e) => e.id))); let k = 0; while (ids.has(prefix + k)) k++; return prefix + k; }
function editNet(fn, what = "network") {
  if (!netDoc()) return;
  pushUndo();
  const d = ownNetwork();
  fn(d);
  changed(what);
}

// ------------------------------------------------------------------ drawing
let netFitted = null;
function netFitIfNew() {
  const d = netDoc(); if (!d) return;
  const key = (project.network ? "own" : "gen") + ":" + (d.circuit_key || "") + ":" + d.neurons.length;
  if (key !== netFitted) { netFitted = key; netFit(); }
}
function netBox(d) {
  const ns = nodeList(d);
  if (!ns.length) return { x0: 0, y0: 0, x1: 400, y1: 300 };
  return ns.reduce((b, n) => ({ x0: Math.min(b.x0, n.x - 60), y0: Math.min(b.y0, n.y - 50), x1: Math.max(b.x1, n.x + 60), y1: Math.max(b.y1, n.y + 40) }),
    { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
}
function netFit() { const d = netDoc(); if (d) netVp.fit(netBox(d), 30, 1.3); }
function synGeom(d, e, pos) {
  const a = pos[e.pre], b = pos[e.post];
  if (!a || !b) return null;
  const ra = a.src ? NR + 1 : NR, rb = (b.src ? NR + 1 : NR) + NGAP;
  if (e.pre === e.post) {                     // self-synapse: a small loop above the neuron
    const x = a.x, y = a.y;
    return { d: `M${x - 8},${y - NR + 2} C${x - 26},${y - 50} ${x + 26},${y - 50} ${x + 8},${y - NR - 1}`, mx: x, my: y - 40 };
  }
  const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
  const twin = d.synapses.some((f) => f.pre === e.post && f.post === e.pre);
  let bend = 0;
  if (twin) bend = 16;
  else if (Math.abs(dx) < 8 && Math.abs(dy) > 70) bend = 26 + 0.12 * Math.abs(dy);
  else if (dx < -8) bend = 30 + 0.08 * L;
  if (!bend) {
    const ux = dx / L, uy = dy / L;
    const p = { x: a.x + ux * ra, y: a.y + uy * ra }, q = { x: b.x - ux * rb, y: b.y - uy * rb };
    return { d: `M${p.x},${p.y} L${q.x},${q.y}`, mx: (p.x + q.x) / 2, my: (p.y + q.y) / 2 };
  }
  const nx = -dy / L, ny = dx / L;
  const c = { x: (a.x + b.x) / 2 + nx * bend, y: (a.y + b.y) / 2 + ny * bend };
  const u1 = { x: c.x - a.x, y: c.y - a.y }, l1 = Math.hypot(u1.x, u1.y) || 1;
  const u2 = { x: b.x - c.x, y: b.y - c.y }, l2 = Math.hypot(u2.x, u2.y) || 1;
  const p = { x: a.x + u1.x / l1 * ra, y: a.y + u1.y / l1 * ra }, q = { x: b.x - u2.x / l2 * rb, y: b.y - u2.y / l2 * rb };
  return { d: `M${p.x},${p.y} Q${c.x},${c.y} ${q.x},${q.y}`, mx: (p.x + 2 * c.x + q.x) / 4, my: (p.y + 2 * c.y + q.y) / 4 };
}
function renderNetwork() {
  const d = netDoc();
  const empty = $("#netEmpty");
  if (!d) {
    $("#netSyns").innerHTML = $("#netNodes").innerHTML = $("#netCols").innerHTML = "";
    empty.hidden = false;
    empty.innerHTML = `<h2>No network yet</h2><p>${(genErrors || ["The circuit is not complete."]).map(esc).join("<br>")}</p>
      <p>Fix the circuit in <b>Design</b>, or start an <b>empty network</b> and build it by hand.</p>`;
    renderNetStatus(); renderNetInspector(); return;
  }
  empty.hidden = true;
  const probeOf = {};
  // a flip-flop output is named once, next to the first neuron of its latch
  (d.probes || []).forEach((p) => { const id = p.kind === "state" ? (p.neurons || [])[0] : p.ref; if (id) (probeOf[id] = probeOf[id] || []).push(p.name); });
  const pos = {};
  nodeList(d).forEach((n) => (pos[n.id] = n));
  const hiddenNode = (n) => netHidden.has(n.src ? (n.kind === "init" ? "init" : "input") : (NET_STYLE[n.kind] ? n.kind : "neuron"));
  const showE = $("#netExc").checked, showI = $("#netInh").checked;
  // columns: one per time step after an input event
  let cols = "";
  if ($("#netCols0").checked) {
    const used = [...new Set(d.neurons.map((n) => colOf(n.x)))].filter((L) => L > 0).sort((a, b) => a - b);
    if (used.length || d.sources.length) {
      const box = netBox(d);
      cols = used.map((L) => `<rect class="col-band${L % 2 ? " odd" : ""}" x="${colX(L) - 52}" y="${box.y0 - 10}" width="104" height="${box.y1 - box.y0 + 20}"/><text class="col-head" x="${colX(L)}" y="${box.y0 - 18}">t + ${L}</text>`).join("");
      if (d.sources.length) cols += `<text class="col-head" x="${colX(0)}" y="${box.y0 - 18}">t</text>`;
    }
  }
  $("#netCols").innerHTML = cols;
  // groups: a labelled frame around their members
  $("#netGroups").innerHTML = (d.groups || []).map((g) => {
    const ms = g.members.map((id) => pos[id]).filter((n) => n && !hiddenNode(n));
    if (!ms.length) return "";
    const x0 = Math.min(...ms.map((n) => n.x)) - NR - 18, x1 = Math.max(...ms.map((n) => n.x)) + NR + 18;
    const y0 = Math.min(...ms.map((n) => n.y)) - NR - 30, y1 = Math.max(...ms.map((n) => n.y)) + NR + 26;
    const st = NET_COLORS[g.color] || NET_COLORS.grey;
    const on = g.members.length && g.members.every((id) => nsel.n.has(id));
    return `<g class="ngroup${on ? " sel" : ""}" data-g="${esc(g.id)}"><rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="12" fill="${st.fill}" stroke="${st.stroke}"/>` +
      `<text class="ngroup-label" x="${x0 + 10}" y="${y0 + 15}" fill="${st.stroke}">${esc(g.label || "Group")}</text></g>`;
  }).join("");
  $("#netSyns").innerHTML = d.synapses.map((e) => {
    const a = pos[e.pre], b = pos[e.post];
    if (!a || !b || hiddenNode(a) || hiddenNode(b) || (e.type === "exc" ? !showE : !showI)) return "";
    const g = synGeom(d, e, pos); if (!g) return "";
    const s = nsel.e.has(e.id);
    const head = e.type === "exc" ? (s ? "hExcS" : "hExc") : (s ? "hInhS" : "hInh");
    const delay = +e.delay > 1 ? `<text class="syn-delay" x="${g.mx}" y="${g.my - 4}">${+e.delay}</text>` : "";
    return `<g class="syn ${e.type}${s ? " sel" : ""}" data-e="${e.id}" data-pre="${e.pre}" data-post="${e.post}"><path class="hit" d="${g.d}"/><path class="line" d="${g.d}" marker-end="url(#${head})"/>${delay}<title>${esc(synTitle(d, e))}</title></g>`;
  }).join("");
  $("#netNodes").innerHTML = nodeList(d).map((n) => {
    if (hiddenNode(n)) return "";
    const st = styleOf(n, n.src), s = nsel.n.has(n.id), out = probeOf[n.id];
    const shape = n.src ? `<rect class="nb" x="${-NR}" y="${-NR}" width="${2 * NR}" height="${2 * NR}" rx="5" fill="${st.fill}" stroke="${st.stroke}"/>`
      : `<circle class="nb" r="${NR}" fill="${st.fill}" stroke="${st.stroke}"/>`;
    const ring = out ? (n.src ? "" : `<circle class="out-ring" r="${NR + 4}" stroke="${st.stroke}"/>`) : "";
    const lbl = n.label || n.id;
    const outLbl = out ? `<text class="out-name" x="${NR + 7}" y="4">→ ${esc(out.join(", "))}</text>` : "";
    return `<g class="nn${s ? " sel" : ""}${n.src ? " src" : ""}" data-n="${n.id}" transform="translate(${n.x},${n.y})">${ring}${shape}
      <text class="nl" y="${NR + 13}">${esc(lbl.length > 22 ? lbl.slice(0, 21) + "…" : lbl)}</text>${outLbl}<title>${esc(lbl)}${n.src ? ` · spike source (${n.kind === "init" ? "initialisation" : "input " + (n.input || lbl)})` : " · " + (NET_STYLE[n.kind] || NET_STYLE.neuron).name}</title></g>`;
  }).join("");
  netHighlight();
  renderNetStatus(); renderNetInspector();
  $("#netCanvas").dataset.tool = ntool;
}
function synTitle(d, e) {
  const a = nodeById(d, e.pre), b = nodeById(d, e.post);
  return `${a ? a.label || a.id : e.pre} ${e.type === "exc" ? "→" : "⊣"} ${b ? b.label || b.id : e.post} · ${e.type === "exc" ? "excitatory" : "inhibitory"}, weight 1, delay ${e.delay || 1}`;
}
function netHighlight() {
  const layer = $("#netLayer"), id = netHoverId;
  layer.classList.toggle("focus", !!id);
  $$("#netSyns .syn").forEach((g) => g.classList.toggle("hi", !!id && (g.dataset.pre === id || g.dataset.post === id)));
  const near = new Set(id ? [id] : []);
  if (id) $$("#netSyns .syn.hi").forEach((g) => { near.add(g.dataset.pre); near.add(g.dataset.post); });
  $$("#netNodes .nn").forEach((g) => g.classList.toggle("hi", near.has(g.dataset.n)));
}

// ------------------------------------------------------------------ side panel
async function runNetCheck() {
  const d = netDoc();
  netCheckRes = d ? await api("/api/netcheck", { network: d, project }) : null;
  renderNetStatus();
}
function renderNetStatus() {
  const d = netDoc(), r = netCheckRes;
  if (!d) { $("#netStatus").innerHTML = `<p class="note">No network.</p>`; $("#netMessages").innerHTML = ""; return; }
  const origin = !project.network ? "Generated from the circuit"
    : d.origin === "circuit" ? "Generated from the circuit and edited by hand" : "Built by hand";
  const c = r && r.counts;
  const selTxt = nsel.n.size + nsel.e.size ? `<p class="note">Selected: ${nsel.n.size} neuron(s) or source(s), ${nsel.e.size} synapse(s).</p>` : "";
  $("#netStatus").innerHTML = `<p class="net-origin"><b>${origin}</b></p>
    ${c ? `<dl class="kv counts"><dt>Neurons</dt><dd>${c.neurons}</dd><dt>Spike sources</dt><dd>${c.sources}</dd><dt>Synapses</dt><dd>${c.synapses} <span class="muted small">(${c.excitatory} exc., ${c.inhibitory} inh.)</span></dd>
      ${d.meta && d.meta.min_gap ? `<dt>Min. spacing</dt><dd>${d.meta.min_gap} step${d.meta.min_gap === 1 ? "" : "s"}</dd>` : ""}</dl>` : ""}
    <p class="note">${(d.probes || []).length ? `Outputs: ${(d.probes || []).map((p) => esc(p.name)).join(", ")}.` : "No outputs: mark a neuron as an output to see it in Simulate."}
    ${d.origin === "circuit" ? " Simulate compares it with the circuit." : ""}</p>${selTxt}`;
  const msgs = [];
  if (r && r.stale) msgs.push(`<div class="msg warn">The circuit has changed since this network was generated. <button class="btn small" onclick="regenerate()">From circuit</button></div>`);
  (r ? r.errors : []).forEach((m) => msgs.push(`<div class="msg err">${esc(m)}</div>`));
  (r ? r.warnings : []).forEach((m) => msgs.push(`<div class="msg warn">${esc(m)}</div>`));
  $("#netMessages").innerHTML = msgs.join("");
}
function renderNetInspector() {
  const el = $("#netInspector"), d = netDoc();
  if (d && nsel.n.size + nsel.e.size > 1) { renderNetMulti(el, d); bindInspectorLinks(el); return; }
  if (!d || nsel.n.size + nsel.e.size !== 1) { el.innerHTML = ""; return; }
  if (nsel.e.size) {
    const e = d.synapses.find((x) => x.id === [...nsel.e][0]); if (!e) { el.innerHTML = ""; return; }
    const a = nodeById(d, e.pre), b = nodeById(d, e.post);
    el.innerHTML = `<div class="card"><div class="inspector-head"><h3>Synapse</h3><span class="muted small">${esc(e.id)}</span></div>
      <p class="note"><a href="#" data-goto="${esc(e.pre)}">${esc(a.label || a.id)}</a> ${e.type === "exc" ? "→" : "⊣"} <a href="#" data-goto="${esc(e.post)}">${esc(b.label || b.id)}</a></p>
      <div class="seg" id="synType"><button data-t="exc" class="${e.type === "exc" ? "active" : ""}">Excitatory</button><button data-t="inh" class="${e.type === "inh" ? "active" : ""}">Inhibitory</button></div>
      <label class="field">Delay <span class="unit">time steps</span><input id="synDelay" type="number" min="1" step="1" value="${e.delay || 1}"></label>
      <p class="note">Weight 1, as every synapse of the paradigm. The networks generated from a circuit use one-step synapses only (delay neurons repeat a signal later).</p>
      <div class="btn-row"><button class="btn danger" id="netDel">Delete</button></div></div>`;
    $$("#synType button").forEach((bt) => (bt.onclick = () => editNet((dd) => { dd.synapses.find((x) => x.id === e.id).type = bt.dataset.t; })));
    $("#synDelay").onchange = () => editNet((dd) => { dd.synapses.find((x) => x.id === e.id).delay = Math.max(1, Math.round(+$("#synDelay").value || 1)); });
  } else {
    const id = [...nsel.n][0], n = nodeById(d, id); if (!n) { el.innerHTML = ""; return; }
    const src = isSource(d, id);
    const ins = d.synapses.filter((e) => e.post === id), outs = d.synapses.filter((e) => e.pre === id);
    const probe = (d.probes || []).find((p) => p.kind === "pulse" && p.ref === id);
    const inState = (d.probes || []).filter((p) => p.kind === "state" && (p.neurons || []).includes(id));
    const synLi = (e, other) => { const o = nodeById(d, other); return `<li><a href="#" data-syn="${esc(e.id)}"><span class="syn-tag ${e.type}">${e.type === "exc" ? "exc" : "inh"}</span> ${esc(o ? o.label || o.id : other)}${+e.delay > 1 ? ` <span class="muted">(${e.delay} steps)</span>` : ""}</a></li>`; };
    el.innerHTML = `<div class="card"><div class="inspector-head"><h3>${src ? "Spike source" : "Neuron"}</h3><span class="muted small">${esc(id)}</span></div>
      <label class="field">Name <input id="nnLabel" value="${esc(n.label || "")}" spellcheck="false"></label>
      ${src ? `<label class="field">Kind <select id="srcKind"><option value="input"${n.kind !== "init" ? " selected" : ""}>Input (spikes generated in Simulate)</option><option value="init"${n.kind === "init" ? " selected" : ""}>Initialisation (one spike at step 0)</option></select></label>
        ${n.kind !== "init" ? `<label class="field">Input signal <input id="srcInput" value="${esc(n.input || n.label || "")}" spellcheck="false"></label>` : ""}`
        : `<label class="field">Time step <span class="unit">column t + k</span><input id="nnCol" type="number" min="1" step="1" value="${colOf(n.x)}"></label>`}
      <div class="sub-title">Colour</div>${swatches(n.color)}
      ${!src && NET_STYLE[n.kind] && n.kind !== "neuron" ? `<p class="note">Role in the generated network: ${esc(NET_STYLE[n.kind].name)}.</p>` : ""}
      ${(d.groups || []).filter((g) => g.members.includes(id)).map((g) => `<p class="note">In the group <a href="#" data-group="${esc(g.id)}">${esc(g.label || "Group")}</a>.</p>`).join("")}
      ${!src || n.kind !== "init" ? `<label class="toggle-row"><input type="checkbox" id="nnOut"${probe ? " checked" : ""}><span><b>Output</b> Show its spikes in Simulate${probe ? "" : ""}.</span></label>
        ${probe ? `<label class="field">Output name <input id="nnOutName" value="${esc(probe.name)}" spellcheck="false"></label>` : ""}` : ""}
      ${inState.length ? `<p class="note">Part of the flip-flop output ${inState.map((p) => esc(p.name)).join(", ")} (any of its latch neurons).</p>` : ""}
      ${src ? "" : `<div class="sub-title">Incoming synapses (${ins.length})</div><ul class="syn-list">${ins.map((e) => synLi(e, e.pre)).join("") || '<li class="muted">None</li>'}</ul>`}
      <div class="sub-title">Outgoing synapses (${outs.length})</div><ul class="syn-list">${outs.map((e) => synLi(e, e.post)).join("") || '<li class="muted">None</li>'}</ul>
      <div class="btn-row"><button class="btn danger" id="netDel">Delete</button></div></div>`;
    let pushed = false;
    const live = (f) => () => { if (!pushed) { pushUndo(); pushed = true; } f(ownNetwork()); changed("network-meta"); renderNetwork(); };
    const lab = $("#nnLabel");
    lab.addEventListener("input", live((dd) => { const m = nodeById(dd, id); const was = m.label; m.label = lab.value; if (src && m.kind !== "init" && (!m.input || m.input === was)) m.input = lab.value; }));
    lab.addEventListener("change", () => { pushed = false; runNetCheck(); });
    if ($("#nnCol")) $("#nnCol").onchange = () => editNet((dd) => {
      const m = nodeById(dd, id), L = Math.max(1, Math.round(+$("#nnCol").value || 1));
      m.level = L; m.x = colX(L);
    }, "network-layout");
    if ($("#srcKind")) $("#srcKind").onchange = () => editNet((dd) => { const m = nodeById(dd, id); m.kind = $("#srcKind").value; if (m.kind === "input" && !m.input) m.input = m.label; });
    if ($("#srcInput")) { const f = $("#srcInput"); f.addEventListener("input", live((dd) => (nodeById(dd, id).input = f.value.trim()))); f.addEventListener("change", () => { pushed = false; runNetCheck(); }); }
    if ($("#nnOut")) $("#nnOut").onchange = () => editNet((dd) => {
      dd.probes = dd.probes || [];
      if ($("#nnOut").checked) {
        const used = new Set(dd.probes.map((p) => p.name)); let name = n.label || id, k = 2; while (used.has(name)) name = `${n.label || id} ${k++}`;
        dd.probes.push({ name, kind: "pulse", ref: id, level: n.level ?? null });
      } else dd.probes = dd.probes.filter((p) => !(p.kind === "pulse" && p.ref === id));
    });
    if ($("#nnOutName")) { const f = $("#nnOutName"); f.addEventListener("input", live((dd) => { const p = dd.probes.find((x) => x.kind === "pulse" && x.ref === id); if (p) p.name = f.value; })); }
  }
  $("#netDel").onclick = netDeleteSelection;
  bindInspectorLinks(el);
}
function bindInspectorLinks(el) {
  [...el.querySelectorAll(".swatches [data-color]")].filter((b) => !b.closest("#grpColor")).forEach((b) => (b.onclick = () => netSetColor(b.dataset.color || null)));
  el.querySelectorAll("[data-group]").forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); netSelectGroup(a.dataset.group); }));
  el.querySelectorAll("[data-goto]").forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); nsel.n = new Set([a.dataset.goto]); nsel.e.clear(); renderNetwork(); }));
  el.querySelectorAll("[data-syn]").forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); nsel.e = new Set([a.dataset.syn]); nsel.n.clear(); renderNetwork(); }));
}
// several elements selected: what can be done to all of them at once
function groupOfSelection(d) {
  return (d.groups || []).find((g) => g.members.length === nsel.n.size && g.members.every((id) => nsel.n.has(id)));
}
function renderNetMulti(el, d) {
  const nodes = [...nsel.n].map((id) => nodeById(d, id)).filter(Boolean);
  const neurons = nodes.filter((n) => !isSource(d, n.id));
  const syns = d.synapses.filter((e) => nsel.e.has(e.id));
  const grp = groupOfSelection(d);
  const cols = neurons.map((n) => colOf(n.x));
  const exc = syns.filter((e) => e.type === "exc").length;
  el.innerHTML = `<div class="card"><div class="inspector-head"><h3>${grp ? "Group" : "Selection"}</h3><span class="muted small">${nodes.length} node${nodes.length === 1 ? "" : "s"}, ${syns.length} synapse${syns.length === 1 ? "" : "s"}</span></div>
    ${grp ? `<label class="field">Group name <input id="grpLabel" value="${esc(grp.label || "")}" spellcheck="false"></label>
      <div class="sub-title">Frame colour</div><div id="grpColor">${swatches(grp.color, "Grey")}</div>` : ""}
    ${nodes.length ? `<div class="sub-title">Colour of the ${nodes.length} node${nodes.length === 1 ? "" : "s"}</div>${swatches(nodes.every((n) => n.color === nodes[0].color) ? nodes[0].color : "-")}` : ""}
    ${neurons.length ? `<div class="sub-title">Time step</div><div class="btn-row">
        <button class="btn" id="mEarlier"${Math.min(...cols) <= 1 ? " disabled" : ""} title="One column to the left (←)">← One step earlier</button>
        <button class="btn" id="mLater" title="One column to the right (→)">One step later →</button></div>` : ""}
    ${nodes.length > 1 ? `<div class="sub-title">Position</div><div class="btn-row">
        <button class="btn" id="mRow" title="Put them all at the same height (a chain from left to right)">Same row</button>
        <button class="btn" id="mSpread" title="Equal vertical spacing, keeping their order">Space evenly</button></div>` : ""}
    ${syns.length ? `<div class="sub-title">Synapses (${exc} exc., ${syns.length - exc} inh.)</div><div class="btn-row">
        <button class="btn" id="mExc">All excitatory</button><button class="btn" id="mInh">All inhibitory</button></div>
        <label class="field">Delay of all <span class="unit">time steps</span><input id="mDelay" type="number" min="1" step="1" value="${syns.every((e) => (e.delay || 1) === (syns[0].delay || 1)) ? syns[0].delay || 1 : ""}" placeholder="mixed"></label>` : ""}
    ${!grp && nodes.length > 1 ? `<div class="sub-title">Group</div><div class="btn-row grp-row"><input id="grpNew" placeholder="Name, e.g. Half adder" spellcheck="false"><button class="btn" id="mGroup" title="Draw a labelled frame around them">Group</button></div>` : ""}
    <div class="btn-row">${nodes.length ? `<button class="btn" id="mDup" title="Copy below, with the synapses between them (Ctrl + D)">Duplicate</button>` : ""}
      ${grp ? `<button class="btn" id="mUngroup">Ungroup</button>` : ""}<button class="btn danger" id="netDel">Delete</button></div></div>`;
  const on = (sel, f) => { const b = $(sel); if (b) b.onclick = f; };
  on("#mEarlier", () => netShiftCols(-1));
  on("#mLater", () => netShiftCols(1));
  on("#mRow", () => editNet((dd) => {
    const ns = [...nsel.n].map((id) => nodeById(dd, id)), y = Math.round(ns.reduce((s, n) => s + n.y, 0) / ns.length);
    ns.forEach((n) => (n.y = y));
  }, "network-layout"));
  on("#mSpread", () => editNet((dd) => {
    const ns = [...nsel.n].map((id) => nodeById(dd, id)).sort((a, b) => a.y - b.y || a.x - b.x);
    const y0 = ns[0].y, y1 = ns[ns.length - 1].y, step = y1 > y0 ? (y1 - y0) / (ns.length - 1) : 64;
    ns.forEach((n, i) => (n.y = Math.round(y0 + i * step)));
  }, "network-layout"));
  on("#mExc", () => editNet((dd) => dd.synapses.forEach((e) => { if (nsel.e.has(e.id)) e.type = "exc"; })));
  on("#mInh", () => editNet((dd) => dd.synapses.forEach((e) => { if (nsel.e.has(e.id)) e.type = "inh"; })));
  if ($("#mDelay")) $("#mDelay").onchange = () => { const v = Math.max(1, Math.round(+$("#mDelay").value || 1)); editNet((dd) => dd.synapses.forEach((e) => { if (nsel.e.has(e.id)) e.delay = v; })); };
  on("#mGroup", () => netGroup($("#grpNew").value.trim()));
  if ($("#grpNew")) $("#grpNew").onkeydown = (e) => { if (e.key === "Enter") netGroup($("#grpNew").value.trim()); };
  on("#mUngroup", () => editNet((dd) => { dd.groups = (dd.groups || []).filter((g) => g.id !== grp.id); }, "network-layout"));
  on("#mDup", () => { if (netCopy()) netPaste(); });
  on("#netDel", netDeleteSelection);
  if (grp) {
    let pushed = false;
    const f = $("#grpLabel");
    f.addEventListener("input", () => { if (!pushed) { pushUndo(); pushed = true; } (ownNetwork().groups || []).find((g) => g.id === grp.id).label = f.value; changed("network-meta"); renderNetworkKeepInspector(); });
    f.addEventListener("change", () => (pushed = false));
    $$("#grpColor [data-color]").forEach((b) => (b.onclick = (ev) => { ev.stopPropagation(); editNet((dd) => { dd.groups.find((g) => g.id === grp.id).color = b.dataset.color || undefined; }, "network-layout"); }));
  }
}
// redraw without rebuilding the inspector (keeps the focus in a text field)
function renderNetworkKeepInspector() { const keep = renderNetInspector; renderNetInspector = () => {}; try { renderNetwork(); } finally { renderNetInspector = keep; } }

function netSetColor(c) {
  const d = netDoc();
  if (!d) return;
  if (!nsel.n.size) {                       // nothing selected: the colour of the new neurons
    netNewColor = c; syncColorButton();
    return toast(c ? `New neurons will be ${NET_COLORS[c].name.toLowerCase()}` : "New neurons take the colour of their role");
  }
  editNet((dd) => nsel.n.forEach((id) => { const n = nodeById(dd, id); if (!n) return; if (c) n.color = c; else delete n.color; }), "network-layout");
  $("#netColorMenu").hidden = true;
}
function syncColorButton() {
  const c = NET_COLORS[netNewColor];
  $("#btnNetColor i").style.background = c ? c.fill : "linear-gradient(135deg,#dae8fc 0 33%,#ffe6cc 33% 66%,#e1d5e7 66%)";
  $("#btnNetColor i").style.borderColor = c ? c.stroke : "#94a3b8";
}
function renderColorMenu() {
  const any = nsel.n.size > 0;
  $("#netColorMenu").innerHTML = `<div class="menu-note">${any ? `Colour of the ${nsel.n.size} selected node${nsel.n.size === 1 ? "" : "s"}` : "Nothing selected: colour of the neurons you add"}</div>${swatches(any ? "-" : netNewColor)}`;
  $$("#netColorMenu [data-color]").forEach((b) => (b.onclick = () => { netSetColor(b.dataset.color || null); $("#netColorMenu").hidden = true; }));
}
function netShiftCols(k) {
  const d = netDoc(); if (!d) return;
  const ids = [...nsel.n].filter((id) => !isSource(d, id));
  if (!ids.length) return;
  if (k < 0 && ids.some((id) => colOf(nodeById(d, id).x) + k < 1)) return toast("A neuron cannot go before step t + 1");
  editNet((dd) => ids.forEach((id) => { const n = nodeById(dd, id), L = colOf(n.x) + k; n.level = L; n.x = colX(L); }), "network-layout");
}
function netGroup(label) {
  const d = netDoc(); if (!d || nsel.n.size < 2) return;
  editNet((dd) => {
    dd.groups = dd.groups || [];
    let k = 1; while (dd.groups.some((g) => g.id === "g" + k)) k++;
    dd.groups.push({ id: "g" + k, label: label || `Group ${k}`, members: [...nsel.n] });
  }, "network-layout");
}
function netSelectGroup(gid) {
  const d = netDoc(), g = d && (d.groups || []).find((x) => x.id === gid); if (!g) return;
  nsel.n = new Set(g.members); nsel.e = new Set(d.synapses.filter((e) => nsel.n.has(e.pre) && nsel.n.has(e.post)).map((e) => e.id));
  renderNetwork();
}
// copy and paste: the selected nodes and the synapses between them, pasted below (same columns)
function netCopy() {
  const d = netDoc(); if (!d || !nsel.n.size) return false;
  const nodes = nodeList(d).filter((n) => nsel.n.has(n.id)).map((n) => ({ ...n }));
  const syns = d.synapses.filter((e) => nsel.n.has(e.pre) && nsel.n.has(e.post)).map((e) => ({ ...e }));
  netClip = { nodes, syns };
  return true;
}
function netPaste() {
  if (!netClip || !netDoc()) return;
  const map = {}, newSyn = [];
  editNet((d) => {
    const labels = new Set(d.neurons.map((n) => n.label));
    // below everything there is, in the same columns
    const dy = Math.max(...nodeList(d).map((n) => n.y)) - Math.min(...netClip.nodes.map((n) => n.y)) + 80;
    for (const n of netClip.nodes) {
      const src = !!n.src, c = { ...n, id: newNetId(d, src ? "s" : "n"), y: n.y + dy };
      delete c.src;
      if (!src) { let k = 2, base = (n.label || n.id).replace(/ \d+$/, ""); while (labels.has(`${base} ${k}`)) k++; c.label = `${base} ${k}`; labels.add(c.label); }
      map[n.id] = c.id;
      (src ? d.sources : d.neurons).push(c);
    }
    for (const e of netClip.syns) { const id = newNetId(d, "e"); newSyn.push(id); d.synapses.push({ ...e, id, pre: map[e.pre], post: map[e.post] }); }
  });
  nsel.n = new Set(Object.values(map)); nsel.e = new Set(newSyn);
  renderNetwork();
  toast(`${netClip.nodes.length} node${netClip.nodes.length === 1 ? "" : "s"} and ${netClip.syns.length} synapse${netClip.syns.length === 1 ? "" : "s"} pasted`);
}
function netNudge(dy) {
  const d = netDoc(); if (!d || !nsel.n.size) return;
  if (Date.now() - netLastNudge > 800) pushUndo();
  netLastNudge = Date.now();
  const dd = ownNetwork();
  nsel.n.forEach((id) => { const n = nodeById(dd, id); if (n) n.y += dy; });
  changed("network-layout");
}

function renderNetKinds() {
  const kinds = Object.keys(NET_STYLE);
  $("#netKinds").innerHTML = kinds.map((k) => `<label class="chk"><input type="checkbox" data-kind="${k}"${netHidden.has(k) ? "" : " checked"}><i class="dot${k === "input" || k === "init" ? " sq" : ""}" style="background:${NET_STYLE[k].fill};border-color:${NET_STYLE[k].stroke}"></i>${esc(NET_STYLE[k].name)}</label>`).join("");
  $$("#netKinds input").forEach((c) => c.addEventListener("change", () => { c.checked ? netHidden.delete(c.dataset.kind) : netHidden.add(c.dataset.kind); renderNetwork(); }));
}

// ------------------------------------------------------------------ editing
function netDeleteSelection() {
  if (!nsel.n.size && !nsel.e.size) return;
  const nodes = new Set(nsel.n), syns = new Set(nsel.e);
  editNet((d) => {
    d.sources = d.sources.filter((s) => !nodes.has(s.id));
    d.neurons = d.neurons.filter((n) => !nodes.has(n.id));
    d.synapses = d.synapses.filter((e) => !syns.has(e.id) && !nodes.has(e.pre) && !nodes.has(e.post));
    d.probes = (d.probes || []).map((p) => (p.kind === "state" ? { ...p, neurons: (p.neurons || []).filter((x) => !nodes.has(x)) } : p))
      .filter((p) => (p.kind === "state" ? p.neurons.length : !p.ref || !nodes.has(p.ref)));
    if (d.meta && nodes.has(d.meta.op)) d.meta.op = null;
    if (d.groups) d.groups = d.groups.map((g) => ({ ...g, members: g.members.filter((id) => !nodes.has(id)) })).filter((g) => g.members.length);
  });
  nsel.n.clear(); nsel.e.clear();
}
function netAddNode(x, y, source) {
  if (!netDoc()) {                                       // nothing generated: start a network by hand
    pushUndo(); project.network = { origin: "custom", sources: [], neurons: [], synapses: [], probes: [], meta: { min_gap: 1 } };
    undoStack.pop();
  }
  let added = null;
  editNet((d) => {
    if (source) {
      const used = new Set(d.sources.map((s) => s.input || s.label)); let name = "A";
      for (const L of "ABCDEFGHIJKLMNOPRSTUVWZ") if (!used.has(L)) { name = L; break; }
      added = { id: newNetId(d, "s"), label: name, kind: "input", input: name, x: colX(0), y };
      d.sources.push(added);
    } else {
      let k = 1; const used = new Set(d.neurons.map((n) => n.label)); while (used.has("N" + k)) k++;
      const L = Math.max(1, colOf(x));
      added = { id: newNetId(d, "n"), label: "N" + k, kind: "neuron", level: L, x: colX(L), y };
      if (netNewColor) added.color = netNewColor;
      d.neurons.push(added);
    }
  });
  nsel.n = new Set([added.id]); nsel.e.clear(); renderNetwork();
}
function netAddSynapse(pre, post, type) {
  const d = netDoc();
  if (!d || isSource(d, post)) return toast("A synapse must end at a neuron, not at a spike source");
  if (d.synapses.some((e) => e.pre === pre && e.post === post && e.type === type)) return toast("That synapse already exists");
  let id = null;
  editNet((dd) => { id = newNetId(dd, "e"); dd.synapses.push({ id, pre, post, type, delay: 1 }); });
  nsel.e = new Set([id]); nsel.n.clear(); renderNetwork();
}
// No confirmation dialogs (some browsers answer them on their own): the change is made and
// Ctrl + Z restores the previous network.
function regenerate() {
  const had = !!project.network;
  pushUndo(); project.network = null; nsel.n.clear(); nsel.e.clear();
  changed("network");
  refreshGenerated(true).then(() => {
    renderNetwork(); netFit(); runNetCheck();
    toast(genDoc ? (had ? "Network generated again from the circuit (Ctrl + Z restores your network)" : "Network generated from the circuit")
                 : "The circuit is not complete: fix it in Design", 4000);
  });
}
function netNewEmpty() {
  const had = project.network && project.network.neurons.length;
  if (had) toast("Empty network (Ctrl + Z restores the previous one)", 4000);
  pushUndo();
  project.network = { origin: "custom", sources: [{ id: "s0", label: "A", kind: "input", input: "A", x: colX(0), y: 120 }], neurons: [], synapses: [], probes: [], meta: { min_gap: 1 } };
  nsel.n.clear(); nsel.e.clear();
  changed("network"); netFit();
  setNetTool("neuron");
}
// columns by the step at which each neuron first fires after an input spike (longest path
// of excitatory synapses from the spike sources), in the order of their inputs
function netArrange() {
  const d = netDoc(); if (!d) return;
  editNet((dd) => {
    const lvl = {}; dd.sources.forEach((s) => (lvl[s.id] = 0));
    for (let it = 0; it < dd.neurons.length + 2; it++) {
      let ch = false;
      for (const e of dd.synapses) {
        if (lvl[e.pre] === undefined || e.pre === e.post) continue;
        const v = lvl[e.pre] + (+e.delay || 1);
        if (e.type === "exc" && (lvl[e.post] === undefined || v > lvl[e.post]) && v <= dd.neurons.length + 1) { lvl[e.post] = v; ch = true; }
      }
      if (!ch) break;
    }
    dd.neurons.forEach((n) => { if (lvl[n.id] === undefined) lvl[n.id] = 1; n.level = lvl[n.id]; });
    const cols = {};
    nodeList(dd).forEach((n) => (cols[lvl[n.id]] = cols[lvl[n.id]] || []).push(n.id));
    const y = {};
    Object.keys(cols).map(Number).sort((a, b) => a - b).forEach((L) => {
      const ids = cols[L];
      const want = (id) => { const ps = dd.synapses.filter((e) => e.post === id && y[e.pre] !== undefined).map((e) => y[e.pre]); return ps.length ? ps.reduce((a, b) => a + b) / ps.length : nodeById(dd, id).y; };
      ids.sort((a, b) => want(a) - want(b));
      let cur = -Infinity;
      ids.forEach((id) => { cur = Math.max(want(id), cur + 64); y[id] = cur; const n = nodeById(dd, id); n.x = colX(L); n.y = Math.round(cur); });
    });
  }, "network-layout");
  netFit();
}
function setNetTool(t) {
  ntool = t;
  $$("#netTools button").forEach((b) => b.classList.toggle("active", b.dataset.tool === t));
  $("#netCanvas").dataset.tool = t;
  $("#netHint").textContent = {
    select: "Click: select · Drag or ↑ ↓: move up or down · ← →: earlier or later time step · Drag the background: select several · Ctrl + C, V, D: copy, paste, duplicate · Delete: remove",
    neuron: "Click the canvas to add a neuron · Esc: back to Select",
    source: "Click the canvas to add an input spike source · Esc: back to Select",
    exc: "Drag from a neuron (or source) to another neuron: excitatory synapse · Esc: back to Select",
    inh: "Drag from a neuron (or source) to another neuron: inhibitory synapse · Esc: back to Select" }[t];
}

// ------------------------------------------------------------------ interaction
let ndrag = null, nband = null, nlink = null;
function initNetwork() {
  const svgEl = $("#netCanvas");
  netVp = createViewport(svgEl, $("#netLayer"), {});
  netVp.apply();
  mountZoomBar($("#netZoom"), netVp, netFit);
  renderNetKinds();
  ["#netExc", "#netInh", "#netCols0"].forEach((s) => $(s).addEventListener("change", renderNetwork));
  $$("#netTools button").forEach((b) => b.addEventListener("click", () => setNetTool(b.dataset.tool)));
  $("#btnRegen").addEventListener("click", regenerate);
  $("#btnNetNew").addEventListener("click", netNewEmpty);
  $("#btnNetLayout").addEventListener("click", netArrange);
  $("#btnNetColor").addEventListener("click", (e) => { e.stopPropagation(); renderColorMenu(); $("#netColorMenu").hidden = !$("#netColorMenu").hidden; });
  document.addEventListener("click", (e) => { if (!e.target.closest("#netColorWrap")) $("#netColorMenu").hidden = true; });
  syncColorButton();
  $("#btnCode").addEventListener("click", () => showCode(false));
  $("#btnNetSave").addEventListener("click", () => ($("#netSaveMenu").hidden = !$("#netSaveMenu").hidden));
  $("#netSaveMenu").addEventListener("click", (e) => {
    const b = e.target.closest("[data-img]"); if (!b) return;
    $("#netSaveMenu").hidden = true;
    const d = netDoc(); if (!d) return toast("There is no network to save");
    const keep = [new Set(nsel.n), new Set(nsel.e), netHoverId];
    nsel.n.clear(); nsel.e.clear(); netHoverId = null; renderNetwork();
    const box = netBox(d); box.y0 -= 30;
    const { text, W, H } = svgExport(svgEl, "#netLayer", box);
    nsel.n = keep[0]; nsel.e = keep[1]; netHoverId = keep[2]; renderNetwork();
    writeImage(b.dataset.img, text, W, H, "_network", "the network");
  });
  setNetTool("select");

  svgEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    svgEl.focus();
    const p = netVp.toWorld(e.clientX, e.clientY);
    const g = e.target.closest(".nn"), sg = e.target.closest(".syn"), gl = e.target.closest(".ngroup-label");
    if (gl && ntool === "select") { netSelectGroup(gl.parentNode.dataset.g); return; }
    if (ntool === "neuron" || ntool === "source") { if (!g) netAddNode(Math.round(p.x), Math.round(p.y), ntool === "source"); return; }
    if ((ntool === "exc" || ntool === "inh") && g) {
      const n = nodeById(netDoc(), g.dataset.n);
      nlink = { pre: n.id, x: n.x, y: n.y, type: ntool };
      svgEl.setPointerCapture(e.pointerId); return;
    }
    const add = e.shiftKey || e.ctrlKey || e.metaKey;
    if (g) {
      const id = g.dataset.n;
      if (add) { nsel.n.has(id) ? nsel.n.delete(id) : nsel.n.add(id); }
      else if (!nsel.n.has(id)) { nsel.n = new Set([id]); nsel.e.clear(); }
      const d = netDoc();
      ndrag = { p0: p, moved: false, ids: new Set(nsel.n), orig: Object.fromEntries([...nsel.n].map((k) => { const n = nodeById(d, k); return [k, [n.x, n.y]]; })) };
      svgEl.setPointerCapture(e.pointerId);
      renderNetwork(); return;
    }
    if (sg) {
      const id = sg.dataset.e;
      if (add) { nsel.e.has(id) ? nsel.e.delete(id) : nsel.e.add(id); }
      else { nsel.e = new Set([id]); nsel.n.clear(); }
      renderNetwork(); return;
    }
    nband = { x0: p.x, y0: p.y, add, base: add ? new Set(nsel.n) : new Set(), moved: false };
    svgEl.setPointerCapture(e.pointerId);
  });
  svgEl.addEventListener("pointermove", (e) => {
    const p = netVp.toWorld(e.clientX, e.clientY);
    if (nlink) {
      const t = document.elementFromPoint(e.clientX, e.clientY)?.closest(".nn");
      const tn = t && nodeById(netDoc(), t.dataset.n);
      const q = tn ? { x: tn.x, y: tn.y } : p;
      $("#netGhost").setAttribute("d", `M${nlink.x},${nlink.y} L${q.x},${q.y}`);
      $("#netGhost").setAttribute("class", "ghost " + nlink.type + (tn ? " ok" : ""));
      return;
    }
    if (ndrag) {
      const dx = p.x - ndrag.p0.x, dy = p.y - ndrag.p0.y;
      if (!ndrag.moved && Math.abs(dy) < 3) return;
      if (!ndrag.moved) { pushUndo(); ownNetwork(); ndrag.moved = true; }
      const d = netDoc();
      // only up or down: every neuron stays in the column of its time step
      ndrag.ids.forEach((k) => { const n = nodeById(d, k); n.y = Math.round(ndrag.orig[k][1] + dy); });
      renderNetwork(); return;
    }
    if (nband) {
      nband.moved = true;
      const x0 = Math.min(nband.x0, p.x), y0 = Math.min(nband.y0, p.y), x1 = Math.max(nband.x0, p.x), y1 = Math.max(nband.y0, p.y);
      const b = $("#netBand"); b.style.display = "";
      ["x", "y", "width", "height"].forEach((k, i) => b.setAttribute(k, [x0, y0, x1 - x0, y1 - y0][i]));
      const d = netDoc(); if (!d) return;
      const inside = nodeList(d).filter((n) => n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1).map((n) => n.id);
      nsel.n = new Set([...nband.base, ...inside]);
      nsel.e = new Set(d.synapses.filter((s) => nsel.n.has(s.pre) && nsel.n.has(s.post)).map((s) => s.id));
      renderNetwork(); return;
    }
    const g = e.target.closest(".nn");
    const id = g ? g.dataset.n : null;
    if (id !== netHoverId) { netHoverId = id; netHighlight(); }
  });
  const end = (e) => {
    if (nlink) {
      const t = document.elementFromPoint(e.clientX, e.clientY)?.closest(".nn");
      $("#netGhost").setAttribute("d", "");
      const l = nlink; nlink = null;
      if (t) netAddSynapse(l.pre, t.dataset.n, l.type);
      return;
    }
    if (ndrag) { const m = ndrag.moved; ndrag = null; if (m) changed("network-layout"); return; }
    if (nband) {
      if (!nband.moved && !nband.add) { nsel.n.clear(); nsel.e.clear(); }
      nband = null; $("#netBand").style.display = "none"; renderNetwork();
    }
  };
  svgEl.addEventListener("pointerup", end);
  svgEl.addEventListener("pointercancel", end);
  svgEl.addEventListener("pointerleave", () => { if (netHoverId) { netHoverId = null; netHighlight(); } });
  svgEl.addEventListener("dblclick", (e) => {
    const g = e.target.closest(".nn"); if (!g) return;
    nsel.n = new Set([g.dataset.n]); nsel.e.clear(); renderNetwork();
    const f = $("#nnLabel"); if (f) { f.focus(); f.select(); }
  });
  document.addEventListener("keydown", (e) => {
    if (!$("#tab-network").classList.contains("active")) return;
    if (!$("#fileModal").hidden || !$("#codeModal").hidden || !$("#optModal").hidden) return;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) {
      const mk = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
      if (mod && mk === "a") {
        e.preventDefault(); const d = netDoc(); if (!d) return;
        nsel.n = new Set(nodeList(d).map((n) => n.id)); nsel.e = new Set(d.synapses.map((s) => s.id)); renderNetwork();
      } else if (mod && mk === "c") { if (netCopy()) toast("Copied"); }
      else if (mod && mk === "x") { if (netCopy()) netDeleteSelection(); }
      else if (mod && mk === "v") { e.preventDefault(); netPaste(); }
      else if (mod && mk === "d") { e.preventDefault(); if (netCopy()) netPaste(); }
      return;
    }
    const k = e.key.toLowerCase();
    if (e.key === "Escape") { if (ntool !== "select") setNetTool("select"); else { nsel.n.clear(); nsel.e.clear(); renderNetwork(); } }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); netDeleteSelection(); }
    else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && nsel.n.size) { e.preventDefault(); netNudge((e.key === "ArrowUp" ? -1 : 1) * (e.shiftKey ? 20 : 4)); }
    else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && nsel.n.size) { e.preventDefault(); netShiftCols(e.key === "ArrowLeft" ? -1 : 1); }
    else if (k === "v") setNetTool("select");
    else if (k === "n") setNetTool("neuron");
    else if (k === "s") setNetTool("source");
    else if (k === "e") setNetTool("exc");
    else if (k === "i") setNetTool("inh");
  });
}
