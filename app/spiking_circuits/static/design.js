/* Design tab: graphical editor of the digital circuit (palette, canvas, inspector,
 * live check, truth table and "Try it"). */
"use strict";

const GRID = 20;
let designVp = null;
let sel = { comps: new Set(), wire: null };
let tool = null;                       // component type to place, or null
let snap = true;
let clip = null, pasteN = 0;
let tryOn = false, tryInputs = new Set(), tryState = {}, tryValues = null;
let lastNudge = 0;
const circ = () => project.circuit;
const compById = (id) => circ().components.find((c) => c.id === id);
const wireById = (id) => circ().wires.find((w) => w.id === id);
const snapTo = (v) => Math.round(v / GRID) * GRID;
function newId(prefix, list) { let k = 1; while (list.some((x) => x.id === prefix + k)) k++; return prefix + k; }
function defaultLabel(type) {
  const used = new Set(circ().components.map((c) => c.label));
  if (type === "INPUT") { for (const L of "ABCDEFGHIJKLMNOPRSTUVWZ") if (!used.has(L)) return L; let k = 1; while (used.has("X" + k)) k++; return "X" + k; }
  if (type.startsWith("CONST")) return "";
  const pre = type === "OUTPUT" ? "Y" : FLIPFLOPS.includes(type) ? "FF" : type === "MUX" ? "MUX" : type;
  let k = type === "OUTPUT" ? 0 : 1; while (used.has(pre + k)) k++; return pre + k;
}

// ------------------------------------------------------------------ geometry of the wires
function wirePoints(w) {
  const a = compById(w.from[0]), b = compById(w.to[0]);
  if (!a || !b) return null;
  const p = portAbs(a, w.from[1]), q = portAbs(b, w.to[1]);
  if (!p || !q) return null;
  if (Array.isArray(w.route)) {                          // route of Arrange (or dragged after it)
    const r = w.route, f = r[0], l = r[r.length - 1];
    const ok = !r.length ? Math.abs(p.y - q.y) < 0.5 && q.dir !== "b"
      : Math.abs(f.y - p.y) < 0.5 && (Math.abs(l.y - q.y) < 0.5 || Math.abs(l.x - q.x) < 0.5);
    if (ok) return [p, ...r.map((v) => ({ x: v.x, y: v.y })), q];
  }
  const lo = Math.max(a.y + compBox(a).hh, b.y + compBox(b).hh) + 24;
  if (q.dir === "b") {                                   // select input of a multiplexer, from below
    const by = q.y + 14;
    if (q.x - 10 > p.x) { const mx = w.mx ?? Math.min(p.x + 16, q.x - 10); return [p, { x: mx, y: p.y }, { x: mx, y: by }, { x: q.x, y: by }, q]; }
    const yy = Math.max(by, lo);
    return [p, { x: p.x + 14, y: p.y }, { x: p.x + 14, y: yy }, { x: q.x, y: yy }, q];
  }
  if (q.x - 20 >= p.x) {
    let mx = w.mx ?? (p.x + q.x) / 2;
    mx = Math.max(p.x + 8, Math.min(q.x - 8, mx));
    if (Math.abs(p.y - q.y) < 0.5) return [p, q];
    return [p, { x: mx, y: p.y }, { x: mx, y: q.y }, q];
  }
  const yy = w.my ?? lo;                                 // backwards: around, below the components
  return [p, { x: p.x + 14, y: p.y }, { x: p.x + 14, y: yy }, { x: q.x - 14, y: yy }, { x: q.x - 14, y: q.y }, q];
}
function pathOf(pts, r = 5) {
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1], c = pts[i], n = pts[i + 1];
    if (!n) { d += ` L${c.x},${c.y}`; break; }
    const l1 = Math.hypot(c.x - p.x, c.y - p.y), l2 = Math.hypot(n.x - c.x, n.y - c.y);
    const k = Math.min(r, l1 / 2, l2 / 2);
    if (k < 0.5) { d += ` L${c.x},${c.y}`; continue; }
    const a = { x: c.x - (c.x - p.x) / l1 * k, y: c.y - (c.y - p.y) / l1 * k }, b = { x: c.x + (n.x - c.x) / l2 * k, y: c.y + (n.y - c.y) / l2 * k };
    d += ` L${a.x},${a.y} Q${c.x},${c.y} ${b.x},${b.y}`;
  }
  return d;
}

