"""Digital circuit -> spiking network, with the spiking components of the papers.

Spiking Boolean computation (Ayuso-Martinez et al.: spiking FSMs, Sec. 2.3; spiking ALU on
Dynap-SE, Advanced Intelligent Systems, 2025): every synapse has weight 1 and a delay of one
time step, and a neuron fires once when an excitatory spike reaches it, unless an inhibitory
spike reaches it at the same time. The rules found on Dynap-SE are kept:

* No overexcitation: a neuron never receives two excitatory spikes in the same step. Every
  neuron has a single excitatory synapse, or several whose spikes can never coincide (proved
  by the exact exploration of the circuit, ``circuit.explore``). Inhibition has no limit: a
  neuron excited by one signal and inhibited by others is a NOR-like gate.
* No constant spike source: the gates compute when input spikes arrive. The event signal OP
  (the alternative OR gate of the inputs) is the reference that NOT and NOR gates need, and
  the flip-flops keep their state in latches.

Every signal is a train of pulses: it spikes ``level`` steps after an input event when it is
1 at that event. The inputs of a neuron arrive in the same step, through delay lines when
they come from different levels, so the network is a pipeline: input events may come on
consecutive steps in a combinational circuit.

Components (Fig. 1 of the FSM manuscript, Figs. 1, 2 and 6 of the ALU):

* OP, alternative OR gate of the inputs: one input neuron per input, inhibited by the inputs
  before it, so at most one excites OP (level 2). With a single input, the input itself.
* NOT x: excited by OP, inhibited by x.            NOR(x...): excited by OP, inhibited by x...
* AND(x1..xn), inhibition-based: excited by one input (the driver), inhibited by the
  complement of each other input. A complement already in the network is reused; otherwise
  the relative complement d∧¬x is used (one neuron excited by the driver d and inhibited by
  x, cached), which needs no OP.
* OR: a single neuron excited by every input when they can never be 1 together (proved by
  the exact exploration); otherwise the cheaper of a priority (alternative) OR, in which
  each input is inhibited by those before it so that at most one excites the OR neuron, and
  the inhibition-based form (a NOR gate and a NOT gate of it).
* NAND, XNOR: NOT of AND, XOR. XOR(a, b): a∧¬b and b∧¬a (one neuron each, the other input
  inhibits) and a single OR neuron (they never fire together). MUX: a∧¬s, b∧s and an OR
  neuron.
* Flip-flop: a latch (Fig. 1d): Set -> N1 -> ring N2 <-> N3; N1 inhibits itself and the ring
  inhibits N1 (a set latch is not set again); Reset inhibits N2 and N3, in the step in which
  a Set would excite N1 (so Set wins). Its state is read at each event by ¬Q (excited by OP,
  inhibited by N1, N2 and N3); Q, when needed as a pulse, is the NOT of ¬Q. Set and Reset:
  SR: S and R∧¬S (just R when they are never 1 together); D: C∧D and C∧¬D; T: T∧¬Q and T∧Q;
  JK: C∧J∧¬Q and C∧K∧Q. ¬Q inside a Set is read straight from the latch (its neurons inhibit
  the Set neuron).
"""

from __future__ import annotations

from . import circuit as C
from .netlist import INIT_STEP, Netlist, unit_delays


class Sig:
    """A signal: the neuron (or spike source) that spikes ``level`` steps after an event
    in which it is 1. ``val``: its value in every combination of the exact exploration (bit
    vector) or None. ``comp``: a signal known to be its complement. The Q of a flip-flop is
    lazy (``ff`` set, ``ref`` None): an inhibition by it reads the latch directly, and it
    gets a neuron only when it must excite one. A NOT gate is lazy too (``neg``: the signal
    it negates): an AND gate with it is inhibited by that signal directly, and it gets its
    neuron (excited by OP) only when it must excite or inhibit one."""
    __slots__ = ("ref", "level", "val", "comp", "name", "ff", "neg")

    def __init__(self, ref, level, val=None, comp=None, name="", ff=None, neg=None):
        self.ref, self.level, self.val, self.comp, self.name, self.ff = ref, level, val, comp, name, ff
        self.neg = neg


