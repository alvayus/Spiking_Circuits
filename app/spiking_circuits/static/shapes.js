/* Components of the circuit: catalogue, geometry (ports), SVG symbols and a small
 * logic evaluator for "Try it" (the same semantics as spiking_circuits/circuit.py). */
"use strict";

const GATES = ["AND", "OR", "NAND", "NOR", "XOR", "XNOR"];
const FLIPFLOPS = ["SR", "D", "T", "JK"];
const CATALOGUE = [
  { group: "Inputs and outputs", items: [
    { type: "INPUT", name: "Input", desc: "Input spike source: a spike is a 1" },
    { type: "OUTPUT", name: "Output", desc: "Output of the circuit, shown in Simulate" },
    { type: "CONST1", name: "Constant 1", desc: "1 at every input event (the event signal OP)" },
    { type: "CONST0", name: "Constant 0", desc: "Never spikes" },
  ] },
  { group: "Logic gates", items: [
    { type: "BUF", name: "Buffer", desc: "Repeats its input" },
    { type: "NOT", name: "NOT", desc: "1 when its input is 0" },
    { type: "AND", name: "AND", desc: "1 when every input is 1" },
    { type: "OR", name: "OR", desc: "1 when any input is 1" },
    { type: "NAND", name: "NAND", desc: "NOT of AND" },
    { type: "NOR", name: "NOR", desc: "NOT of OR" },
    { type: "XOR", name: "XOR", desc: "1 when an odd number of inputs is 1" },
    { type: "XNOR", name: "XNOR", desc: "NOT of XOR" },
  ] },
  { group: "Other blocks", items: [
    { type: "MUX", name: "Multiplexer", desc: "2-to-1: B when S is 1, A otherwise" },
  ] },
  { group: "Flip-flops", items: [
    { type: "SR", name: "SR", desc: "Set-reset, set-dominant" },
    { type: "D", name: "D", desc: "Takes D when its clock C spikes" },
    { type: "T", name: "T", desc: "Toggles when T spikes" },
    { type: "JK", name: "JK", desc: "Set, reset or toggle when its clock C spikes" },
  ] },
];
const TYPE_NAME = Object.fromEntries(CATALOGUE.flatMap((g) => g.items.map((i) => [i.type, i.name])));

// ports of a component: {inputs: [{p, x, y, dir}], outputs: [...]}, relative to its centre
function compPorts(c) {
  const t = c.type, ins = [], outs = [];
  const n = c.n || 2;
  if (GATES.includes(t)) {
    const g = gateSize(c);
    for (let k = 0; k < n; k++) ins.push({ p: "i" + k, x: -g.hw - 12, y: (k - (n - 1) / 2) * 16, dir: "l" });
    outs.push({ p: "y", x: g.hw + 14, y: 0, dir: "r" });
  } else if (t === "NOT" || t === "BUF") { ins.push({ p: "a", x: -34, y: 0, dir: "l" }); outs.push({ p: "y", x: 34, y: 0, dir: "r" }); }
  else if (t === "INPUT") outs.push({ p: "q", x: 44, y: 0, dir: "r" });
  else if (t === "OUTPUT") ins.push({ p: "a", x: -44, y: 0, dir: "l" });
  else if (t === "CONST0" || t === "CONST1") outs.push({ p: "q", x: 28, y: 0, dir: "r" });
  else if (t === "MUX") {
    ins.push({ p: "a", x: -32, y: -16, dir: "l" }, { p: "b", x: -32, y: 16, dir: "l" }, { p: "s", x: 0, y: 46, dir: "b" });
    outs.push({ p: "y", x: 32, y: 0, dir: "r" });
  } else if (FLIPFLOPS.includes(t)) {
    const names = { SR: ["s", "r"], D: ["d", "c"], T: ["t"], JK: ["j", "c", "k"] }[t];
    const ys = names.length === 1 ? [0] : names.length === 2 ? [-16, 16] : [-20, 0, 20];
    names.forEach((p, k) => ins.push({ p, x: -46, y: ys[k], dir: "l" }));
    outs.push({ p: "q", x: 46, y: -16, dir: "r" }, { p: "qn", x: 46, y: 16, dir: "r" });
  }
  return { inputs: ins, outputs: outs };
}
const gateSize = (c) => ({ hw: 26, hh: Math.max(20, ((c.n || 2) * 16 + 8) / 2) });
function compBox(c) {           // half sizes, for selection and layout
  const t = c.type;
  if (GATES.includes(t)) { const g = gateSize(c); return { hw: g.hw + 14, hh: g.hh }; }
  if (t === "NOT" || t === "BUF") return { hw: 34, hh: 16 };
  if (t === "INPUT" || t === "OUTPUT") return { hw: 44, hh: 14 };
  if (t.startsWith("CONST")) return { hw: 28, hh: 14 };
  if (t === "MUX") return { hw: 32, hh: 46 };
  return { hw: 46, hh: 32 };
}
function portAbs(c, p) {
  const ps = compPorts(c), q = ps.inputs.concat(ps.outputs).find((x) => x.p === p);
  return q ? { x: c.x + q.x, y: c.y + q.y, dir: q.dir, out: ps.outputs.includes(q) } : null;
}