// ------------------------------------------------------------------ rendering
function renderDesign() {
  if (!project) return;
  const C = circ();
  tryValues = tryOn ? evaluateCircuit(C, tryInputs, tryState) : null;
  const val = (k) => (tryValues ? (tryValues[k] ? " v1" : " v0") : "");
  // wires, with a dot where an output feeds several inputs
  const nets = {};
  const html = C.wires.map((w) => {
    const pts = wirePoints(w); if (!pts) return "";
    (nets[w.from.join(":")] = nets[w.from.join(":")] || []).push(pts);
    const d = pathOf(pts);
    return `<g class="wire${sel.wire === w.id ? " sel" : ""}${val(w.from.join(":"))}" data-w="${w.id}"><path class="hit" d="${d}"/><path class="line" d="${d}"/></g>`;
  }).join("");
  const dots = Object.entries(nets).filter(([, P]) => P.length > 1).flatMap(([k, P]) =>
    junctionDots(P).map((p) => `<circle class="jdot${val(k)}" cx="${p.x}" cy="${p.y}" r="3"/>`));
  $("#wires").innerHTML = html + dots.join("");
  const connected = new Set(C.wires.flatMap((w) => [w.from.join(":"), w.to.join(":")]));
  $("#comps").innerHTML = C.components.map((c) => {
    const ps = compPorts(c), b = compBox(c);
    const ports = ps.inputs.map((q) => ({ ...q, io: "in" })).concat(ps.outputs.map((q) => ({ ...q, io: "out" }))).map((q) =>
      `<circle class="port ${q.io}${connected.has(c.id + ":" + q.p) ? " on" : ""}" cx="${q.x}" cy="${q.y}" r="2.6"/>` +
      `<circle class="port-hit" data-port="${q.p}" data-io="${q.io}" cx="${q.x}" cy="${q.y}" r="8"><title>${esc(portTitle(c, q.p))}</title></circle>`).join("");
    let extra = "";
    if (tryValues) {
      if (c.type === "INPUT") extra = `<text class="tv${tryValues[c.id + ":q"] ? " one" : ""}" x="-44" y="4.5" text-anchor="end">${tryValues[c.id + ":q"] ? 1 : 0}</text>`;
      if (c.type === "OUTPUT") extra = `<text class="tv${tryValues[c.id + ":a"] ? " one" : ""}" x="40" y="4.5">${tryValues[c.id + ":a"] ? 1 : 0}</text>`;
      if (FLIPFLOPS.includes(c.type)) extra = `<text class="tv${tryValues[c.id + ":q"] ? " one" : ""}" x="0" y="-38" text-anchor="middle">Q = ${tryValues[c.id + ":q"] ? 1 : 0}</text>`;
    }
    const showLbl = !["INPUT", "OUTPUT", "CONST0", "CONST1"].includes(c.type) && c.label && !(tryValues && FLIPFLOPS.includes(c.type));
    const lbl = showLbl ? `<text class="clabel" x="0" y="${-b.hh - 7}">${esc(c.label)}</text>` : "";
    const init = FLIPFLOPS.includes(c.type) && c.init && !tryValues ? `<text class="clabel init" x="0" y="${b.hh + 15}">starts at 1</text>` : "";
    const cls = ["comp", sel.comps.has(c.id) ? "sel" : "", c.type === "INPUT" && tryValues ? (tryValues[c.id + ":q"] ? "on" : "off") : "", tryOn && c.type === "INPUT" ? "toggle" : ""].join(" ");
    return `<g class="${cls}" data-id="${c.id}" transform="translate(${c.x},${c.y})">
      <rect class="sel-box" x="${-b.hw - 6}" y="${-b.hh - 6}" width="${2 * b.hw + 12}" height="${2 * b.hh + 12}" rx="6"/>
      ${compSymbol(c)}${lbl}${init}${extra}${ports}</g>`;
  }).join("");
  $("#canvas").classList.toggle("placing", !!tool);
  $("#canvas").classList.toggle("trying", tryOn);
}
function portTitle(c, p) {
  const names = { a: "input", b: "input", y: "output", q: "output Q", qn: "output Q̄ (NOT Q)", s: c.type === "MUX" ? "select S" : "set S",
    r: "reset R", d: "data D", c: "clock C", t: "toggle T", j: "J", k: "K" };
  return `${c.label || TYPE_NAME[c.type]}: ${/^i\d+$/.test(p) ? "input " + (+p.slice(1) + 1) : names[p] || p}`;
}