class Compiler:
    def __init__(self, circuit: dict):
        self.c = C.normalise(circuit)
        errors, _ = C.validate(self.c)
        if errors:
            raise ValueError(" ".join(errors))
        self.net = Netlist()
        self.x = C.explore(self.c)
        self.mask = self.x["mask"] if self.x else None
        self._ref = None
        self.byid = {x["id"]: x for x in self.c["components"]}
        self.latch = {}
        self.readers = {}                             # flip-flop -> levels of the neurons that read its latch
        self.sig = {}
        self._rel = {}
        self.cur = None                               # component being built (for the layout)

    # ------------------------------------------------------------------ helpers
    def ref(self) -> Sig:
        """The event signal: OP, the alternative OR gate of the inputs (or the input itself)."""
        if self._ref is None:
            net, ins = self.net, list(self.net.input_sources)
            if len(ins) == 1:
                self._ref = self.sig[(self._in_comp[ins[0]], "q")]     # the input itself
            else:
                net.op = net.add_neuron("OP", "op", level=2, comp="__op__")
                for k, name in enumerate(ins):
                    r = net.add_neuron(f"OP·{name}", "relay", level=1, comp=self._in_comp[name], input=name)
                    net.connect(("src", net.input_sources[name]), r, "exc", 1)
                    for prev in ins[:k]:
                        net.connect(("src", net.input_sources[prev]), r, "inh", 1)
                    net.connect(("n", r), net.op, "exc", 1)
                self._ref = Sig(("n", net.op), 2, self.mask, name="OP")
        return self._ref

    def is_one(self, s):
        return s is not None and s is self._ref

    def lazy(self, s):
        return s is not None and s.ref is None

    def ffl(self, s):
        return self.lazy(s) and s.ff is not None

    def negl(self, s):
        return self.lazy(s) and s.neg is not None

    def need(self, s: Sig):
        """Give a lazy signal its neuron: a lazy Q, NOT of ¬Q; a lazy NOT gate, excited by
        OP and inhibited by the signal it negates."""
        if self.negl(s):
            x = self.neuron(s.name, "not", self.ref(), [s.neg])
            s.ref, s.level = x.ref, x.level
        elif self.lazy(s):
            x = self.neuron(s.name, "not", self.ref(), [self.comp(s)])
            s.ref, s.level = x.ref, x.level
        return s

    def neuron(self, label, kind, drv, inhs, latch_inh=(), excs=None) -> Sig | None:
        """A neuron excited by ``drv`` (or by every signal of ``excs``, which never fire
        together) and inhibited by ``inhs`` and by the latches of the flip-flops in
        ``latch_inh`` (the flip-flop is 0). A lazy Q among ``inhs`` is read from its latch.
        Returns its signal, after constant folding (None: never fires)."""
        excs = [drv] if excs is None else excs
        excs = [e for e in excs if e is not None]
        if not excs:
            return None
        inhs = list(dict.fromkeys(i for i in inhs if i is not None))
        if any(self.is_one(i) for i in inhs) or any(i is e for i in inhs for e in excs):
            return None
        for i in inhs:
            if self.negl(i):
                self.need(i)
        latch_inh = list(dict.fromkeys(list(latch_inh) + [i.ff for i in inhs if self.ffl(i)]))
        inhs = [i for i in inhs if not self.ffl(i)]
        if len(excs) == 1 and not inhs and not latch_inh:
            return excs[0]
        for s in excs:
            self.need(s)
        L = max(s.level for s in excs + inhs) + 1
        n = self.net.add_neuron(label, kind, level=L, comp=self.cur)
        for e in excs:
            self.net.connect(e.ref, n, "exc", L - e.level)
        for i in inhs:
            self.net.connect(i.ref, n, "inh", L - i.level)
        for f in latch_inh:
            for x in self.latch[f]:
                self.net.connect(("n", x), n, "inh", 1)
            self.readers.setdefault(f, []).append(L)
        val = None
        if self.mask is not None and all(s.val is not None for s in excs + inhs):
            val = 0
            for e in excs:
                val |= e.val
            for i in inhs:
                val &= ~i.val
            for f in latch_inh:
                val &= ~self.x["state"][f]
            val &= self.mask
        return Sig(("n", n), L, val, name=label)

    def comp(self, s, label=None, kind="not"):
        """NOT of a signal, reused if it exists: a NOT gate (excited by OP, inhibited by it);
        for the Q of a flip-flop, ¬Q (excited by OP, inhibited by the latch)."""
        if s is None:
            return self.ref()
        if len(self.net.input_sources) == 1:
            self.ref()                              # the input itself: costs nothing
        if self.is_one(s):
            return None
        if s.comp is None:
            if self.ffl(s):
                c = self.neuron(label or s.name + "̄", kind, self.ref(), [], latch_inh=[s.ff])
            else:                                   # lazy NOT gate: a neuron only if needed
                val = (~s.val & self.mask) if s.val is not None and self.mask is not None else None
                c = Sig(None, None, val, name=label or "¬" + s.name, neg=s)
            s.comp, c.comp = c, s
        return s.comp

    def rel(self, d, x):
        """d ∧ ¬x: one neuron excited by d and inhibited by x, the complement of x relative
        to d (an inhibition-based AND driven by d needs no NOT gate with it)."""
        key = (id(d), id(x))
        if key not in self._rel:
            self._rel[key] = self.neuron(f"{d.name}∧¬{x.name}", "and", d, [x])
        return self._rel[key]

    def exclusive(self, a, b):
        return a.val is not None and b.val is not None and not (a.val & b.val)

    # ------------------------------------------------------------------ gates
    def AND(self, xs, name, kind="and", latch_inh=()):
        """Inhibition-based AND: excited by one input (the driver), inhibited by the
        complement of each other input (one already in the network, or relative to the driver)."""
        if any(x is None for x in xs):
            return None
        xs = [x for x in dict.fromkeys(xs) if not self.is_one(x)]
        if not xs:
            return self.neuron(name, kind, self.ref(), [], latch_inh) if latch_inh else self.ref()
        negs = [x for x in xs if self.negl(x)]       # NOT gates: inhibited by what they negate
        pos = [x for x in xs if not self.negl(x)]
        if not pos:                                   # only negated inputs: a NOR gate
            return self.neuron(name, kind, self.ref(), [x.neg for x in negs], latch_inh)
        order = sorted(pos, key=lambda x: (self.lazy(x), x.comp is not None))
        drv, rest = order[0], order[1:]
        inh = [x.comp if x.comp is not None and not self.lazy(x.comp) else self.rel(drv, x) for x in rest]
        return self.neuron(name, kind, drv, inh + [x.neg for x in negs], latch_inh)

    def NOR(self, xs, name, kind="nor"):
        xs = [x for x in xs if x is not None]
        if any(self.is_one(x) for x in xs):
            return None
        return self.neuron(name, kind, self.ref(), xs)

    def OR(self, xs, name, forced=False):
        """A single neuron when the inputs are never 1 together. Otherwise the cheaper of the
        priority OR of the alternative OR gate (input k inhibited by the inputs before it
        that can be 1 with it) and the inhibition-based OR (a NOR gate and its NOT)."""
        xs = list(dict.fromkeys(x for x in xs if x is not None))
        if any(self.is_one(x) for x in xs):
            return self.ref()
        if len(xs) <= 1:
            return xs[0] if xs else None
        if forced or all(self.exclusive(a, b) for k, a in enumerate(xs) for b in xs[k + 1:]):
            return self.neuron(name, "or", None, [], excs=xs)
        xs.sort(key=lambda x: self.lazy(x))
        prio = [[y for y in xs[:k] if not self.exclusive(x, y)] for k, x in enumerate(xs)]
        # cost as (neurons, synapses); OP is counted when it is not in the network yet
        n, m = len(xs), len(self.net.input_sources)
        cost_alt = (sum(1 for p in prio if p) + 1, sum(1 + len(p) for p in prio if p) + n)
        op = (0, 0) if self._ref is not None or m <= 1 else (m + 1, 2 * m + m * (m - 1) // 2)
        cost_inh = (2 + op[0], n + 3 + op[1])
        if cost_alt <= cost_inh:
            terms = [x if not p else self.neuron(f"{name} ({x.name} first)", "and", x, p) for x, p in zip(xs, prio)]
            return self.neuron(name, "or", None, [], excs=terms)
        nor = self.NOR(xs, name + " NOR")
        out = self.neuron(name, "or", self.ref(), [nor])
        out.comp, nor.comp = nor, out
        return out

    def XOR2(self, a, b, name):
        if a is None or b is None:
            return b if a is None else a
        if self.is_one(a) or self.is_one(b):
            return self.comp(b if self.is_one(a) else a)
        if a is b:
            return None
        if self.lazy(a):
            a, b = b, a
        if self.lazy(a):
            self.need(a)
        t1, t2 = self.rel(a, b), self.rel(self.need(b), a)
        return self.OR([t1, t2], name, forced=True)

    def gate(self, comp, ins):
        t, name = comp["type"], C.label(comp)
        if t == "BUF":
            return ins[0]
        if t == "NOT":
            return self.comp(ins[0], name)
        if t == "AND":
            return self.AND(ins, name)
        if t == "NAND":
            return self.comp(self.AND(ins, name + " AND"), name)
        if t == "OR":
            return self.OR(ins, name)
        if t == "NOR":
            return self.NOR(ins, name)
        if t in ("XOR", "XNOR"):
            acc = ins[0]
            for k, b in enumerate(ins[1:]):
                acc = self.XOR2(acc, b, name if k == len(ins) - 2 and t == "XOR" else f"{name}.{k + 1}")
            return acc if t == "XOR" else self.comp(acc, name)
        if t == "MUX":
            a, b, s = ins
            if s is None or self.is_one(s):
                return a if s is None else b
            t0 = self.rel(self.need(a), s) if a is not None else None
            t1 = self.AND([b, s], f"{name} (b∧s)")
            return self.OR([t0, t1], name, forced=True)
        raise ValueError(t)

    # ------------------------------------------------------------------ build
    def build(self) -> Netlist:
        c, net = self.c, self.net
        drv = C.drivers(c)
        order, _ = C.topo_order(c)
        self._in_comp = {}
        for x in c["components"]:
            if x["type"] == "INPUT":
                net.input_sources[x["label"]] = net.add_source(x["label"], "input", x["label"], comp=x["id"])
                self._in_comp[x["label"]] = x["id"]
                self.sig[(x["id"], "q")] = Sig(("src", net.input_sources[x["label"]]), 0,
                                               self.x["inputs"][x["label"]] if self.x else None, name=x["label"])
        ffs = [x for x in c["components"] if x["type"] in C.FLIPFLOPS]
        used = {tuple(w["from"]) for w in c["wires"]}
        for f in ffs:                                   # latches (Fig. 1d)
            fid, name = f["id"], C.label(f)
            self.cur = fid
            n1 = net.add_neuron(f"{name}.N1", "latch", comp=fid)
            n2 = net.add_neuron(f"{name}.N2", "latch", comp=fid)
            n3 = net.add_neuron(f"{name}.N3", "latch", comp=fid)
            self.latch[fid] = (n1, n2, n3)
            for a, b, r in ((n1, n2, "exc"), (n2, n3, "exc"), (n3, n2, "exc"),
                            (n1, n1, "inh"), (n2, n1, "inh"), (n3, n1, "inh")):
                net.connect(("n", a), b, r, 1)
            if f["init"]:
                if net.init_source is None:
                    net.init_source = net.add_source("init", "init")
                net.connect(("src", net.init_source), n1, "exc", 1)
            q = Sig(None, None, self.x["state"][fid] if self.x else None, name=f"{name}.Q", ff=fid)
            self.sig[(fid, "q")] = q
            if (fid, "qn") in used:
                self.sig[(fid, "qn")] = self.comp(q)
        get = lambda cid, p: self.sig.get(drv.get((cid, p)))
        for cid in order:                               # combinational part, in evaluation order
            x, t = self.byid[cid], self.byid[cid]["type"]
            self.cur = cid
            if t == "INPUT":
                pass                                    # created above
            elif t == "CONST0":
                self.sig[(cid, "q")] = None
            elif t == "CONST1":
                self.sig[(cid, "q")] = self.ref()
            elif t != "OUTPUT":
                self.sig[(cid, "y")] = self.gate(x, [get(cid, p) for p in C.ports(x)[0]])
        pulses = {}
        for f in ffs:                                   # Set and Reset of the flip-flops
            fid, name, t = f["id"], C.label(f), f["type"]
            self.cur = fid
            g = lambda p: get(fid, p)
            q = self.sig[(fid, "q")]
            if t == "SR":
                st, rs = g("s"), g("r")
                if st is not None and rs is not None and not self.exclusive(st, rs):
                    rs = self.rel(self.need(rs), st)          # R∧¬S: set-dominant
            elif t == "D":
                ck, d = g("c"), g("d")
                if self.lazy(ck):
                    self.need(ck)
                rs = self.rel(ck, d) if ck is not None else None   # C∧¬D
                st = self.AND([ck, d], f"{name} set (C∧D)", "set") if ck is not None else None
            else:
                a = g("t") if t == "T" else self.AND([g("c"), g("j")], f"{name} C∧J")
                b = g("t") if t == "T" else self.AND([g("c"), g("k")], f"{name} C∧K")
                for s in (a, b):
                    self.need(s)
                st = self.neuron(f"{name} set", "set", a, [], latch_inh=[fid]) if a is not None else None
                if b is None:
                    rs = None
                elif q.comp is not None:
                    rs = self.neuron(f"{name} reset", "reset", b, [q.comp])
                else:                                                     # b ∧ Q = b ∧ ¬(b ∧ ¬Q)
                    nb = st if b is a else self.neuron(f"{name} {b.name}∧¬Q", "and", b, [], latch_inh=[fid])
                    rs = self.neuron(f"{name} reset", "reset", b, [nb])
            for p in (st, rs):
                if p is not None:
                    self.need(p)
            pulses[fid] = (st, rs)
        for x in c["components"]:                       # outputs that need a pulse (before the latches)
            src = drv.get((x["id"], "a")) if x["type"] == "OUTPUT" else None
            if src and not (self.byid[src[0]]["type"] in C.FLIPFLOPS and src[1] == "q") and self.sig.get(src):
                self.need(self.sig[src])
        self.ff_level = {}
        for f in ffs:                                   # connect them, once every reader is known
            fid = f["id"]
            st, rs = pulses[fid]
            ps = [p for p in (st, rs) if p is not None]
            # the latch takes the new state after every neuron that reads it for this event
            Ls = max([p.level for p in ps] + [r - 1 for r in self.readers.get(fid, [])] + [1])
            n1, n2, n3 = self.latch[fid]
            if st is not None:
                net.connect(st.ref, n1, "exc", Ls + 1 - st.level)
            if rs is not None:
                net.connect(rs.ref, n2, "inh", Ls + 1 - rs.level)
                net.connect(rs.ref, n3, "inh", Ls + 1 - rs.level)
            net.neurons[n1]["level"] = Ls + 1
            net.neurons[n2]["level"] = net.neurons[n3]["level"] = Ls + 2
            self.ff_level[fid] = Ls
        self.cur = None
        self._probes(drv)
        # least spacing of the events: the state a flip-flop takes at an event (in its latch
        # Ls + 1 steps later) must be there when the next event reads it
        net.min_gap = max([1] + [self.ff_level[f] + 2 - r for f, rs in self.readers.items() for r in rs])
        unit_delays(net)
        net.info = dict(explored=bool(self.x), combos=self.x["combos"] if self.x else None,
                        states=self.x["states"] if self.x else None, uses_op=net.op is not None)
        return net

    def _probes(self, drv):
        net = self.net
        for x in self.c["components"]:
            if x["type"] != "OUTPUT":
                continue
            src = drv.get((x["id"], "a"))
            pr = dict(name=x["label"], comp=x["id"])
            if src and self.byid[src[0]]["type"] in C.FLIPFLOPS and src[1] == "q":
                Ls = self.ff_level[src[0]]
                pr.update(kind="state", neurons=list(self.latch[src[0]]), on=Ls + 1, off=Ls)
            else:
                s = self.sig.get(src) if src else None
                if s is not None:
                    self.need(s)
                pr.update(kind="pulse", ref=list(s.ref) if s is not None else None,
                          level=s.level if s is not None else None)
            net.probes.append(pr)


def build(circuit: dict) -> Netlist:
    return Compiler(circuit).build()


def summary(net: Netlist) -> dict:
    c = net.counts()
    c.update(min_gap=net.min_gap, **net.info)
    return c


# -------------------------------------------------------------------------- layout
COL_DX, ROW_DY, X0 = 130, 64, 70


def layout(net: Netlist, circuit: dict) -> dict:
    """Positions of the spike sources and neurons for the Network tab: one column per level
    (the step after an input event at which the neuron fires), and in each column the
    neurons in the vertical order of their components in the circuit."""
    c = C.normalise(circuit)
    cy = {x["id"]: x["y"] * 1.25 for x in c["components"]}
    ys = [v for v in cy.values()] or [0]
    top = min(ys) - 90
    cy["__op__"] = top
    items = [("s", k, 0, cy.get(s.get("comp"), max(ys) + 120)) for k, s in enumerate(net.sources)]
    for i, n in enumerate(net.neurons):
        want = cy.get(n.get("comp"), top)
        if n["kind"] == "latch":
            want += {"N1": -20, "N2": 30, "N3": 30}.get(n["label"].rsplit(".", 1)[-1], 0)
        items.append(("n", i, max(n.get("level", 0), 1), want))
    cols = {}
    for it in items:
        cols.setdefault(it[2], []).append(it)
    pos = {}
    for lvl, col in cols.items():
        col.sort(key=lambda t: (t[3], t[0] != "s", t[1]))
        y = -1e9
        for kind, idx, _, want in col:
            y = max(want, y + ROW_DY)
            pos[(kind, idx)] = (X0 + lvl * COL_DX, round(y))
    return pos
