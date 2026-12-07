/* Arrange of the Design tab: a layered drawing of the circuit (Sugiyama style).
 *
 * 1. Layers: inputs (and constants) on the left, outputs on the right, every other
 *    component one layer after the last one that feeds it, then moved right next to the
 *    first one it feeds. Feedback wires (through flip-flops) are left out of this order.
 * 2. Long wires get a placeholder in each layer they cross, so that they run between the
 *    components and never across them.
 * 3. Order inside each layer: barycentre sweeps with transpositions (fewer crossings).
 * 4. Heights: each component as close as possible to what it connects to (isotonic
 *    regression with the least spacing), so most wires are straight.
 * 5. Widths: each gap between layers as wide as the vertical wire tracks it needs; the
 *    wires of one output share a track (a bus with junction dots), and the tracks are
 *    ordered to avoid crossings. Feedback wires run in lanes below (or above) the drawing.
 * The routes are stored in the wires (``route``); moving a component drops the routes of
 * its wires (automatic route again). */
"use strict";

function arrangeDesign(opts = {}) {
  const C = circ(), comps = C.components;
  if (!comps.length) return;
  const byId = Object.fromEntries(comps.map((c) => [c.id, c]));
  const wires = C.wires.filter((w) => byId[w.from[0]] && byId[w.to[0]]);
  const ins = {}, outs = {};
  comps.forEach((c) => { ins[c.id] = []; outs[c.id] = []; });
  wires.forEach((w) => { ins[w.to[0]].push(w); outs[w.from[0]].push(w); });
  const isSrc = (c) => c.type === "INPUT" || c.type.startsWith("CONST");

  // ---- 1. feedback wires (depth-first search from the inputs) and layers
  const state = {}, back = new Set();
  const dfs = (id) => {
    state[id] = 1;
    for (const w of outs[id].slice().sort((a, b) => byId[a.to[0]].y - byId[b.to[0]].y)) {
      const v = w.to[0];
      if (state[v] === 1) back.add(w); else if (!state[v]) dfs(v);
    }
    state[id] = 2;
  };
  comps.filter(isSrc).sort((a, b) => a.y - b.y).forEach((c) => !state[c.id] && dfs(c.id));
  comps.filter((c) => !ins[c.id].length).forEach((c) => !state[c.id] && dfs(c.id));
  comps.slice().sort((a, b) => a.x - b.x).forEach((c) => !state[c.id] && dfs(c.id));
  const fwdIn = (id) => ins[id].filter((w) => !back.has(w));
  const fwdOut = (id) => outs[id].filter((w) => !back.has(w));
  const layer = {};
  const lp = (id) => {
    if (layer[id] !== undefined) return layer[id];
    layer[id] = 0;
    const c = byId[id];
    if (isSrc(c)) return (layer[id] = 0);
    const ws = fwdIn(id);
    return (layer[id] = Math.max(1, ...ws.map((w) => lp(w.from[0]) + 1)));
  };
  comps.forEach((c) => lp(c.id));
  // pull each component right, next to the first one it feeds (shorter wires)
  const byLayerDesc = comps.filter((c) => !isSrc(c) && c.type !== "OUTPUT").sort((a, b) => layer[b.id] - layer[a.id]);
  for (const c of byLayerDesc) {
    const t = fwdOut(c.id).map((w) => byId[w.to[0]]).filter((d) => d.type !== "OUTPUT").map((d) => layer[d.id]);
    if (t.length) layer[c.id] = Math.max(layer[c.id], Math.min(...t) - 1);
  }
  const lastL = Math.max(1, ...comps.filter((c) => c.type !== "OUTPUT").map((c) => layer[c.id] + 1));
  comps.forEach((c) => { if (c.type === "OUTPUT") layer[c.id] = lastL; });
  const nL = lastL + 1;

  // ---- 2. nets (one per output port) and placeholders of the long wires
  const nets = new Map();                     // "id:port" -> {src, port, fwd: [w], back: [w]}
  wires.forEach((w) => {
    const k = w.from.join(":");
    if (!nets.has(k)) nets.set(k, { key: k, src: byId[w.from[0]], port: w.from[1], fwd: [], back: [] });
    nets.get(k)[back.has(w) ? "back" : "fwd"].push(w);
  });
  const layers = Array.from({ length: nL }, () => []);
  comps.forEach((c) => layers[layer[c.id]].push({ c, id: c.id }));
  const dummy = {};                           // net key -> {layer: node}
  for (const n of nets.values()) {
    if (!n.fwd.length) continue;
    const s = layer[n.src.id], t = Math.max(...n.fwd.map((w) => layer[w.to[0]]));
    dummy[n.key] = {};
    for (let l = s + 1; l < t; l++) {
      // a placeholder only where some target lies beyond this layer
      const node = { dummy: true, net: n, id: `${n.key}@${l}` };
      dummy[n.key][l] = node; layers[l].push(node);
    }
  }
  // neighbours of every node in the layer before (up) and after (down)
  const nodeOf = Object.fromEntries(layers.flat().filter((x) => !x.dummy).map((x) => [x.id, x]));
  const prevOf = new Map(), nextOf = new Map();          // node -> [{node, dy}] (dy: port offsets)
  const portY = (c, p, io) => { const q = compPorts(c)[io].find((r) => r.p === p); return q ? (q.dir === "b" ? q.y + 14 : q.y) : 0; };
  const link = (a, ay, b, by) => {                        // a in layer l, b in layer l + 1
    if (!nextOf.has(a)) nextOf.set(a, []);
    if (!prevOf.has(b)) prevOf.set(b, []);
    nextOf.get(a).push({ node: b, my: ay, their: by });
    prevOf.get(b).push({ node: a, my: by, their: ay });
  };
  for (const n of nets.values()) {
    if (!n.fwd.length) continue;
    const s = layer[n.src.id], sy = portY(n.src, n.port, "outputs");
    const at = (l) => (l === s ? { node: nodeOf[n.src.id], y: sy } : { node: dummy[n.key][l], y: 0 });
    const t = Math.max(...n.fwd.map((w) => layer[w.to[0]]));
    for (let l = s + 1; l < t; l++) { const a = at(l - 1); link(a.node, a.y, dummy[n.key][l], 0); }
    for (const w of n.fwd) {
      const a = at(layer[w.to[0]] - 1), tc = byId[w.to[0]];
      link(a.node, a.y, nodeOf[tc.id], portY(tc, w.to[1], "inputs"));
    }
  }

  // ---- 3. order inside the layers
  layers.forEach((L) => L.sort((a, b) => yOf(a) - yOf(b)));
  function yOf(x) { return x.dummy ? x.net.src.y : x.c.y; }
  const pos = new Map();
  const index = () => layers.forEach((L) => L.forEach((x, i) => pos.set(x, i)));
  const crossings = (L, R, nb) => {                      // crossings between two adjacent layers
    const e = [];
    L.forEach((a) => (nb.get(a) || []).forEach((r) => e.push([pos.get(a), pos.get(r.node)])));
    let k = 0;
    for (let i = 0; i < e.length; i++) for (let j = i + 1; j < e.length; j++)
      if ((e[i][0] - e[j][0]) * (e[i][1] - e[j][1]) < 0) k++;
    return k;
  };
  const total = () => { let k = 0; for (let l = 0; l + 1 < nL; l++) k += crossings(layers[l], layers[l + 1], nextOf); return k; };
  index();
  let best = layers.map((L) => L.slice()), bestK = total();
  for (let it = 0; it < 12 && bestK > 0; it++) {
    const down = it % 2 === 0;
    const seq = down ? [...Array(nL).keys()].slice(1) : [...Array(nL).keys()].reverse().slice(1);
    for (const l of seq) {
      const L = layers[l], nb = down ? prevOf : nextOf;
      const key = new Map(L.map((x) => {
        const r = nb.get(x) || [];
        return [x, r.length ? r.reduce((s, q) => s + pos.get(q.node), 0) / r.length : pos.get(x)];
      }));
      L.sort((a, b) => key.get(a) - key.get(b) || pos.get(a) - pos.get(b));
      L.forEach((x, i) => pos.set(x, i));
    }
    // transpositions of neighbours while they remove crossings
    for (let l = 0; l < nL; l++) {
      const L = layers[l];
      let improved = L.length <= 60, passes = 0;
      while (improved && passes++ < 4) {
        improved = false;
        for (let i = 0; i + 1 < L.length; i++) {
          const local = () => (l > 0 ? crossings(layers[l - 1], L, nextOf) : 0) + (l + 1 < nL ? crossings(L, layers[l + 1], nextOf) : 0);
          const k0 = local();
          [L[i], L[i + 1]] = [L[i + 1], L[i]]; pos.set(L[i], i); pos.set(L[i + 1], i + 1);
          if (local() < k0) improved = true;
          else { [L[i], L[i + 1]] = [L[i + 1], L[i]]; pos.set(L[i], i); pos.set(L[i + 1], i + 1); }
        }
      }
    }
    const k = total();
    if (k < bestK) { bestK = k; best = layers.map((L) => L.slice()); }
  }
  best.forEach((L, l) => (layers[l] = L));
  index();

  // ---- 4. heights
  const ext = (x) => {                                    // room above and below the centre
    if (x.dummy) return { up: 7, dn: 7 };
    const c = x.c, b = compBox(c);
    const labelled = !["INPUT", "OUTPUT", "CONST0", "CONST1"].includes(c.type) && c.label;
    return { up: b.hh + (labelled ? 20 : 8), dn: b.hh + (c.type === "MUX" ? 26 : FLIPFLOPS.includes(c.type) && c.init ? 22 : 8) };
  };
  const E = new Map(layers.flat().map((x) => [x, ext(x)]));
  const sep = (a, b) => E.get(a).dn + E.get(b).up + (a.dummy && b.dummy ? 0 : a.dummy || b.dummy ? 6 : 12);
  const Y = new Map();
  layers.forEach((L) => { let y = 0; L.forEach((x, i) => { if (i) y += sep(L[i - 1], x); Y.set(x, y); }); const m = y / 2; L.forEach((x) => Y.set(x, Y.get(x) - m)); });
  const solve = (L, want, wt) => {                         // isotonic regression with spacing
    const off = [0];
    for (let i = 1; i < L.length; i++) off.push(off[i - 1] + sep(L[i - 1], L[i]));
    const blocks = [];
    L.forEach((x, i) => {
      blocks.push({ v: want[i] - off[i], w: wt[i], n: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2].v > blocks[blocks.length - 1].v) {
        const b = blocks.pop(), a = blocks.pop();
        blocks.push({ v: (a.v * a.w + b.v * b.w) / (a.w + b.w), w: a.w + b.w, n: a.n + b.n });
      }
    });
    let i = 0;
    for (const b of blocks) for (let k = 0; k < b.n; k++, i++) Y.set(L[i], b.v + off[i]);
  };
  for (let it = 0; it < 24; it++) {
    const down = it % 2 === 0, both = it >= 12;
    const seq = down ? [...Array(nL).keys()] : [...Array(nL).keys()].reverse();
    for (const l of seq) {
      const L = layers[l];
      const want = [], wt = [];
      for (const x of L) {
        const r = (both ? [prevOf, nextOf] : [down ? prevOf : nextOf]).flatMap((m) => m.get(x) || []);
        want.push(r.length ? r.reduce((s, q) => s + Y.get(q.node) + q.their - q.my, 0) / r.length : Y.get(x));
        wt.push(x.dummy ? 2 : r.length ? 1 : 0.2);
      }
      solve(L, want, wt);
    }
  }

  // ---- 5. columns, tracks and routes
  const halfW = layers.map((L) => Math.max(20, ...L.filter((x) => !x.dummy).map((x) => compBox(x.c).hw)));
  const gaps = Array.from({ length: Math.max(0, nL - 1) }, () => []);  // per gap: segments
  const yAt = (n, l) => (l === layer[n.src.id] ? Y.get(nodeOf[n.src.id]) + portY(n.src, n.port, "outputs") : Y.get(dummy[n.key][l]));
  const tgtY = (w) => Y.get(nodeOf[w.to[0]]) + portY(byId[w.to[0]], w.to[1], "inputs");
  for (const n of nets.values()) {
    if (!n.fwd.length) continue;
    const s = layer[n.src.id], t = Math.max(...n.fwd.map((w) => layer[w.to[0]]));
    for (let g = s; g < t; g++) {
      const ys = n.fwd.filter((w) => layer[w.to[0]] === g + 1).map(tgtY);
      if (g + 1 < t) ys.push(yAt(n, g + 1));
      const yl = yAt(n, g);
      gaps[g].push({ net: n.key, yl, lo: Math.min(yl, ...ys), hi: Math.max(yl, ...ys), dir: Math.max(...ys) > yl + 0.5 ? 1 : -1 });
    }
  }
  // feedback wires: lanes below the drawing (above it when they start in its upper half)
  const allY = layers.flat().filter((x) => !x.dummy).flatMap((x) => [Y.get(x) - E.get(x).up, Y.get(x) + E.get(x).dn]);
  const top = Math.min(...allY), bottom = Math.max(...allY), mid = (top + bottom) / 2;
  let lanesUp = 0, lanesDn = 0;
  const backRoutes = [];
  for (const n of nets.values()) for (const w of n.back) {
    const s = layer[n.src.id], t = layer[w.to[0]];
    const sy = yAt(n, s), ty = tgtY(w), toB = compPorts(byId[w.to[0]]).inputs.find((q) => q.p === w.to[1])?.dir === "b";
    const upper = !toB && sy < mid;
    const lane = upper ? top - 14 * ++lanesUp : bottom + 14 * ++lanesDn;
    const a = { net: "b:" + w.id, yl: sy, lo: Math.min(sy, lane), hi: Math.max(sy, lane), dir: lane > sy ? 1 : -1 };
    const b = { net: "b:" + w.id, yl: lane, lo: Math.min(lane, ty), hi: Math.max(lane, ty), dir: ty > lane ? 1 : -1 };
    gaps[s] ? gaps[s].push(a) : null;
    gaps[t - 1] ? gaps[t - 1].push(b) : null;
    backRoutes.push({ w, s, t, lane, a, b, toB });
  }
  // tracks: downward runs first (the lower the start, the further left), then upward ones
  const TR = 12;
  gaps.forEach((segs) => {
    const run = segs.filter((g) => g.hi - g.lo > 0.5);
    run.sort((a, b) => (a.dir - b.dir) || (a.dir > 0 ? b.yl - a.yl : a.yl - b.yl));
    const tracks = [];
    for (const g of run) {
      let k = tracks.findIndex((tr) => tr.every((o) => o.hi + 8 < g.lo || g.hi + 8 < o.lo));
      if (k < 0) { tracks.push([]); k = tracks.length - 1; }
      tracks[k].push(g); g.track = k;
    }
    segs.nTracks = tracks.length;
  });
  const colX = [];
  let x = 0;
  for (let l = 0; l < nL; l++) {
    x += halfW[l]; colX.push(x); x += halfW[l];
    if (l < nL - 1) x += Math.max(80, 2 * 26 + (gaps[l].nTracks - 1) * TR);
  }
  const snapX = colX.map((v) => snapTo(v));
  const trackX = (g, k) => {
    const left = snapX[g] + halfW[g], right = snapX[g + 1] - halfW[g + 1];
    const n = gaps[g].nTracks, mid = (left + right) / 2;
    return Math.round(mid - ((n - 1) * TR) / 2 + k * TR);
  };

  // ---- apply: positions (y to 4 px so that straight wires stay straight) and routes
  if (opts.undo !== false) pushUndo();
  const minY = top - 14 * lanesUp;
  const q4 = (v) => Math.round(v / 4) * 4;
  const y0 = 80 - minY;
  layers.forEach((L, l) => L.forEach((x) => { if (!x.dummy) { x.c.x = snapX[l] + 80; x.c.y = q4(Y.get(x) + y0); } }));
  const segOf = (g, key) => gaps[g].find((s) => s.net === key);
  const clean = (pts) => pts.filter((p, i) => {
    const a = pts[i - 1], b = pts[i + 1];
    if (a && Math.abs(a.x - p.x) < 0.5 && Math.abs(a.y - p.y) < 0.5) return false;
    return !(a && b && ((Math.abs(a.x - p.x) < 0.5 && Math.abs(b.x - p.x) < 0.5) || (Math.abs(a.y - p.y) < 0.5 && Math.abs(b.y - p.y) < 0.5)));
  });
  const realY = (v) => q4(v + y0);
  C.wires.forEach((w) => { delete w.mx; delete w.my; delete w.route; });
  for (const n of nets.values()) {
    for (const w of n.fwd) {
      const s = layer[n.src.id], t = layer[w.to[0]];
      const p = portAbs(n.src, n.port), q = portAbs(byId[w.to[0]], w.to[1]);
      const pts = [p];
      let y = p.y;
      for (let g = s; g < t; g++) {
        const sg = segOf(g, n.key);
        const ny = g + 1 < t ? realY(yAt(n, g + 1)) : q.dir === "b" ? q.y + 14 : q.y;
        if (sg && sg.track !== undefined) { const tx = trackX(g, sg.track) + 80; pts.push({ x: tx, y }, { x: tx, y: ny }); }
        y = ny;
      }
      if (q.dir === "b") pts.push({ x: q.x, y });
      pts.push(q);
      const c = clean(pts);
      w.route = c.slice(1, -1).map((r) => ({ x: r.x, y: r.y }));
    }
  }
  for (const r of backRoutes) {
    const n = nets.get(r.w.from.join(":"));
    const p = portAbs(n.src, n.port), q = portAbs(byId[r.w.to[0]], r.w.to[1]);
    const lane = realY(r.lane);
    const xa = r.a.track !== undefined && gaps[r.s] ? trackX(r.s, r.a.track) + 80 : p.x + 14;
    const xb = r.b.track !== undefined && gaps[r.t - 1] ? trackX(r.t - 1, r.b.track) + 80 : q.x - 14;
    const pts = [p, { x: xa, y: p.y }, { x: xa, y: lane }];
    if (r.toB) pts.push({ x: q.x, y: lane }); else pts.push({ x: xb, y: lane }, { x: xb, y: q.y });
    pts.push(q);
    r.w.route = clean(pts).slice(1, -1).map((v) => ({ x: v.x, y: v.y }));
  }
  changed("layout");
  if (activeTab === "design") fitDesign(); else designFitPending = true;
  if (!opts.quiet) toast(`Circuit arranged in ${nL} columns${bestK ? `, ${bestK} crossing${bestK > 1 ? "s" : ""}` : ", no crossings"} (Ctrl + Z to undo)`);
}