// ------------------------------------------------------------------ editing
function addComponent(type, x, y) {
  pushUndo();
  const c = { id: newId("c", circ().components), type, label: defaultLabel(type), x: snap ? snapTo(x) : x, y: snap ? snapTo(y) : y };
  if (GATES.includes(type)) c.n = 2;
  if (FLIPFLOPS.includes(type)) c.init = 0;
  circ().components.push(c);
  sel = { comps: new Set([c.id]), wire: null };
  changed("circuit"); renderInspector();
  return c;
}
function addWire(from, to) {
  // an input takes a single wire: a new one replaces the old one
  const old = circ().wires.find((w) => w.to[0] === to[0] && w.to[1] === to[1]);
  if (old && old.from[0] === from[0] && old.from[1] === from[1]) return;
  pushUndo();
  if (old) circ().wires = circ().wires.filter((w) => w !== old);
  const w = { id: newId("w", circ().wires), from, to };
  circ().wires.push(w);
  sel = { comps: new Set(), wire: w.id };
  changed("circuit"); renderInspector();
}
function deleteSelection() {
  if (!sel.comps.size && !sel.wire) return;
  pushUndo();
  const C = circ();
  C.components = C.components.filter((c) => !sel.comps.has(c.id));
  C.wires = C.wires.filter((w) => w.id !== sel.wire && !sel.comps.has(w.from[0]) && !sel.comps.has(w.to[0]));
  sel = { comps: new Set(), wire: null };
  changed("circuit"); renderInspector();
}
function setInputs(c, n) {
  n = Math.max(2, Math.min(8, n));
  if (!GATES.includes(c.type) || n === (c.n || 2)) return false;
  c.n = n;
  circ().wires = circ().wires.filter((w) => !(w.to[0] === c.id && /^i\d+$/.test(w.to[1]) && +w.to[1].slice(1) >= n));
  return true;
}
function copySelection() {
  if (!sel.comps.size) return false;
  const ids = sel.comps;
  clip = { comps: circ().components.filter((c) => ids.has(c.id)).map((c) => ({ ...c })),
           wires: circ().wires.filter((w) => ids.has(w.from[0]) && ids.has(w.to[0])).map((w) => ({ ...w })) };
  pasteN = 0; return true;
}
function pasteClipboard() {
  if (!clip) return;
  pushUndo();
  pasteN++;
  const map = {}, C = circ();
  for (const c of clip.comps) {
    const n = { ...c, id: newId("c", C.components), x: c.x + 40 * pasteN, y: c.y + 40 * pasteN };
    if (c.type === "INPUT" || c.type === "OUTPUT" || C.components.some((x) => x.label === c.label && c.label)) n.label = defaultLabel(c.type);
    map[c.id] = n.id; C.components.push(n);
  }
  for (const w of clip.wires) C.wires.push({ ...w, id: newId("w", C.wires), from: [map[w.from[0]], w.from[1]], to: [map[w.to[0]], w.to[1]], mx: undefined, my: undefined,
    route: Array.isArray(w.route) ? w.route.map((r) => ({ x: r.x + 40 * pasteN, y: r.y + 40 * pasteN })) : undefined });
  sel = { comps: new Set(Object.values(map)), wire: null };
  changed("circuit"); renderInspector();
}
function moveComps(ids, dx, dy) {
  for (const c of circ().components) if (ids.has(c.id)) { c.x += dx; c.y += dy; }
  for (const w of circ().wires) {
    const a = ids.has(w.from[0]), b = ids.has(w.to[0]);
    if (a && b) {
      if (w.mx !== undefined) w.mx += dx; if (w.my !== undefined) w.my += dy;
      if (Array.isArray(w.route)) w.route.forEach((r) => { r.x += dx; r.y += dy; });
    } else if (a || b) { delete w.mx; delete w.my; delete w.route; }
  }
}
function nudge(dx, dy) {
  if (!sel.comps.size) return;
  if (Date.now() - lastNudge > 800) pushUndo();
  lastNudge = Date.now();
  moveComps(sel.comps, dx, dy); changed("layout");
}
function setSnap(on) { snap = on; $("#btnGrid").classList.toggle("on", on); $("#canvas").classList.toggle("nogrid", !on); store("sc_grid", on); }
function setTool(t) {
  tool = t;
  $$("#palette .pal-item").forEach((b) => b.classList.toggle("active", b.dataset.type === t));
  $("#overlay").innerHTML = "";
  setHint();
  renderDesign();
}
function setHint() {
  $("#canvasHint").textContent = tool ? `Click the canvas to place ${TYPE_NAME[tool]} (Shift: place several) · Esc: done`
    : tryOn ? "Click an input to switch it between 0 and 1 · Input event: the flip-flops take their new state"
    : "Click a component on the left, then click the canvas · Drag from a port to another: new wire · Drag the background: select · Space + drag or right drag: move";
}
function contentBox() {
  const C = circ().components;
  if (!C.length) return null;
  return C.reduce((b, c) => { const s = compBox(c); return { x0: Math.min(b.x0, c.x - s.hw), y0: Math.min(b.y0, c.y - s.hh - 20), x1: Math.max(b.x1, c.x + s.hw), y1: Math.max(b.y1, c.y + s.hh + 20) }; },
    { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
}
function fitDesign() {
  const b = contentBox(); if (!b) return;
  circ().wires.forEach((w) => (Array.isArray(w.route) ? w.route : []).forEach((r) => {
    b.x0 = Math.min(b.x0, r.x); b.x1 = Math.max(b.x1, r.x); b.y0 = Math.min(b.y0, r.y - 10); b.y1 = Math.max(b.y1, r.y + 10);
  }));
  designVp.fit(b, 50, 1.4);
}

// ------------------------------------------------------------------ try it
function setTry(on) {
  tryOn = on; $("#btnValues").classList.toggle("on", on); $("#tryBar").hidden = !on;
  if (on) tryState = {};
  setHint(); renderDesign(); updateTryNote();
}
function updateTryNote() {
  if (!tryOn) return;
  const none = !tryInputs.size;
  $("#tryNote").textContent = none ? "No input spikes: in the network nothing is computed until an input spikes." : "";
}
function tryEvent() {
  const v = evaluateCircuit(circ(), tryInputs, tryState);
  if (!v) return toast("The circuit has a combinational loop");
  if (!tryInputs.size) return toast("An input event needs at least one input at 1");
  tryState = nextFFState(circ(), v, tryState);
  renderDesign(); toast("Input event processed");
}

// ------------------------------------------------------------------ canvas interaction
let drag = null, wiring = null, band = null, wdrag = null;
function svgPoint(e) { return designVp.toWorld(e.clientX, e.clientY); }
function portUnder(e, want) {
  const p = svgPoint(e);
  let best = null, bd = 14;
  for (const c of circ().components) {
    const ps = compPorts(c);
    for (const q of (want === "in" ? ps.inputs : want === "out" ? ps.outputs : ps.inputs.concat(ps.outputs))) {
      const d = Math.hypot(c.x + q.x - p.x, c.y + q.y - p.y);
      if (d < bd) { bd = d; best = { c, p: q.p, io: ps.outputs.includes(q) ? "out" : "in", x: c.x + q.x, y: c.y + q.y }; }
    }
  }
  return best;
}
function initDesign() {
  const svgEl = $("#canvas");
  designVp = createViewport(svgEl, $("#viewport"), { grid: GRID });
  designVp.apply();
  mountZoomBar($("#designZoom"), designVp, fitDesign);
  // palette
  $("#palette").innerHTML = `<div class="pal-title">Components</div>` + CATALOGUE.map((g) => `<div class="pal-group">${esc(g.group)}</div><div class="pal-grid">` +
    g.items.map((i) => `<button class="pal-item" draggable="true" data-type="${i.type}" title="${esc(i.name)}: ${esc(i.desc)}">${paletteIcon(i.type)}<span>${esc(i.name)}</span></button>`).join("") + `</div>`).join("");
  $("#palette").addEventListener("click", (e) => { const b = e.target.closest(".pal-item"); if (b) setTool(tool === b.dataset.type ? null : b.dataset.type); });
  $("#palette").addEventListener("dragstart", (e) => { const b = e.target.closest(".pal-item"); if (b) { e.dataTransfer.setData("text/x-component", b.dataset.type); e.dataTransfer.effectAllowed = "copy"; } });
  svgEl.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("text/x-component")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
  svgEl.addEventListener("drop", (e) => {
    const t = e.dataTransfer.getData("text/x-component"); if (!t) return;
    e.preventDefault(); const p = svgPoint(e); addComponent(t, p.x, p.y); svgEl.focus();
  });

  svgEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    svgEl.focus();
    const p = svgPoint(e);
    if (tool) {
      addComponent(tool, p.x, p.y);
      if (!e.shiftKey) setTool(null);
      return;
    }
    const hit = e.target.closest(".port-hit");
    const g = e.target.closest(".comp");
    if (hit && g && !tryOn) {
      const c = compById(g.dataset.id);
      const q = portAbs(c, hit.dataset.port);
      wiring = { from: { c, p: hit.dataset.port, io: hit.dataset.io }, x: q.x, y: q.y };
      svgEl.setPointerCapture(e.pointerId);
      return;
    }
    if (g) {
      const id = g.dataset.id, c = compById(id);
      if (tryOn && c.type === "INPUT") {
        tryInputs.has(c.label) ? tryInputs.delete(c.label) : tryInputs.add(c.label);
        renderDesign(); updateTryNote(); return;
      }
      const add = e.shiftKey || e.ctrlKey || e.metaKey;
      if (add) { sel.comps.has(id) ? sel.comps.delete(id) : sel.comps.add(id); sel.wire = null; }
      else if (!sel.comps.has(id)) sel = { comps: new Set([id]), wire: null };
      drag = { p0: p, last: { x: 0, y: 0 }, moved: false, ids: new Set(sel.comps), orig: Object.fromEntries(circ().components.filter((x) => sel.comps.has(x.id)).map((x) => [x.id, [x.x, x.y]])) };
      svgEl.setPointerCapture(e.pointerId);
      renderDesign(); renderInspector();
      return;
    }
    const wg = e.target.closest(".wire");
    if (wg) {
      const w = wireById(wg.dataset.w);
      sel = { comps: new Set(), wire: w.id };
      const pts = wirePoints(w);
      // drag the vertical part of a forward wire (or the bottom part of a backward one);
      // a routed wire (Arrange): the inner segment under the pointer, with the wires of the
      // same output that share it
      if (Array.isArray(w.route) && pts.length > 3) {
        let bi = -1, bd = Infinity;
        for (let i = 1; i + 2 < pts.length; i++) {
          const a = pts[i], b = pts[i + 1];
          const d = Math.abs(a.x - b.x) < 0.5 ? (Math.abs(p.x - a.x) + Math.max(0, Math.min(a.y, b.y) - p.y, p.y - Math.max(a.y, b.y)))
            : (Math.abs(p.y - a.y) + Math.max(0, Math.min(a.x, b.x) - p.x, p.x - Math.max(a.x, b.x)));
          if (d < bd) { bd = d; bi = i; }
        }
        if (bi > 0) {
          const a = pts[bi], b = pts[bi + 1], vert = Math.abs(a.x - b.x) < 0.5;
          wdrag = { w, axis: vert ? "x" : "y", route: true, cur: vert ? a.x : a.y,
                    lo: vert ? Math.min(a.y, b.y) : Math.min(a.x, b.x), hi: vert ? Math.max(a.y, b.y) : Math.max(a.x, b.x),
                    snapshot: snapshot(), moved: false };
        }
      } else if (pts.length === 4) wdrag = { w, axis: "x", snapshot: snapshot(), moved: false };
      else if (pts.length === 6) wdrag = { w, axis: "y", snapshot: snapshot(), moved: false };
      if (wdrag) svgEl.setPointerCapture(e.pointerId);
      renderDesign(); renderInspector();
      return;
    }
    const add = e.shiftKey || e.ctrlKey || e.metaKey;
    band = { x0: p.x, y0: p.y, add, base: add ? new Set(sel.comps) : new Set(), moved: false };
    svgEl.setPointerCapture(e.pointerId);
  });
  svgEl.addEventListener("pointermove", (e) => {
    const p = svgPoint(e);
    if (tool) {
      const c = { type: tool, n: 2, label: defaultLabel(tool), x: snap ? snapTo(p.x) : p.x, y: snap ? snapTo(p.y) : p.y };
      $("#overlay").innerHTML = `<g class="comp ghost-comp" transform="translate(${c.x},${c.y})">${compSymbol(c)}</g>`;
      return;
    }
    if (wiring) {
      const tgt = portUnder(e, wiring.from.io === "out" ? "in" : "out");
      const end = tgt ? { x: tgt.x, y: tgt.y } : p;
      const [a, b] = wiring.from.io === "out" ? [{ x: wiring.x, y: wiring.y }, end] : [end, { x: wiring.x, y: wiring.y }];
      const mx = (a.x + b.x) / 2;
      $("#overlay").innerHTML = `<path class="ghost-wire${tgt ? " ok" : ""}" d="M${a.x},${a.y} H${mx} V${b.y} H${b.x}"/>` +
        (tgt ? `<circle class="port-target" cx="${tgt.x}" cy="${tgt.y}" r="6"/>` : "");
      return;
    }
    if (drag) {
      let dx = p.x - drag.p0.x, dy = p.y - drag.p0.y;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      if (!drag.moved) { pushUndo(); drag.moved = true; }
      if (snap && !e.altKey) {
        const first = circ().components.find((c) => drag.ids.has(c.id));
        const [ox, oy] = drag.orig[first.id];
        dx = snapTo(ox + dx) - ox; dy = snapTo(oy + dy) - oy;
      }
      moveComps(drag.ids, dx - drag.last.x, dy - drag.last.y);
      drag.last = { x: dx, y: dy };
      renderDesign();
      return;
    }
    if (wdrag) {
      if (!wdrag.moved) { undoStack.push(wdrag.snapshot); redoStack = []; wdrag.moved = true; }
      const v = snap && !e.altKey ? snapTo(wdrag.axis === "x" ? p.x : p.y) : (wdrag.axis === "x" ? p.x : p.y);
      if (wdrag.route) {
        const ax = wdrag.axis, ox = ax === "x" ? "y" : "x", old = wdrag.cur;
        circ().wires.filter((o) => o.from[0] === wdrag.w.from[0] && o.from[1] === wdrag.w.from[1] && Array.isArray(o.route))
          .forEach((o) => o.route.forEach((r) => { if (Math.abs(r[ax] - old) < 0.5 && (o === wdrag.w ? r[ox] >= wdrag.lo - 0.5 && r[ox] <= wdrag.hi + 0.5 : ax === "x" || (r[ox] >= wdrag.lo - 0.5 && r[ox] <= wdrag.hi + 0.5))) r[ax] = v; }));
        wdrag.cur = v;
      } else if (wdrag.axis === "x") wdrag.w.mx = v; else wdrag.w.my = v;
      renderDesign();
      return;
    }
    if (band) {
      band.moved = true;
      const x0 = Math.min(band.x0, p.x), y0 = Math.min(band.y0, p.y), x1 = Math.max(band.x0, p.x), y1 = Math.max(band.y0, p.y);
      Object.assign($("#band").style, { display: "" });
      ["x", "y", "width", "height"].forEach((k, i) => $("#band").setAttribute(k, [x0, y0, x1 - x0, y1 - y0][i]));
      const inside = circ().components.filter((c) => c.x >= x0 && c.x <= x1 && c.y >= y0 && c.y <= y1).map((c) => c.id);
      sel = { comps: new Set([...band.base, ...inside]), wire: null };
      renderDesign();
    }
  });
  const end = (e) => {
    if (wiring) {
      const tgt = portUnder(e, wiring.from.io === "out" ? "in" : "out");
      $("#overlay").innerHTML = "";
      if (tgt && tgt.c.id !== wiring.from.c.id) {
        const f = wiring.from;
        if (f.io === "out") addWire([f.c.id, f.p], [tgt.c.id, tgt.p]); else addWire([tgt.c.id, tgt.p], [f.c.id, f.p]);
      }
      wiring = null; return;
    }
    if (drag) { const m = drag.moved; drag = null; if (m) changed("layout"); return; }
    if (wdrag) { const m = wdrag.moved; wdrag = null; if (m) changed("layout"); return; }
    if (band) {
      if (!band.moved && !band.add) sel = { comps: new Set(), wire: null };
      band = null; $("#band").style.display = "none";
      renderDesign(); renderInspector();
    }
  };
  svgEl.addEventListener("pointerup", end);
  svgEl.addEventListener("pointercancel", end);
  svgEl.addEventListener("pointerleave", () => { if (tool) $("#overlay").innerHTML = ""; });
  svgEl.addEventListener("dblclick", (e) => {
    const g = e.target.closest(".comp"); if (!g || tryOn) return;
    sel = { comps: new Set([g.dataset.id]), wire: null }; renderDesign(); renderInspector();
    const f = $("#insLabel"); if (f) { f.focus(); f.select(); }
  });
  document.addEventListener("keydown", (e) => {
    if (!$("#tab-design").classList.contains("active")) return;
    if (!$("#fileModal").hidden || !$("#codeModal").hidden || !$("#optModal").hidden) return;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (e.key === "Escape") { if (tool) setTool(null); else { sel = { comps: new Set(), wire: null }; renderDesign(); renderInspector(); } }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelection(); }
    else if (mod && k === "a") { e.preventDefault(); sel = { comps: new Set(circ().components.map((c) => c.id)), wire: null }; renderDesign(); renderInspector(); }
    else if (mod && k === "c") { if (copySelection()) toast("Copied"); }
    else if (mod && k === "x") { if (copySelection()) deleteSelection(); }
    else if (mod && k === "v") { e.preventDefault(); pasteClipboard(); }
    else if (mod && k === "d") { e.preventDefault(); if (copySelection()) pasteClipboard(); }
    else if (mod && e.shiftKey && k === "h") { e.preventDefault(); fitDesign(); }
    else if (e.key.startsWith("Arrow") && sel.comps.size) {
      e.preventDefault();
      const s = e.shiftKey ? GRID : 1;
      nudge(e.key === "ArrowLeft" ? -s : e.key === "ArrowRight" ? s : 0, e.key === "ArrowUp" ? -s : e.key === "ArrowDown" ? s : 0);
    } else if ((e.key === "+" || e.key === "-") && !mod) {
      const gs = circ().components.filter((c) => sel.comps.has(c.id) && GATES.includes(c.type));
      if (!gs.length) return;
      pushUndo();
      let any = false;
      gs.forEach((c) => (any = setInputs(c, (c.n || 2) + (e.key === "+" ? 1 : -1)) || any));
      if (any) { changed("circuit"); renderInspector(); } else undoStack.pop();
    }
  });
  $("#btnGrid").addEventListener("click", () => setSnap(!snap));
  $("#btnArrange").addEventListener("click", () => arrangeDesign());
  $("#btnDelete").addEventListener("click", deleteSelection);
  $("#btnValues").addEventListener("click", () => setTry(!tryOn));
  $("#btnEvent").addEventListener("click", tryEvent);
  $("#btnTryReset").addEventListener("click", () => { tryInputs = new Set(); tryState = {}; renderDesign(); updateTryNote(); });
  setSnap(load("sc_grid") !== false);
}

