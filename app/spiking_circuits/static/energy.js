/* Power analysis tab: theoretical dynamic energy of the network, estimated from the spikes of
 * the last simulation with the energy model of the spiking ALU work (spiking_circuits/energy.py). It
 * depends only on the spikes, not on the simulator that produced them. */
"use strict";

let energyStatic = null;           // /api/energy for the current network (energy per spike of each neuron)
let energyKey = null;
// the three kinds of events of the formula (fixed order: generation, communication, pulses)
const ENERGY_PARTS = [
  { key: "generation", name: "Spike generation and encoding", terms: "E<sub>spike</sub> + E<sub>en</sub>", color: "#2a78d6" },
  { key: "communication", name: "Broadcast and routing", terms: "E<sub>br</sub> + E<sub>rt</sub>", color: "#eb6834" },
  { key: "pulses", name: "Pulse extension", terms: "N<sub>cam-match</sub> E<sub>pulse</sub>", color: "#1baf7a" },
];

// pJ -> readable energy; W -> readable power
function fmtEnergy(pj) {
  const units = [[1e12, "J"], [1e9, "mJ"], [1e6, "µJ"], [1e3, "nJ"], [1, "pJ"]];
  const [f, u] = units.find(([f]) => Math.abs(pj) >= f) || units[units.length - 1];
  return `${+(pj / f).toPrecision(4)} ${u}`;
}
function fmtPower(w) {
  if (w == null) return "—";
  const units = [[1, "W"], [1e-3, "mW"], [1e-6, "µW"], [1e-9, "nW"], [1e-12, "pW"]];
  const [f, u] = units.find(([f]) => Math.abs(w) >= f) || units[units.length - 1];
  return `${+(w / f).toPrecision(4)} ${u}`;
}
const fmtInt = (n) => n.toLocaleString("en-US");
const pct = (a, b) => (b > 0 ? `${+(100 * a / b).toFixed(1)} %` : "—");

async function loadEnergy() {
  const key = simKey();
  if (key !== energyKey || !energyStatic) {
    const r = await api("/api/energy", { project });
    energyStatic = r.ok ? r : null; energyKey = r.ok ? key : null;
    if (!r.ok) { $("#energyOut").innerHTML = `<div class="msg err">${esc((r.errors || ["Unknown error"]).join(" · "))}</div>`; return; }
  }
  renderEnergy();
}
const energyName = (row) => row.label;
const kindName = (k) => (NET_STYLE[k] || NET_STYLE.neuron).name;
const kindDot = (k) => { const s = NET_STYLE[k] || NET_STYLE.neuron; return `<i class="dot" style="background:${s.fill};border-color:${s.stroke}"></i>`; };

function renderEnergy() {
  const st = energyStatic; if (!st) return;
  const r = lastResult;
  // the energy of a run applies only while the network is the one that was simulated
  const fresh = r && r.energy && r.key === energyKey;
  const run = fresh ? r.energy.run : null;
  const rows = (fresh ? r.energy.neurons : st.neurons).slice();
  rows.sort(fresh ? (a, b) => b.energy - a.energy || a.idx - b.idx : (a, b) => b.per_spike - a.per_spike || a.idx - b.idx);
  $("#energyOut").innerHTML = (run ? energyRunCard(r, run) + energyPartsCard(run, rows) : energyNoRun(r))
    + energyNeuronsCard(rows, !!run);
}

// Title of the first card, with the button that saves the analysis as a PDF.
function energyHead(title) {
  return `<div class="raster-head"><h3>${title}</h3>
    <button class="btn small energy-pdf" onclick="saveEnergyPdf()" title="Save the power analysis as a PDF, through the print dialog">Save PDF</button></div>`;
}

// The tab is printed as it is shown (with every table open), and the print dialog saves it as a PDF.
function saveEnergyPdf() {
  if (!energyStatic) return toast("There is no power analysis to save yet");
  const closed = [...$("#energyOut").querySelectorAll("details:not([open])")];
  closed.forEach((d) => (d.open = true));
  $("#energyPrintHead").innerHTML = `<h1>Power analysis: ${esc(project.name || "Circuit")}</h1>
    <p>Estimated dynamic energy and power of a possible implementation of the design on Dynap-SE · ${esc(new Date().toLocaleString("en-GB"))}</p>`;
  const title = document.title;     // the browser proposes it as the name of the PDF
  document.title = (filePath ? baseName(filePath).replace(/\.json$/i, "") : slug(project.name)) + "_power";
  document.body.classList.add("print-energy");
  const done = () => {
    window.removeEventListener("afterprint", done);
    document.body.classList.remove("print-energy"); document.title = title;
    closed.forEach((d) => (d.open = false));
  };
  window.addEventListener("afterprint", done);
  toast("Choose “Save as PDF” as the printer", 5000);
  window.print();
}