// Junction dots: points where three or more segments of the wires of one output meet.
function junctionDots(polys) {
  const pts = [];
  polys.forEach((P) => P.forEach((p) => pts.push(p)));
  const segs = new Set();
  const K = (p) => `${Math.round(p.x * 2)},${Math.round(p.y * 2)}`;
  polys.forEach((P) => {
    for (let i = 0; i + 1 < P.length; i++) {
      const a = P[i], b = P[i + 1];
      const inner = pts.filter((p) => (Math.abs(a.x - b.x) < 0.5 ? Math.abs(p.x - a.x) < 0.5 && (p.y - a.y) * (p.y - b.y) < 0 : Math.abs(p.y - a.y) < 0.5 && (p.x - a.x) * (p.x - b.x) < 0));
      const chain = [a, ...inner.sort((u, v) => Math.hypot(u.x - a.x, u.y - a.y) - Math.hypot(v.x - a.x, v.y - a.y)), b];
      for (let j = 0; j + 1 < chain.length; j++) {
        const u = K(chain[j]), v = K(chain[j + 1]);
        if (u !== v) segs.add(u < v ? `${u}|${v}` : `${v}|${u}`);
      }
    }
  });
  const deg = {};
  segs.forEach((s) => s.split("|").forEach((k) => (deg[k] = (deg[k] || 0) + 1)));
  return Object.entries(deg).filter(([, d]) => d >= 3).map(([k]) => { const [x, y] = k.split(",").map((v) => +v / 2); return { x, y }; });
}