// ------------------------------------------------------------------ inspector
function renderInspector() {
  const el = $("#inspector");
  if (sel.wire && wireById(sel.wire)) return wireInspector(el, wireById(sel.wire));
  const cs = circ().components.filter((c) => sel.comps.has(c.id));
  if (cs.length === 1) return compInspector(el, cs[0]);
  if (cs.length > 1) {
    el.innerHTML = `<div class="card"><div class="inspector-head"><h3>${cs.length} components selected</h3></div>
      <p class="note">Drag them together, copy them (Ctrl + C), duplicate them (Ctrl + D) or delete them.</p>
      <div class="btn-row"><button class="btn danger" id="insDel">Delete</button></div></div>`;
    $("#insDel").onclick = deleteSelection;
    return;
  }
  el.innerHTML = `<div class="card"><h3>Circuit</h3>
    <label class="field">Name <input id="insName" value="${esc(project.name || "")}" spellcheck="false"></label>
    <label class="field">Description <textarea id="insDesc" rows="2" placeholder="What the circuit does">${esc(project.description || "")}</textarea></label></div>`;
  const name = $("#insName"), desc = $("#insDesc");
  let pushed = false;
  const edit = (f) => () => { if (!pushed) { pushUndo(); pushed = true; } f(); changed("meta"); };
  name.addEventListener("input", edit(() => (project.name = name.value)));
  desc.addEventListener("input", edit(() => (project.description = desc.value)));
}
function compInspector(el, c) {
  const isGate = GATES.includes(c.type), isFF = FLIPFLOPS.includes(c.type);
  const kinds = isGate ? GATES : c.type === "NOT" || c.type === "BUF" ? ["NOT", "BUF"] : isFF ? FLIPFLOPS : c.type.startsWith("CONST") ? ["CONST0", "CONST1"] : [c.type];
  const named = !c.type.startsWith("CONST");
  el.innerHTML = `<div class="card"><div class="inspector-head"><h3>${esc(TYPE_NAME[c.type])}</h3><span class="muted small">${esc(c.id)}</span></div>
    ${named ? `<label class="field">${c.type === "INPUT" || c.type === "OUTPUT" ? "Name of the signal" : "Name"} <input id="insLabel" value="${esc(c.label || "")}" spellcheck="false"></label>` : ""}
    ${kinds.length > 1 ? `<label class="field">Type <select id="insType">${kinds.map((k) => `<option value="${k}"${k === c.type ? " selected" : ""}>${esc(TYPE_NAME[k])}</option>`).join("")}</select></label>` : ""}
    ${isGate ? `<label class="field">Number of inputs <input id="insN" type="number" min="2" max="8" value="${c.n || 2}"></label>` : ""}
    ${isFF ? `<label class="toggle-row"><input type="checkbox" id="insInit"${c.init ? " checked" : ""}><span><b>Starts at 1</b> The initialisation spike sets it at the start.</span></label>` : ""}
    <p class="note">${esc(CATALOGUE.flatMap((g) => g.items).find((i) => i.type === c.type).desc)}.${c.type === "INPUT" ? " Its spikes are generated in Simulate." : ""}</p>
    <div class="btn-row"><button class="btn danger" id="insDel">Delete</button></div></div>`;
  $("#insDel").onclick = deleteSelection;
  let pushed = false;
  const once = () => { if (!pushed) { pushUndo(); pushed = true; } };
  const lab = $("#insLabel");
  if (lab) lab.addEventListener("input", () => { once(); c.label = lab.value.trim(); changed("circuit"); });
  const ty = $("#insType");
  if (ty) ty.addEventListener("change", () => {
    pushUndo();
    const old = c.type; c.type = ty.value;
    if (FLIPFLOPS.includes(old)) {          // keep the wires whose ports still exist
      const ok = new Set(compPorts(c).inputs.map((q) => q.p).concat(compPorts(c).outputs.map((q) => q.p)));
      circ().wires = circ().wires.filter((w) => !((w.to[0] === c.id && !ok.has(w.to[1])) || (w.from[0] === c.id && !ok.has(w.from[1]))));
    }
    changed("circuit"); renderInspector();
  });
  const n = $("#insN");
  if (n) n.addEventListener("change", () => { pushUndo(); if (setInputs(c, +n.value)) changed("circuit"); else undoStack.pop(); renderInspector(); });
  const init = $("#insInit");
  if (init) init.addEventListener("change", () => { pushUndo(); c.init = init.checked ? 1 : 0; changed("circuit"); });
}
function wireInspector(el, w) {
  const a = compById(w.from[0]), b = compById(w.to[0]);
  el.innerHTML = `<div class="card"><div class="inspector-head"><h3>Wire</h3></div>
    <p class="note">From ${esc(portTitle(a, w.from[1]))}<br>to ${esc(portTitle(b, w.to[1]))}.</p>
    <p class="note">Drag its vertical part (or the lower part of a wire that goes backwards) to move it.</p>
    <div class="btn-row"><button class="btn" id="insRoute"${w.mx === undefined && w.my === undefined && w.route === undefined ? " disabled" : ""}>Automatic route</button><button class="btn danger" id="insDel">Delete</button></div></div>`;
  $("#insDel").onclick = deleteSelection;
  $("#insRoute").onclick = () => { pushUndo(); delete w.mx; delete w.my; delete w.route; changed("layout"); renderInspector(); };
}