function energyNoRun(r) {
  const why = r ? "The circuit or the network has changed since the last simulation." : "There is no simulation yet.";
  return `<div class="card">${energyHead("Power consumption of a simulation")}
    <div class="msg info">${why} Simulate it to estimate the energy and power consumed by its spikes. Below, the energy that each neuron takes per spike.</div>
    <button class="btn primary energy-go" onclick="showTab('simulate')">Go to Simulate</button></div>`;
}

function energyRunCard(r, run) {
  const tile = (value, label, sub) => `<div class="kpi"><div class="kpi-value">${value}</div><div class="kpi-label">${label}</div>${sub ? `<div class="kpi-sub">${sub}</div>` : ""}</div>`;
  return `<div class="card">${energyHead("Last simulation")}
    <div class="kpis">
      ${tile(fmtEnergy(run.energy_pj), "Dynamic energy", "of all the neuron spikes")}
      ${tile(fmtPower(run.power_w), "Mean power", "energy over the simulated time")}
      ${tile(fmtInt(run.spikes), "Neuron spikes", `${run.spikes && run.time_ms ? +(run.spikes / energyStatic.neurons.length / (run.time_ms / 1000)).toPrecision(3) : 0} Hz per neuron on average`)}
      ${tile(`${msText(run.time_ms)} ms`, "Simulated time", `${fmtInt(r.duration)} steps of ${msText(run.dt)} ms`)}
    </div>
    <p class="note">${r.events.length} time steps with input spikes. The estimate depends only on the spikes of the neurons, not on the simulator. The spike generators (inputs and initialisation) and the static power are not included.</p></div>`;
}

function energyPartsCard(run, rows) {
  const total = run.energy_pj;
  const segs = ENERGY_PARTS.map((p) => ({ ...p, v: run.parts[p.key] })).filter((p) => p.v > 0);
  const bar = `<div class="ebar" role="img" aria-label="Energy by kind of event">${segs.map((p) =>
    `<div class="ebar-seg" style="flex:${p.v};background:${p.color}" title="${p.name}: ${fmtEnergy(p.v)} (${pct(p.v, total)})"></div>`).join("")}</div>`;
  const legend = `<div class="elegend">${ENERGY_PARTS.map((p) => `<div class="elegend-item"><i class="sw" style="background:${p.color}"></i>
    <div><b>${p.name}</b> <span class="muted">${p.terms}</span><div class="elegend-val">${fmtEnergy(run.parts[p.key])} · ${pct(run.parts[p.key], total)}</div></div></div>`).join("")}</div>`;
  // by neuron type
  const byKind = new Map();
  for (const x of rows) {
    const k = byKind.get(x.kind) || { kind: x.kind, neurons: 0, spikes: 0, energy: 0 };
    k.neurons++; k.spikes += x.spikes; k.energy += x.energy; byKind.set(x.kind, k);
  }
  const kinds = [...byKind.values()].sort((a, b) => b.energy - a.energy);
  const max = Math.max(...kinds.map((k) => k.energy), 1);
  const kindRows = kinds.map((k) => `<tr title="${esc(kindName(k.kind))}: ${fmtEnergy(k.energy)} (${pct(k.energy, total)})">
    <td>${kindDot(k.kind)}${esc(kindName(k.kind))}</td><td class="num">${k.neurons}</td><td class="num">${fmtInt(k.spikes)}</td>
    <td class="num">${fmtEnergy(k.energy)}</td>
    <td class="share"><div class="meter"><div style="width:${100 * k.energy / max}%"></div></div><span>${pct(k.energy, total)}</span></td></tr>`).join("");
  return `<div class="card"><h3>Where the energy goes</h3>
    <div class="sub-title">By kind of event</div>${bar}${legend}
    <div class="sub-title">By type of neuron</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Type</th><th class="num">Neurons</th><th class="num">Spikes</th><th class="num">Energy</th><th>Share</th></tr></thead>
    <tbody>${kindRows}</tbody></table></div></div>`;
}

function energyNeuronsCard(rows, withRun) {
  const body = rows.map((x) => `<tr>
    <td>${kindDot(x.kind)}${esc(energyName(x))}</td>
    <td class="num">${x.fan_in}</td><td class="num">${x.fan_out}</td>
    <td class="num">${fmtEnergy(x.per_spike)}</td>
    ${withRun ? `<td class="num">${fmtInt(x.spikes)}</td><td class="num">${fmtEnergy(x.energy)}</td>` : ""}</tr>`).join("");
  return `<details class="card"${withRun ? "" : " open"}><summary>Per neuron</summary>
    <p class="note">Input and output synapses (N<sub>cam-match</sub>) of each neuron, and the energy of each of its spikes.${withRun ? " Sorted by energy." : ""}</p>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Neuron</th><th class="num">Synapses in</th><th class="num">Synapses out</th><th class="num">Per spike</th>
    ${withRun ? '<th class="num">Spikes</th><th class="num">Energy</th>' : ""}</tr></thead><tbody>${body}</tbody></table></div></details>`;
}