// ---- symbols (distinctive shapes), drawn around (0, 0)
function compSymbol(c) {
  const t = c.type, P = [];
  const lead = (x1, y1, x2, y2) => P.push(`<line class="lead" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`);
  const bubble = (x) => P.push(`<circle class="body bubble" cx="${x}" cy="0" r="4"/>`);
  if (GATES.includes(t)) {
    const { hw, hh } = gateSize(c), base = t.replace(/^N/, "").replace(/^X?NOR$/, "OR");
    const inv = ["NAND", "NOR", "XNOR"].includes(t), isOr = ["OR", "NOR", "XOR", "XNOR"].includes(t), isX = t.startsWith("X");
    const ps = compPorts(c);
    ps.inputs.forEach((q) => lead(q.x, q.y, isOr ? -hw + 7 * (1 - (q.y / hh) ** 2) : -hw, q.y));
    if (isOr) P.push(`<path class="body" d="M${-hw},${-hh} Q${hw * 0.35},${-hh} ${hw},0 Q${hw * 0.35},${hh} ${-hw},${hh} Q${-hw + 14},0 ${-hw},${-hh} Z"/>`);
    else { const rx = Math.min(hh, hw); P.push(`<path class="body" d="M${-hw},${-hh} H${hw - rx} A${rx},${hh} 0 0 1 ${hw - rx},${hh} H${-hw} Z"/>`); }
    if (isX) P.push(`<path class="body-line" d="M${-hw - 7},${-hh} Q${-hw + 7},0 ${-hw - 7},${hh}"/>`);
    if (inv) { bubble(hw + 4); lead(hw + 8, 0, hw + 14, 0); } else lead(hw, 0, hw + 14, 0);
    void base;
  } else if (t === "NOT" || t === "BUF") {
    lead(-34, 0, -18, 0);
    P.push(`<path class="body" d="M-18,-15 L14,0 L-18,15 Z"/>`);
    if (t === "NOT") { bubble(18); lead(22, 0, 34, 0); } else lead(14, 0, 34, 0);
  } else if (t === "INPUT") {
    P.push(`<path class="body io" d="M-34,-13 H22 L32,0 L22,13 H-34 Z"/>`); lead(32, 0, 44, 0);
    P.push(`<text class="io-name" x="-4" y="4.5">${esc(c.label || "?")}</text>`);
  } else if (t === "OUTPUT") {
    lead(-44, 0, -34, 0);
    P.push(`<path class="body io" d="M-34,0 L-24,-13 H34 V13 H-24 Z"/>`);
    P.push(`<text class="io-name" x="4" y="4.5">${esc(c.label || "?")}</text>`);
  } else if (t.startsWith("CONST")) {
    P.push(`<rect class="body io" x="-16" y="-13" width="32" height="26" rx="4"/>`); lead(16, 0, 28, 0);
    P.push(`<text class="io-name" x="0" y="5">${t === "CONST1" ? "1" : "0"}</text>`);
  } else if (t === "MUX") {
    lead(-32, -16, -20, -16); lead(-32, 16, -20, 16); lead(0, 46, 0, 34); lead(20, 0, 32, 0);
    P.push(`<path class="body" d="M-20,-42 L20,-26 V26 L-20,42 Z"/>`);
    P.push(`<text class="pin" x="-15" y="-12">0</text><text class="pin" x="-15" y="20">1</text><text class="pin mid" x="0" y="30">S</text>`);
  } else if (FLIPFLOPS.includes(t)) {
    const ps = compPorts(c);
    ps.inputs.forEach((q) => lead(q.x, q.y, -30, q.y));
    ps.outputs.forEach((q) => lead(30, q.y, q.x, q.y));
    P.push(`<rect class="body ff" x="-30" y="-32" width="60" height="64" rx="3"/>`);
    ps.inputs.forEach((q) => {
      if (q.p === "c") P.push(`<path class="body-line" d="M-30,${q.y - 5} L-23,${q.y} L-30,${q.y + 5}"/>`);
      else P.push(`<text class="pin" x="-25" y="${q.y + 4}">${q.p.toUpperCase()}</text>`);
    });
    P.push(`<text class="pin end" x="25" y="-12">Q</text><text class="pin end" x="25" y="20">Q̄</text>`);
    P.push(`<text class="ff-type" x="0" y="5">${t}</text>`);
  }
  return P.join("");
}

