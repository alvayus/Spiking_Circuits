"""Logic optimisation of a circuit (Design tab) or of a spiking network (Network tab).

Both start from the *behaviour*, a finite-state machine over the input events:

* a circuit: the exact exploration of its reachable flip-flop states (``circuit.py``);
* a network: the network itself, run step by step (the Boolean neurons of the ideal
  simulator) from every reachable internal state, one input event at a time, with the
  events far enough apart for the network to settle (its latches keep the state).

Then:

1. The states that no input sequence can tell apart are merged (partition refinement).
2. The logic is written as Boolean functions of the inputs and the state bits: the outputs
   and the inputs of the flip-flops. Don't cares: the combination with every input at 0
   (it is not an event: nothing is computed then) and the unused state codes.
3. Each function is minimised as a sum of products (expansion of each term against the
   off-set, then the fewest terms that cover the on-set), as a NOR of the products of its
   complement (cheap in the spiking paradigm: one neuron excited by OP and inhibited by
   the terms), and with its XOR variables extracted (f = x ⊕ g when flipping x always flips
   f, as in adders and parities).
4. Candidate circuits are built from these forms (and, for a circuit, from its own gates:
   each output or flip-flop input may keep its original logic), with the same flip-flops or
   with a new state encoding and D, T, SR or JK flip-flops. Each candidate is compiled into
   its spiking network with the blocks of the papers (``compiler.py``) and the smallest
   network wins (neurons, then synapses, then the least event spacing).
5. The winner is checked against the behaviour (every reachable state and input event)
   before it is offered.
"""

from __future__ import annotations

import itertools
import random
import time

from . import circuit as C
from . import compiler, netdoc
from .backends import DEFAULT_WEIGHTS
from .netlist import INIT_STEP

MAX_INPUTS = 10
MAX_STATES = 256
MAX_COMBOS = 40000


class OptimiseError(ValueError):
    pass


# ==========================================================================
# Behaviour: a finite-state machine over the input events
# ==========================================================================

class FSM:
    """``inputs``: names; ``pulse``: names of the outputs that spike at an event (their
    value depends on the state before it and the inputs); ``held``: names of the outputs
    that show a stored state (a flip-flop Q: the value after the event, a function of the
    new state); ``events``: every non-empty set of inputs; ``out[s][e]``: pulse outputs;
    ``nxt[s][e]``: next state; ``label[s]``: held outputs in state s; state 0 is the initial
    one."""

    def __init__(self, inputs, pulse, held):
        self.inputs, self.pulse, self.held = list(inputs), list(pulse), list(held)
        self.events = [frozenset(n for n, b in zip(self.inputs, bits) if b)
                       for bits in itertools.product((0, 1), repeat=len(self.inputs)) if any(bits)]
        self.out, self.nxt, self.label = [], [], []

    @property
    def n_states(self):
        return len(self.nxt)


def _check_size(n_inputs, n_states=1):
    if n_inputs > MAX_INPUTS:
        raise OptimiseError(f"Too many inputs to optimise ({n_inputs}; at most {MAX_INPUTS}).")
    if n_states > MAX_STATES or n_states * (2 ** n_inputs - 1) > MAX_COMBOS:
        raise OptimiseError("Too many states and input events to optimise.")


def outputs_of(c: dict):
    """(pulse outputs, held outputs {name: flip-flop id}) of a normalised circuit."""
    drv = C.drivers(c)
    byid = {x["id"]: x for x in c["components"]}
    pulse, held = [], {}
    for x in c["components"]:
        if x["type"] != "OUTPUT":
            continue
        src = drv.get((x["id"], "a"))
        if src and byid[src[0]]["type"] in C.FLIPFLOPS and src[1] == "q":
            held[x["label"]] = src[0]
        else:
            pulse.append(x["label"])
    return pulse, held


def behaviour_of_circuit(circuit: dict, keep_values=False):
    """FSM of a circuit, and (with ``keep_values``) the value of every port at every
    reachable (state, event), plus the flip-flop states, for the re-synthesis with the same
    flip-flops."""
    c = C.normalise(circuit)
    errors, _ = C.validate(c)
    if errors:
        raise OptimiseError(errors[0])
    ins = C.inputs_of(c)
    _check_size(len(ins))
    order, _ = C.topo_order(c)
    ev_fn = C.evaluator(c, order)
    ffs = [x["id"] for x in c["components"] if x["type"] in C.FLIPFLOPS]
    pulse, held = outputs_of(c)
    outs = {x["label"]: x["id"] for x in c["components"] if x["type"] == "OUTPUT"}
    m = FSM(ins, pulse, list(held))
    start = C.initial_state(c)
    key = lambda st: tuple(st[i] for i in ffs)
    index, states, vals = {key(start): 0}, [start], []
    k = 0
    while k < len(states):
        st = states[k]
        orow, nrow, vrow = [], [], []
        for ev in m.events:
            v = ev_fn(ev, st)
            nx = C.next_state(c, v, st)
            kk = key(nx)
            if kk not in index:
                index[kk] = len(states)
                states.append(nx)
                _check_size(len(ins), len(states))
            orow.append(tuple(bool(v[(outs[o], "a")]) for o in pulse))
            nrow.append(index[kk])
            if keep_values:
                vrow.append(v)
        m.out.append(orow)
        m.nxt.append(nrow)
        m.label.append(tuple(bool(st[held[o]]) for o in m.held))
        vals.append(vrow)
        k += 1
    if keep_values:
        return m, dict(c=c, states=states, vals=vals, ffs=ffs)
    return m