// ------------------------------------------------------------------ live check (server)
let checkTimer = null, lastCheck = null;
function scheduleCheck() { clearTimeout(checkTimer); checkTimer = setTimeout(runCheck, 250); }
async function runCheck() {
  const r = await api("/api/check", { project });
  lastCheck = r;
  const C = circ(), n = (t) => C.components.filter((c) => t(c.type)).length;
  const kv = [["Inputs", n((t) => t === "INPUT")], ["Outputs", n((t) => t === "OUTPUT")],
    ["Gates", n((t) => GATES.includes(t) || t === "NOT" || t === "BUF" || t === "MUX")], ["Flip-flops", n((t) => FLIPFLOPS.includes(t))], ["Wires", C.wires.length]];
  let html = `<dl class="kv counts">${kv.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  if (r.network) {
    const c = r.network.counts;
    html += `<div class="sub-title">Spiking network</div><dl class="kv counts"><dt>Neurons</dt><dd>${c.neurons}</dd><dt>Synapses</dt><dd>${c.synapses} <span class="muted small">(${c.excitatory} exc., ${c.inhibitory} inh.)</span></dd>
      <dt>Min. spacing</dt><dd>${r.network.min_gap} step${r.network.min_gap === 1 ? "" : "s"}</dd></dl>
      <p class="note">${r.network.min_gap === 1 ? "Input events may come on consecutive time steps." : `Input events at least ${r.network.min_gap} steps apart: a flip-flop must store its new state before the next event reads it.`}${r.network.uses_op ? " It uses the event signal OP (alternative OR gate of the inputs) for its NOT gates." : ""}</p>`;
  }
  $("#circSummary").innerHTML = html;
  $("#messages").innerHTML = (r.errors || []).map((m) => `<div class="msg err">${esc(m)}</div>`).join("")
    + (r.warnings || []).map((m) => `<div class="msg warn">${esc(m)}</div>`).join("")
    + (r.notes || []).map((m) => `<div class="msg info">${esc(m)}</div>`).join("");
  const tt = r.truth;
  $("#truthCard").hidden = !tt;
  if (tt) {
    $("#truthTable").innerHTML = `<div class="tbl-wrap"><table class="tbl truth"><thead><tr>${tt.inputs.map((x) => `<th>${esc(x)}</th>`).join("")}<th class="tsep"></th>${tt.outputs.map((x) => `<th>${esc(x)}</th>`).join("")}</tr></thead><tbody>
      ${tt.rows.map((row) => `<tr class="${row.event ? "" : "noev"}" title="${row.event ? "" : "No input spikes: not evaluated by the network"}">${row.inputs.map((v) => `<td>${v}</td>`).join("")}<td class="tsep"></td>${row.outputs.map((v) => `<td class="${v ? "one" : ""}">${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
      <p class="note">The first row (no input spikes) is never evaluated by the network.</p>`;
  }
}