// icon of the palette (scaled symbol)
function paletteIcon(type) {
  const c = { type, n: 2, label: type === "INPUT" ? "A" : type === "OUTPUT" ? "Y" : "" };
  const b = compBox(c), w = 2 * b.hw + 8, h = 2 * b.hh + (type === "MUX" ? 8 : 6);
  return `<svg class="pal-ico" viewBox="${-w / 2} ${-h / 2} ${w} ${h}" aria-hidden="true"><g class="comp">${compSymbol(c)}</g></svg>`;
}

// ---- evaluation for "Try it" (the circuit at one input event, no spikes or delays)
function topoOrder(circ) {
  const byId = Object.fromEntries(circ.components.map((c) => [c.id, c]));
  const deps = {};
  circ.components.forEach((c) => { if (!FLIPFLOPS.includes(c.type)) deps[c.id] = new Set(); });
  circ.wires.forEach((w) => {
    const src = byId[w.from[0]], dst = byId[w.to[0]];
    if (src && dst && deps[dst.id] && !FLIPFLOPS.includes(src.type)) deps[dst.id].add(src.id);
  });
  const order = [], state = {};
  const visit = (n) => {
    if (state[n] === 2) return true;
    if (state[n] === 1) return false;
    state[n] = 1;
    for (const m of deps[n]) if (!visit(m)) return false;
    state[n] = 2; order.push(n); return true;
  };
  for (const n of Object.keys(deps)) if (!visit(n)) return null;
  return order;
}
function evaluateCircuit(circ, on, ffState) {
  const order = topoOrder(circ);
  if (!order) return null;
  const byId = Object.fromEntries(circ.components.map((c) => [c.id, c]));
  const drv = {};
  circ.wires.forEach((w) => { const k = w.to.join(":"); if (!(k in drv)) drv[k] = w.from.join(":"); });
  const v = {};
  circ.components.forEach((c) => {
    if (FLIPFLOPS.includes(c.type)) { const q = !!(c.id in ffState ? ffState[c.id] : c.init); v[c.id + ":q"] = q; v[c.id + ":qn"] = !q; }
  });
  const get = (id, p) => { const s = drv[id + ":" + p]; return s ? !!v[s] : false; };
  for (const id of order) {
    const c = byId[id], t = c.type;
    if (t === "INPUT") v[id + ":q"] = on.has(c.label);
    else if (t === "CONST0" || t === "CONST1") v[id + ":q"] = t === "CONST1";
    else if (t === "OUTPUT") v[id + ":a"] = get(id, "a");
    else if (t === "BUF") v[id + ":y"] = get(id, "a");
    else if (t === "NOT") v[id + ":y"] = !get(id, "a");
    else if (t === "MUX") v[id + ":y"] = get(id, "s") ? get(id, "b") : get(id, "a");
    else {
      const xs = compPorts(c).inputs.map((q) => get(id, q.p)), k = xs.filter(Boolean).length;
      v[id + ":y"] = { AND: k === xs.length, OR: k > 0, NAND: k < xs.length, NOR: k === 0, XOR: k % 2 === 1, XNOR: k % 2 === 0 }[t];
    }
  }
  circ.components.forEach((c) => { if (FLIPFLOPS.includes(c.type)) compPorts(c).inputs.forEach((q) => (v[c.id + ":" + q.p] = get(c.id, q.p))); });
  return v;
}
function nextFFState(circ, v, ffState) {
  const out = {};
  circ.components.forEach((c) => {
    if (!FLIPFLOPS.includes(c.type)) return;
    let q = !!(c.id in ffState ? ffState[c.id] : c.init);
    const g = (p) => !!v[c.id + ":" + p];
    if (c.type === "SR") q = g("s") ? true : g("r") ? false : q;
    else if (c.type === "D") q = g("c") ? g("d") : q;
    else if (c.type === "T") q = g("t") ? !q : q;
    else if (c.type === "JK" && g("c")) q = (g("j") && !q) || (!g("k") && q);
    out[c.id] = q;
  });
  return out;
}