def behaviour_of_network(doc: dict):
    """FSM of a network document, run with the Boolean neurons of the ideal simulator.
    Returns (fsm, spacing used between events)."""
    errors, _ = netdoc.check(doc)
    if errors:
        raise OptimiseError(errors[0])
    d, idx = netdoc.to_netlist(doc)
    ins = netdoc.input_names(doc)
    _check_size(len(ins))
    probes = [p for p in doc.get("probes", []) if p.get("name")]
    if not probes:
        raise OptimiseError("Mark at least one neuron as an output: the optimisation keeps what the outputs show.")
    w_exc, w_inh = DEFAULT_WEIGHTS["exc"], DEFAULT_WEIGHTS["inh"]
    theta = 0.5 * w_exc
    out_src, out_n = {}, {}
    for pre, post, rec, delay in d["conns"]:
        tgt = out_src if pre[0] == "src" else out_n
        tgt.setdefault(int(pre[1]), []).append((post, rec == "exc", int(delay)))
    levels = [n.get("level") or 0 for n in doc.get("neurons", [])]
    max_delay = max([c[3] for c in d["conns"]] + [1])
    gap = int((doc.get("meta") or {}).get("min_gap") or 1)
    G = max(gap, max(levels + [0]) + 3, 6, len(d["neurons"]) // 4 + 4)
    G += G % 2                                   # the latch rings have period 2
    by_input = {}
    for k, s in enumerate(d["sources"]):
        if s["kind"] == "input":
            by_input.setdefault(s["input"], []).append(k)
    init_srcs = [k for k, s in enumerate(d["sources"]) if s["kind"] == "init"]

    def run(pending, srcs, steps):
        """Advance ``steps`` steps from ``pending`` ({t: {post: [exc, inh]}}, t relative to
        now) with the sources ``srcs`` spiking at step 0. Returns (fired per step, pending)."""
        pend = {t: {j: list(v) for j, v in row.items()} for t, row in pending.items()}
        fired_at = []

        def sched(lst, t):
            for post, exc, delay in lst:
                row = pend.setdefault(t + delay, {})
                v = row.setdefault(post, [0.0, 0.0])
                v[0 if exc else 1] += w_exc if exc else w_inh

        for t in range(steps):
            row = pend.pop(t, {})
            fired = [j for j, (e, i) in row.items() if e - i >= theta]
            fired_at.append(set(fired))
            if t == 0:
                for k in srcs:
                    sched(out_src.get(k, []), t)
            for j in fired:
                sched(out_n.get(j, []), t)
        rest = {t - steps: row for t, row in pend.items() if t >= steps}
        return fired_at, rest

    def key(pending):
        return tuple(sorted((t, j, round(v[0], 3), round(v[1], 3))
                            for t, row in pending.items() for j, v in row.items() if v[0] or v[1]))

    pulse = [p for p in probes if p["kind"] != "state"]
    held = [p for p in probes if p["kind"] == "state"]
    nid = lambda ref: idx.get(ref, (None, None))

    def pulse_val(p, fired, ev):
        ref = nid(p.get("ref"))
        if ref[0] == "src":
            return d["sources"][ref[1]]["input"] in ev
        if ref[0] != "n":
            return False
        lv = p.get("level")
        if lv is not None and 0 < int(lv) < len(fired):
            return ref[1] in fired[int(lv)]
        return any(ref[1] in f for f in fired[1:])

    def held_val(p, fired):
        ns = [nid(r)[1] for r in p.get("neurons", []) if nid(r)[0] == "n"]
        return any(j in fired[-1] or j in fired[-2] for j in ns)

    # initial state: the initialisation spike, then a quiet time
    T0 = max(10, G)
    T0 += T0 % 2
    fired0, pend0 = run({}, init_srcs if INIT_STEP == 0 else [], T0)
    m = FSM(ins, [p["name"] for p in pulse], [p["name"] for p in held])
    index, pend_of = {key(pend0): 0}, [pend0]
    labels = {0: tuple(held_val(p, fired0) for p in held)}
    conflict = False
    k = 0
    while k < len(pend_of):
        orow, nrow = [], []
        for ev in m.events:
            srcs = [s for n in ev for s in by_input.get(n, [])]
            fired, pend = run(pend_of[k], srcs, G)
            kk = key(pend)
            if kk not in index:
                index[kk] = len(pend_of)
                pend_of.append(pend)
                _check_size(len(ins), len(pend_of))
            j = index[kk]
            lab = tuple(held_val(p, fired) for p in held)
            if j in labels and labels[j] != lab:
                conflict = True
            labels.setdefault(j, lab)
            orow.append(tuple(pulse_val(p, fired, ev) for p in pulse))
            nrow.append(j)
        m.out.append(orow)
        m.nxt.append(nrow)
        k += 1
    if conflict:
        raise OptimiseError("A state output of the network does not show a stable state; it cannot be optimised.")
    m.label = [labels.get(s, tuple(False for _ in held)) for s in range(len(pend_of))]
    return m, G


def minimise_states(m: FSM):
    """(classes, class of each state): the states that no input sequence tells apart are
    merged; class 0 holds the initial state."""
    n = m.n_states
    sig = [(m.label[s], tuple(m.out[s])) for s in range(n)]
    ids = {}
    cls = [ids.setdefault(v, len(ids)) for v in sig]
    while True:
        sig2 = [(cls[s], tuple(cls[t] for t in m.nxt[s])) for s in range(n)]
        ids2 = {}
        new = [ids2.setdefault(v, len(ids2)) for v in sig2]
        if len(ids2) == len(ids):
            cls = new
            break
        cls, ids = new, ids2
    # renumber: the initial state first, then in order of discovery
    order, ren = [], {}
    for s in range(n):
        if cls[s] not in ren:
            ren[cls[s]] = len(ren)
    cls = [ren[v] for v in cls]
    return len(ren), cls


def reduced(m: FSM) -> FSM:
    k, cls = minimise_states(m)
    r = FSM(m.inputs, m.pulse, m.held)
    rep = {}
    for s in range(m.n_states):
        rep.setdefault(cls[s], s)
    for q in range(k):
        s = rep[q]
        r.out.append(list(m.out[s]))
        r.nxt.append([cls[t] for t in m.nxt[s]])
        r.label.append(m.label[s])
    return r


def equivalent(a: FSM, b: FSM) -> bool:
    """Same outputs for every input sequence (product machine from the initial states).
    The outputs are matched by name."""
    if sorted(a.inputs) != sorted(b.inputs) or sorted(a.pulse) != sorted(b.pulse) or sorted(a.held) != sorted(b.held):
        return False
    ev_b = {e: k for k, e in enumerate(b.events)}
    emap = [ev_b[e] for e in a.events]
    pm = [b.pulse.index(n) for n in a.pulse]
    hm = [b.held.index(n) for n in a.held]
    seen, todo = {(0, 0)}, [(0, 0)]
    while todo:
        s, t = todo.pop()
        if tuple(b.label[t][j] for j in hm) != tuple(a.label[s]):
            return False
        for k, e in enumerate(emap):
            if tuple(b.out[t][e][j] for j in pm) != tuple(a.out[s][k]):
                return False
            nx = (a.nxt[s][k], b.nxt[t][e])
            if nx not in seen:
                seen.add(nx)
                todo.append(nx)
    return True


# ==========================================================================
# Two-level minimisation
# ==========================================================================
# A function of n variables is given by its on-set and off-set (minterm numbers: bit i is
# variable i); every other minterm is a don't care. A cube is (mask, val): the variables in
# mask with the values in val.

def _bitsets(points, n):
    """Per variable and value, the set of points (as a bit set over their positions)."""
    B = [[0, 0] for _ in range(n)]
    for k, p in enumerate(points):
        for i in range(n):
            B[i][(p >> i) & 1] |= 1 << k
    return B, (1 << len(points)) - 1


def _cube_hits(cube, B, full):
    mask, val = cube
    hit = full
    i = 0
    while mask and hit:
        if mask & 1:
            hit &= B[i][val & 1]
        mask >>= 1
        val >>= 1
        i += 1
    return hit


def minimise(n: int, on, off):
    """Sum of products: a list of cubes, [] for 0, [(0, 0)] for 1."""
    on, off = sorted(set(on)), sorted(set(off))
    if not on:
        return []
    if not off:
        return [(0, 0)]
    Boff, foff = _bitsets(off, n)
    Bon, fon = _bitsets(on, n)
    full = (1 << n) - 1
    # literal order heuristics: drop first the variables that matter least
    freq = []
    for i in range(n):
        a = bin(Boff[i][0]).count("1"), bin(Boff[i][1]).count("1")
        freq.append(min(a))
    orders = [list(range(n)), list(reversed(range(n))), sorted(range(n), key=lambda i: freq[i]),
              sorted(range(n), key=lambda i: -freq[i])]
    primes = set()
    covered = 0
    for k, p in enumerate(on):
        if covered >> k & 1 and len(primes) > 4 * len(on):
            continue
        for order in orders:
            mask = full
            for i in order:
                m2 = mask & ~(1 << i)
                if not _cube_hits((m2, p & m2), Boff, foff):
                    mask = m2
            cube = (mask, p & mask)
            if cube not in primes:
                primes.add(cube)
                covered |= _cube_hits(cube, Bon, fon)
    cov = {c: _cube_hits(c, Bon, fon) for c in primes}
    # essential primes, then greedy cover (most new points, fewest literals)
    chosen, left = [], fon
    for k in range(len(on)):
        bit = 1 << k
        who = [c for c, h in cov.items() if h & bit]
        if len(who) == 1 and who[0] not in chosen:
            chosen.append(who[0])
            left &= ~cov[who[0]]
    while left:
        c = max(cov, key=lambda c: (bin(cov[c] & left).count("1"), -bin(c[0]).count("1")))
        if not cov[c] & left:                       # cannot happen: every point has a cube
            raise RuntimeError("minimise: uncovered point")
        chosen.append(c)
        left &= ~cov[c]
    # irredundant: drop terms covered by the others
    for c in sorted(chosen, key=lambda c: -bin(c[0]).count("1")):
        rest = 0
        for o in chosen:
            if o != c:
                rest |= cov[o]
        if cov[c] & ~rest == 0:
            chosen.remove(c)
    return sorted(chosen, key=lambda c: (bin(c[0]).count("1"), c))


def literals(cubes):
    return sum(bin(m).count("1") for m, _ in cubes)


# ==========================================================================
# Functions and their forms
# ==========================================================================

class Fn:
    """A Boolean function over ``n`` variables, by its on-set and off-set."""

    def __init__(self, n, on, off):
        self.n, self.on, self.off = n, set(on), set(off)

    def complement(self):
        return Fn(self.n, self.off, self.on)

    def forms(self):
        """Candidate forms: ("sop", cubes), ("nor", cubes of the complement),
        ("xor", [variables], form of the rest)."""
        out = [("sop", minimise(self.n, self.on, self.off))]
        if self.on and self.off:
            out.append(("nor", minimise(self.n, self.off, self.on)))
        xs, rest = self.xor_split()
        if xs and (rest.on or rest.off):
            sub = rest.forms()
            for f in sub:
                if f[0] != "xor":
                    out.append(("xor", xs, f))
            if not rest.on:
                out.append(("xor", xs, ("sop", [])))
            elif not rest.off:
                out.append(("xor", xs, ("sop", [(0, 0)])))
        return out

    def xor_split(self):
        """Variables x with f = x ⊕ g (flipping x flips f wherever both are specified, and
        at least once), and g."""
        xs, f = [], self
        for i in range(self.n):
            bit = 1 << i
            ok, seen = True, False
            for p in f.on:
                q = p ^ bit
                if q in f.on:
                    ok = False
                    break
                seen |= q in f.off
            if ok:
                for p in f.off:
                    if p ^ bit in f.off:
                        ok = False
                        break
            if ok and seen:
                xs.append(i)
                # g = f ⊕ x, independent of x
                on = {p & ~bit for p in f.on if not p & bit} | {p & ~bit for p in f.off if p & bit}
                off = {p & ~bit for p in f.off if not p & bit} | {p & ~bit for p in f.on if p & bit}
                if on & off:
                    xs.pop()
                    continue
                f = Fn(self.n, on, off)
        return xs, f


def form_cost(f):
    """Rough size of a form, to rank them before compiling."""
    kind = f[0]
    if kind in ("sop", "nor"):
        c = f[1]
        return literals(c) + len(c) + (1 if kind == "nor" else 0)
    return 2 * len(f[1]) + form_cost(f[2])


def expr(f, names) -> str:
    """The form as text: · AND, + OR, ¬ NOT, ⊕ XOR."""
    def cube(c):
        m, v = c
        lits = [("" if v >> i & 1 else "¬") + names[i] for i in range(len(names)) if m >> i & 1]
        return "·".join(lits) if lits else "1"

    def sop(cs):
        if not cs:
            return "0"
        return " + ".join(cube(c) for c in cs)

    kind = f[0]
    if kind == "sop":
        return sop(f[1])
    if kind == "nor":
        inner = sop(f[1])
        return "¬(" + inner + ")" if len(f[1]) > 1 or (f[1] and bin(f[1][0][0]).count("1") > 1) else "¬" + inner
    rest = f[2]
    xs = " ⊕ ".join(names[i] for i in f[1])
    if rest[0] == "sop" and not rest[1]:
        return xs
    if rest[0] == "sop" and rest[1] == [(0, 0)]:
        return "¬(" + xs + ")"
    r = expr(rest, names)
    return xs + " ⊕ " + (r if r.count(" ") == 0 else "(" + r + ")")


# ==========================================================================
# Circuit builder
# ==========================================================================

class Builder:
    """Builds a circuit with shared gates. Signals are (component id, port)."""

    def __init__(self):
        self.comps, self.wires, self.memo = [], [], {}
        self.k = 0

    def add(self, type_, label="", cid=None, **kw):
        self.k += 1
        cid = cid or f"o{self.k}"
        self.comps.append(dict(id=cid, type=type_, label=label, x=0, y=0, **kw))
        return cid

    def wire(self, sig, cid, port):
        self.wires.append({"id": f"w{len(self.wires) + 1}", "from": list(sig), "to": [cid, port]})

    def const(self, one):
        key = ("const", one)
        if key not in self.memo:
            self.memo[key] = (self.add("CONST1" if one else "CONST0"), "q")
        return self.memo[key]

    def gate(self, t, sigs):
        sigs = list(sigs)
        if t in ("AND", "OR", "XOR"):
            sigs = sorted(set(sigs)) if t != "XOR" else sorted(sigs)
        if len(sigs) == 1 and t in ("AND", "OR", "XOR"):
            return sigs[0]
        while len(sigs) > 8:                              # gates take at most 8 inputs
            sigs = [self.gate(t if t != "XOR" else "XOR", sigs[i:i + 8]) for i in range(0, len(sigs), 8)]
            if len(sigs) == 1:
                return sigs[0]
        key = (t, tuple(sigs))
        if key not in self.memo:
            cid = self.add(t, n=len(sigs)) if t in C.GATES else self.add(t)
            for k, s in enumerate(sigs):
                self.wire(s, cid, f"i{k}" if t in C.GATES else "a")
            self.memo[key] = (cid, "y")
        return self.memo[key]

    def not_(self, s):
        key = ("not", s)
        if key not in self.memo:
            cid = self.add("NOT")
            self.wire(s, cid, "a")
            self.memo[key] = (cid, "y")
            self.memo[("not", (cid, "y"))] = s
        return self.memo[key]

    def realise(self, f, lit):
        """Signal of a form; ``lit(i, positive)`` gives the signal of a literal."""
        kind = f[0]
        if kind in ("sop", "nor"):
            cs = f[1]
            if not cs:
                return "ONE" if kind == "nor" else None
            if (0, 0) in cs:
                return None if kind == "nor" else "ONE"
            terms = []
            for m, v in cs:
                ls = [lit(i, bool(v >> i & 1)) for i in range(m.bit_length()) if m >> i & 1]
                terms.append(self.gate("AND", ls))
            terms = sorted(set(terms))
            if kind == "sop":
                return self.gate("OR", terms)
            if len(terms) == 1:
                return self.not_(terms[0])
            if len(terms) <= 8:
                return self.gate("NOR", terms)
            return self.not_(self.gate("OR", terms))
        xs, rest = f[1], f[2]
        r = self.realise(rest, lit)
        sigs = [lit(i, True) for i in xs]
        if r is None:
            return self.gate("XOR", sigs) if len(sigs) > 1 else sigs[0]
        if r == "ONE":
            return self.gate("XNOR", sigs) if len(sigs) > 1 else lit(xs[0], False)
        return self.gate("XOR", sigs + [r])

    def sig(self, s):
        """A concrete signal (constants become CONST components)."""
        if s is None:
            return self.const(False)
        if s == "ONE":
            return self.const(True)
        return s

    def circuit(self, name):
        _place(self.comps, self.wires)
        return dict(name=name, components=self.comps, wires=self.wires)


def _place(comps, wires):
    """Rough positions (the Design tab arranges the circuit when it is applied)."""
    byid = {c["id"]: c for c in comps}
    ins = {c["id"]: [] for c in comps}
    for w in wires:
        ins[w["to"][0]].append(w["from"][0])
    depth = {}

    def dep(cid, stack=()):
        if cid in depth:
            return depth[cid]
        if cid in stack or byid[cid]["type"] in C.FLIPFLOPS or not ins[cid]:
            return 0
        depth[cid] = 1 + max(dep(s, stack + (cid,)) for s in ins[cid])
        return depth[cid]

    rows = {}
    for c in comps:
        d = 0 if c["type"] == "INPUT" else dep(c["id"])
        if c["type"] == "OUTPUT":
            d = 99
        c["x"] = 100 + 160 * min(d, 12)
        c["y"] = 80 + 70 * rows.get(d, 0)
        rows[d] = rows.get(d, 0) + 1


# ==========================================================================
# Candidates
# ==========================================================================

def rank(c, base=None):
    """Order of the costs (neurons, synapses, event spacing): the networks that are not
    larger than ``base`` in neurons nor in synapses first, then the fewest neurons and
    synapses together, then the fewest neurons, then the least spacing."""
    worse = base is not None and (c[0] > base[0] or c[1] > base[1])
    return (worse, c[0] + c[1], c[0], c[2])


def better(c, base):
    """Smaller than ``base``: no more neurons, no more synapses, and not the same."""
    return c[0] <= base[0] and c[1] <= base[1] and (c[0], c[1]) != (base[0], base[1]) or         ((c[0], c[1]) == (base[0], base[1]) and c[2] < base[2])


def cost(circ):
    try:
        net = compiler.build(circ)
    except Exception:                                     # noqa: BLE001 - not a valid candidate
        return None
    k = net.counts()
    return (k["neurons"], k["synapses"], net.min_gap)


def _fns_from_rows(n, rows):
    """Functions from rows (minterm, {name: value or None})."""
    on, off = {}, {}
    for p, vals in rows:
        for k, v in vals.items():
            on.setdefault(k, set())
            off.setdefault(k, set())
            if v is None:
                continue
            (on if v else off)[k].add(p)
    return {k: Fn(n, on[k], off[k]) for k in on}


EXCITATION = {
    # (q, q') -> {port: value or None (don't care)}; the clocked ones take C = 1 (OP)
    "D": lambda q, n: {"d": n},
    "T": lambda q, n: {"t": q != n},
    "SR": lambda q, n: {"s": True, "r": None} if (not q and n) else {"s": False, "r": None} if (not q and not n)
    else {"s": False, "r": True} if (q and not n) else {"s": None, "r": False},
    "JK": lambda q, n: {"j": n, "k": None} if not q else {"j": None, "k": not n},
}


class Problem:
    """A synthesis problem: variables (inputs, then state bits), the functions to build
    (outputs and flip-flop inputs), and how to build the circuit around them."""

    def __init__(self, name, inputs, ffs, fns, outputs, held, out_ids=None, original=None, notes=None):
        self.name, self.inputs, self.ffs, self.fns = name, inputs, ffs, fns
        self.outputs, self.held = outputs, held     # pulse output names; held: {name: ff index}
        self.out_ids = out_ids or {}
        self.original = original or {}              # function key -> callable(builder, ctx) -> signal
        self.notes = notes or []
        self.var_names = list(inputs) + [f["label"] for f in ffs]
        self.forms = {k: f.forms() for k, f in fns.items()}
        for k in self.original:
            self.forms.setdefault(k, [])
            self.forms[k] = self.forms[k] + [("orig",)]

    def build(self, choice):
        b = Builder()
        in_sig = {n: (b.add("INPUT", n, cid=f"in_{k}"), "q") for k, n in enumerate(self.inputs)}
        if len(self.inputs) == 1:                 # with a single input, 1 at every event is that input
            b.memo[("const", True)] = in_sig[self.inputs[0]]
        ff_id = []
        for k, f in enumerate(self.ffs):
            cid = b.add(f["type"], f["label"], cid=f.get("id") or f"ff_{k}", init=int(bool(f["init"])))
            ff_id.append(cid)
        ni = len(self.inputs)

        def lit(i, pos):
            if i < ni:
                return in_sig[self.inputs[i]] if pos else b.not_(in_sig[self.inputs[i]])
            return (ff_id[i - ni], "q" if pos else "qn")

        ctx = dict(b=b, inputs=in_sig, ffs=ff_id)
        sig = {}
        for k in self.forms:
            f = choice[k]
            sig[k] = self.original[k](b, ctx) if f[0] == "orig" else b.sig(b.realise(f, lit))
            sig[k] = b.sig(sig[k])
        for k, f in enumerate(self.ffs):
            for p in C.ports(dict(type=f["type"]))[0]:
                b.wire(sig[(k, p)] if (k, p) in sig else b.const(p == "c"), ff_id[k], p)
        for name in self.outputs:
            oid = b.add("OUTPUT", name, cid=self.out_ids.get(name))
            s = sig[("out", name)]
            if s[0] in ff_id and s[1] == "q":     # an output wired to Q shows the stored state:
                s = b.gate("BUF", [s])            # the pulse of Q at each event needs a buffer
            b.wire(s, oid, "a")
        for name, k in self.held.items():
            oid = b.add("OUTPUT", name, cid=self.out_ids.get(name))
            b.wire((ff_id[k], "q"), oid, "a")
        return b.circuit(self.name)

    def solve(self, base=None, budget=160, seconds=4.0):
        """Best choice of forms: the cheapest by size first, then each function in turn
        tries its other forms, compiling the circuit each time."""
        choice = {k: min(fs, key=lambda f: (0 if f[0] == "orig" else form_cost(f) + 0.5)) for k, fs in self.forms.items()}
        best = cost(self.build(choice))
        if best is None:
            return None, None
        tries, t0 = 0, time.time()
        for _ in range(2):
            changed = False
            for k, fs in self.forms.items():
                for f in fs:
                    if f == choice[k] or tries >= budget or time.time() - t0 > seconds:
                        continue
                    tries += 1
                    trial = dict(choice)
                    trial[k] = f
                    c = cost(self.build(trial))
                    if c is not None and rank(c, base) < rank(best, base):
                        best, choice, changed = c, trial, True
            if not changed:
                break
        return choice, best


def _problem_comb_or_fsm(m: FSM, name, ff_type, codes, nbits, out_ids, labels_of_bits):
    """Problem for a (reduced) FSM with a state encoding: ``codes[s]`` the code of state s
    over ``nbits`` bits (bit j is flip-flop j)."""
    ni = len(m.inputs)
    n = ni + nbits
    used = set(codes)
    rows = []
    for s in range(m.n_states):
        for e, ev in enumerate(m.events):
            p = sum(1 << i for i, x in enumerate(m.inputs) if x in ev) | (codes[s] << ni)
            vals = {("out", o): m.out[s][e][j] for j, o in enumerate(m.pulse)}
            q, nq = codes[s], codes[m.nxt[s][e]]
            for j in range(nbits):
                for port, v in EXCITATION[ff_type](bool(q >> j & 1), bool(nq >> j & 1)).items():
                    vals[(j, port)] = v
            rows.append((p, vals))
    fns = _fns_from_rows(n, rows)
    for o in m.pulse:
        fns.setdefault(("out", o), Fn(n, (), ()))
    ffs = [dict(type=ff_type, label=labels_of_bits[j], init=bool(codes[0] >> j & 1)) for j in range(nbits)]
    held = {o: j for j, o in enumerate(m.held)}             # the held outputs are the first bits
    return Problem(name, m.inputs, ffs, fns, m.pulse, held, out_ids=out_ids)


def _encodings(m: FSM, limit=6, seed=1):
    """State encodings: the held outputs are the first bits (an output that shows a flip-flop
    needs that flip-flop); the other bits tell apart the states with the same held values."""
    groups = {}
    for s in range(m.n_states):
        groups.setdefault(m.label[s], []).append(s)
    h = len(m.held)
    extra = max(len(g) for g in groups.values())
    xb = (extra - 1).bit_length()
    nbits = h + xb
    if nbits == 0:
        return [], 0
    rng = random.Random(seed)
    gray = lambda i: i ^ (i >> 1)
    out, seen = [], set()
    for k in range(limit):
        codes = [0] * m.n_states
        for lab, g in groups.items():
            base = sum(1 << j for j, v in enumerate(lab) if v)
            order = list(g)
            if k == 2:
                order = order[:1] + sorted(order[1:], key=lambda s: -sum(m.nxt[s].count(t) for t in g))
            elif k >= 3:
                rest = order[1:]
                rng.shuffle(rest)
                order = order[:1] + rest
            for i, s in enumerate(order):
                code = gray(i) if k == 1 else i
                codes[s] = base | (code << h)
        t = tuple(codes)
        if t not in seen and len(set(codes)) == m.n_states:
            seen.add(t)
            out.append(codes)
    return out, nbits


def synthesise_fsm(m: FSM, name, out_ids=None, extra=(), base=None):
    """Best circuit for an FSM: every encoding and flip-flop type (and the extra problems).
    Returns (circuit, cost, problem, choice) or None."""
    r = reduced(m)
    probs = list(extra)
    if r.n_states == 1 and not r.held:
        ffs = []
        probs.append(_problem_comb_or_fsm(r, name, "D", [0], 0, out_ids, []))
    else:
        encs, nbits = _encodings(r)
        labels = list(r.held) + [f"Q{j}" for j in range(len(r.held), nbits)]
        for codes in encs:
            for t in ("D", "T", "SR", "JK"):
                probs.append(_problem_comb_or_fsm(r, name, t, codes, nbits, out_ids, labels))
    # rank by a first build with the cheapest forms, then refine the best few
    first = []
    for p in probs:
        choice = {k: min(fs, key=lambda f: (0 if f[0] == "orig" else form_cost(f) + 0.5)) for k, fs in p.forms.items()}
        c = cost(p.build(choice))
        if c is not None:
            first.append((c, len(first), p))
    first.sort(key=lambda t: (rank(t[0], base), t[1]))
    best = None
    for _, _, p in first[:2]:
        choice, c = p.solve(base)
        if c is not None and (best is None or rank(c, base) < rank(best[1], base)):
            best = (p.build(choice), c, p, choice, r)
    return best


# ==========================================================================
# Entry points
# ==========================================================================

def _orig_problem(circuit: dict):
    """Re-synthesis with the same flip-flops: every output and flip-flop input is a function
    of the inputs and the flip-flop states (don't cares: the non-event and the unreachable
    states); each may keep its own logic from the circuit."""
    m, info = behaviour_of_circuit(circuit, keep_values=True)
    c, states, vals, ffs = info["c"], info["states"], info["vals"], info["ffs"]
    byid = {x["id"]: x for x in c["components"]}
    drv = C.drivers(c)
    ni = len(m.inputs)
    n = ni + len(ffs)
    pulse, held = outputs_of(c)
    outs = {x["label"]: x["id"] for x in c["components"] if x["type"] == "OUTPUT"}
    ff_list = [dict(id=i, type=byid[i]["type"], label=C.label(byid[i]), init=byid[i]["init"]) for i in ffs]
    rows = []
    for s, st in enumerate(states):
        code = sum(1 << j for j, i in enumerate(ffs) if st[i])
        for e, ev in enumerate(m.events):
            v = vals[s][e]
            p = sum(1 << i for i, x in enumerate(m.inputs) if x in ev) | (code << ni)
            row = {("out", o): bool(v[(outs[o], "a")]) for o in pulse}
            for j, i in enumerate(ffs):
                for port in C.ports(byid[i])[0]:
                    row[(j, port)] = bool(v[(i, port)])
            rows.append((p, row))
    fns = _fns_from_rows(n, rows)

    def copier(src):
        def run(b, ctx):
            memo = ctx.setdefault("copy", {})

            def get(sig):
                if sig is None:
                    return b.const(False)
                cid, port = sig
                x = byid[cid]
                t = x["type"]
                if t == "INPUT":
                    return ctx["inputs"][x["label"]]
                if t in C.FLIPFLOPS:
                    return (ctx["ffs"][ffs.index(cid)], port)
                if t in ("CONST0", "CONST1"):
                    return b.const(t == "CONST1")
                if sig not in memo:
                    nid = b.add(t, x.get("label", "") if t == "MUX" else "", **({"n": x["n"]} if t in C.GATES else {}))
                    memo[sig] = (nid, "y")
                    for p in C.ports(x)[0]:
                        b.wire(get(drv.get((cid, p))), nid, p)
                return memo[sig]
            return get(src)
        return run

    original = {("out", o): copier(drv.get((outs[o], "a"))) for o in pulse}
    for j, i in enumerate(ffs):
        for port in C.ports(byid[i])[0]:
            original[(j, port)] = copier(drv.get((i, port)))
    hidx = {o: ffs.index(fid) for o, fid in held.items()}
    prob = Problem(c["name"], m.inputs, ff_list, fns, pulse, hidx, out_ids=outs, original=original)
    return m, prob, c


def _summary(circ):
    c = C.normalise(circ)
    kinds = {}
    for x in c["components"]:
        if x["type"] not in ("INPUT", "OUTPUT"):
            kinds[x["type"]] = kinds.get(x["type"], 0) + 1
    return dict(components=sum(kinds.values()), kinds=kinds,
                flipflops=sum(v for k, v in kinds.items() if k in C.FLIPFLOPS))


def _report(prob, choice):
    """The functions found, as text, for the dialog."""
    out = []
    names = prob.var_names
    for k, f in sorted(choice.items(), key=lambda t: (t[0][0] != "out", str(t[0]))):
        if k[0] == "out":
            what = k[1]
        else:
            ff = prob.ffs[k[0]]
            what = f"{ff['label']}.{k[1].upper()}"
            if k[1] == "c" and f[0] == "sop" and f[1] == [(0, 0)]:
                continue
        if f[0] == "orig":                         # its own gates are kept: show the minimised form too
            alt = [g for g in prob.forms.get(k, []) if g[0] != "orig"]
            text = expr(min(alt, key=form_cost), names) if alt else "?"
            out.append(dict(name=what, expr=text, kept=True))
        else:
            out.append(dict(name=what, expr=expr(f, names)))
    for o, j in prob.held.items():
        out.append(dict(name=o, expr=f"{prob.ffs[j]['label']}.Q (stored state)"))
    return out


def optimise_circuit(circuit: dict) -> dict:
    """Design tab: the cheapest equivalent circuit (by the size of its spiking network)."""
    c0 = C.normalise(circuit)
    before = cost(c0)
    if before is None:
        raise OptimiseError("The network of this circuit could not be built.")
    m, prob, c = _orig_problem(circuit)
    cands = []
    choice, cst = prob.solve(before)
    if cst is not None:
        has_ff = any(x["type"] in C.FLIPFLOPS for x in c["components"])
        cands.append((cst, 0, prob.build(choice), prob, choice, "same flip-flops" if has_ff else None))
    if any(x["type"] in C.FLIPFLOPS for x in c["components"]):
        outs = {x["label"]: x["id"] for x in c["components"] if x["type"] == "OUTPUT"}
        r = synthesise_fsm(m, c["name"], out_ids=outs, base=before)
        if r is not None:
            circ, cst2, p2, ch2, red = r
            cands.append((cst2, 1, circ, p2, ch2, f"{red.n_states} states, new encoding"))
    cands.sort(key=lambda t: (rank(t[0], before), t[1]))
    best = None
    for cst, _, circ, p, ch, how in cands:
        if equivalent(m, behaviour_of_circuit(circ)):
            best = (cst, circ, p, ch, how)
            break
    if best is None or not better(best[0], before):
        return dict(ok=True, improved=False, before=dict(cost=list(before), **_summary(c0)),
                    states=m.n_states, reduced_states=reduced(m).n_states,
                    functions=_report(best[2], best[3]) if best else [])
    cst, circ, p, ch, how = best
    circ["name"] = c0["name"]
    return dict(ok=True, improved=True, circuit=circ, how=how,
                before=dict(cost=list(before), **_summary(c0)), after=dict(cost=list(cst), **_summary(circ)),
                states=m.n_states, reduced_states=reduced(m).n_states, functions=_report(p, ch))


def optimise_network(doc: dict, circuit: dict | None = None) -> dict:
    """Network tab: the behaviour of the network (whatever its origin) and the cheapest
    circuit that has it, compiled into a network."""
    m, G = behaviour_of_network(doc)
    k0 = netdoc.doc_counts(doc)
    before = (k0["neurons"], k0["synapses"], int((doc.get("meta") or {}).get("min_gap") or 1))
    extra, out_ids, same_circuit = [], None, False
    if circuit is not None and doc.get("origin") == "circuit" and doc.get("circuit_key") == netdoc.circuit_key(circuit):
        try:
            mc, prob, c = _orig_problem(circuit)
            if equivalent(m, mc):
                extra.append(prob)
                out_ids = prob.out_ids
                same_circuit = True
        except OptimiseError:
            pass
    r = synthesise_fsm(m, (circuit or {}).get("name") or "Optimised network", out_ids=out_ids, extra=extra, base=before)
    if r is None:
        raise OptimiseError("No circuit could be built for this behaviour.")
    circ, cst, p, ch, red = r
    if not equivalent(m, behaviour_of_circuit(circ)):
        raise OptimiseError("The optimised circuit does not match the network (internal check).")
    new_doc, net = netdoc.from_circuit(circ)
    res = dict(ok=True, improved=better(cst, before), before=dict(cost=list(before)), after=dict(cost=list(cst), **_summary(circ)),
               circuit=circ, network=new_doc, states=m.n_states, reduced_states=red.n_states, spacing=G,
               functions=_report(p, ch), same_circuit=same_circuit, inputs=m.inputs)
    if same_circuit:
        new_doc["circuit_key"] = netdoc.circuit_key(circuit)
    else:
        new_doc["origin"] = "custom"
        new_doc["circuit_key"] = None
        new_doc["meta"]["compiled"] = True        # built by the compiler: no overexcitation
    return res
