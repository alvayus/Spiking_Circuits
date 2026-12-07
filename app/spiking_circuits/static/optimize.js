/* Optimise (Design and Network tabs): the logic found, minimised and built again with the
 * gates that give the smallest spiking network (spiking_circuits/optimize.py). */
"use strict";

let optResult = null, optKind = null, designFitPending = false;

async function openOptimise(kind) {
  optKind = kind;
  busy(true, kind === "design" ? "Optimising the circuit…" : "Finding what the network computes…");
  let r;
  try { r = await api(kind === "design" ? "/api/optimize" : "/api/netoptimize", { project }); }
  catch (e) { r = { ok: false, errors: [String(e.message || e)] }; }
  finally { busy(false); }
  optResult = r;
  $("#optTitle").textContent = kind === "design" ? "Optimise the circuit" : "Optimise the network";
  $("#optSub").textContent = project.name || "";
  if (!r.ok) {
    $("#optBody").innerHTML = `<p class="opt-msg bad">${esc((r.errors || ["It could not be optimised."])[0])}</p>`;
    $("#optActions").innerHTML = "";
    $("#optModal").hidden = false;
    return;
  }
  const b = r.before.cost, a = r.after ? r.after.cost : null;
  const cell = (x, y) => (y === undefined || y === null ? `<td>${x}</td><td class="muted">—</td>`
    : `<td>${x}</td><td class="${y < x ? "good" : y > x ? "bad" : ""}">${y}</td>`);
  const comps = kind === "design" ? `<tr><th>Components (gates and flip-flops)</th>${cell(r.before.components, r.improved ? r.after.components : null)}</tr>` : "";
  const rows = `${comps}<tr><th>Neurons</th>${cell(b[0], a && (r.improved || kind === "network") ? a[0] : null)}</tr>
    <tr><th>Synapses</th>${cell(b[1], a && (r.improved || kind === "network") ? a[1] : null)}</tr>
    <tr><th>Least spacing of the input events</th>${cell(b[2], a && (r.improved || kind === "network") ? a[2] : null)}</tr>`;
  const states = r.states > 1 || r.reduced_states > 1
    ? `${r.states} internal state${r.states > 1 ? "s" : ""}${r.reduced_states < r.states ? `, ${r.reduced_states} after merging those that behave the same` : " (none can be merged)"}`
    : "no internal state (combinational)";
  const how = r.how ? ` · ${esc(r.how)}` : "";
  const msg = r.improved
    ? `<p class="opt-msg good">A smaller network does the same: ${b[0] - a[0]} neuron${b[0] - a[0] === 1 ? "" : "s"} and ${b[1] - a[1]} synapse${b[1] - a[1] === 1 ? "" : "s"} fewer.</p>`
    : `<p class="opt-msg">No smaller network found: ${kind === "design" ? "the circuit is already as small as the candidates tried" : "the network is already as small as the circuits tried"}.</p>`;
  const fns = (r.functions || []).length
    ? `<h3>Logic${r.improved || kind === "network" ? " of the optimised circuit" : ""}</h3><table class="opt-fns">${r.functions.map((f) => `<tr><th>${esc(f.name)}</th><td>= ${esc(f.expr)}${f.kept ? ` <span class="muted">(built with its original gates, which give a smaller network)</span>` : ""}</td></tr>`).join("")}</table>
       <p class="note">· AND, + OR, ¬ NOT, ⊕ XOR. Variables: the inputs and the state Q of the flip-flops (before the event). Don't cares: every input at 0 (not an event) and the unused states.</p>`
    : "";
  $("#optBody").innerHTML = `<p class="note">Behaviour: ${states}${kind === "network" ? `, found by running the network with input events ${r.spacing} steps apart` : ""}${how}.</p>
    ${msg}<table class="opt-cmp"><tr><th></th><th>Now</th><th>Optimised</th></tr>${rows}</table>${fns}`;
  const acts = [];
  if (kind === "design" && r.improved) acts.push(`<button class="btn primary" id="optApply">Apply to the circuit</button>`);
  if (kind === "network") {
    if (r.improved) acts.push(`<button class="btn primary" id="optApplyNet" title="Replace the network; the circuit of the Design tab stays as it is">Apply to the network</button>`);
    acts.push(`<button class="btn${r.improved ? "" : " primary"}" id="optApplyBoth" title="Put the optimised circuit in the Design tab and generate the network from it">${r.same_circuit || r.improved ? "Apply to the circuit and the network" : "Put its circuit in Design"}</button>`);
  }
  $("#optActions").innerHTML = acts.join("");
  if ($("#optApply")) $("#optApply").onclick = () => applyOptimised(true, false);
  if ($("#optApplyNet")) $("#optApplyNet").onclick = () => applyOptimised(false, true);
  if ($("#optApplyBoth")) $("#optApplyBoth").onclick = () => applyOptimised(true, false, true);
  $("#optModal").hidden = false;
}

function applyOptimised(circuit, network, regenerate = false) {
  const r = optResult; if (!r) return;
  $("#optModal").hidden = true;
  pushUndo();
  if (circuit) {
    project.circuit = { components: r.circuit.components.map((c) => ({ ...c })), wires: r.circuit.wires.map((w) => ({ ...w })) };
    // labels for the new gates, as if they had been placed by hand
    project.circuit.components.forEach((c) => { if (!c.label && !c.type.startsWith("CONST")) c.label = defaultLabel(c.type); });
    if (regenerate || !project.network) project.network = null;
    sel = { comps: new Set(), wire: null };
    changed("circuit"); renderInspector();
    arrangeDesign({ undo: false, quiet: true });
    if (activeTab !== "design") designFitPending = true;
  }
  if (network) {
    project.network = r.network;
    nsel.n.clear(); nsel.e.clear();
    changed("network");
  }
  const b = r.before.cost, a = r.after.cost;
  toast(`${circuit ? "Circuit" : "Network"} optimised: ${b[0]} → ${a[0]} neurons, ${b[1]} → ${a[1]} synapses (Ctrl + Z restores it)`, 4500);
}

function initOptimise() {
  $("#btnOptimize").addEventListener("click", () => openOptimise("design"));
  $("#btnNetOptimize").addEventListener("click", () => openOptimise("network"));
  $("#optClose").addEventListener("click", () => ($("#optModal").hidden = true));
  $("#optModal").addEventListener("click", (e) => { if (e.target.id === "optModal") $("#optModal").hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#optModal").hidden) $("#optModal").hidden = true; });
}
