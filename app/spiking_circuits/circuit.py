"""Digital circuits: data model, validation, reference evaluation and exact exploration.

A circuit is a plain JSON-compatible dict, which is what the Design tab sends and
what is saved to disk (inside a project, see ``project.py``)::

    {
      "name": "Half adder",
      "components": [
        {"id": "c1", "type": "INPUT", "label": "A", "x": 80, "y": 100},
        {"id": "c3", "type": "XOR", "n": 2, "label": "G1", "x": 260, "y": 100},
        {"id": "c5", "type": "OUTPUT", "label": "S", "x": 420, "y": 100}
      ],
      "wires": [
        {"id": "w1", "from": ["c1", "q"], "to": ["c3", "i0"]}
      ]
    }

A wire goes from an output port of a component to an input port of another one. An
output port may feed any number of input ports; an input port has a single driver.

Spiking semantics (the spiking Boolean computing paradigm of the papers): a signal is 1
at a time step when it carries a spike. The circuit is evaluated on every *input event*,
a time step in which at least one input spikes; the inputs that do not spike are 0.
Without input spikes nothing is computed (there is no constant spike source), so an
output that would be 1 with every input at 0 never spikes. Flip-flops keep their state
between events and change it only at the events: SR (set-dominant), D and JK (clocked by
their C input: an event in which C spikes), and T (toggles at every event in which T
spikes).
"""

from __future__ import annotations

import copy
import itertools

# ports of every component type: (inputs, outputs)
GATES = ("AND", "OR", "NAND", "NOR", "XOR", "XNOR")
FLIPFLOPS = ("SR", "D", "T", "JK")
FIXED_PORTS = {
    "INPUT": ([], ["q"]),
    "OUTPUT": (["a"], []),
    "CONST0": ([], ["q"]),
    "CONST1": ([], ["q"]),
    "BUF": (["a"], ["y"]),
    "NOT": (["a"], ["y"]),
    "MUX": (["a", "b", "s"], ["y"]),          # y = b when s, else a
    "SR": (["s", "r"], ["q", "qn"]),
    "D": (["d", "c"], ["q", "qn"]),
    "T": (["t"], ["q", "qn"]),
    "JK": (["j", "k", "c"], ["q", "qn"]),
}
TYPES = set(FIXED_PORTS) | set(GATES)
MIN_N, MAX_N = 2, 8
LABEL_PREFIX = {"INPUT": "", "OUTPUT": "Y", "SR": "FF", "D": "FF", "T": "FF", "JK": "FF", "MUX": "M"}

# limits of the exact exploration (every reachable state and every input event)
MAX_EXPLORE_INPUTS = 12
MAX_EXPLORE_STATES = 4096
MAX_EXPLORE_COMBOS = 60000


def ports(comp: dict) -> tuple[list[str], list[str]]:
    t = comp["type"]
    if t in GATES:
        return [f"i{k}" for k in range(comp.get("n", 2))], ["y"]
    return FIXED_PORTS[t]


# --------------------------------------------------------------------------
# Normalisation
# --------------------------------------------------------------------------

def normalise(circuit: dict) -> dict:
    """A cleaned deep copy with defaults filled in. Unknown component types are dropped,
    and so are wires that point to missing components or ports."""
    c = copy.deepcopy(circuit or {})
    c["name"] = str(c.get("name") or "Circuit")
    comps, used = [], set()
    for k, x in enumerate(c.get("components", [])):
        x = dict(x)
        if x.get("type") not in TYPES:
            continue
        x["id"] = str(x.get("id") or f"c{k}")
        if x["id"] in used:
            continue
        used.add(x["id"])
        if x["type"] in GATES:
            x["n"] = max(MIN_N, min(MAX_N, int(x.get("n", 2) or 2)))
        if x["type"] in FLIPFLOPS:
            x["init"] = 1 if x.get("init") in (1, True, "1") else 0
        x["label"] = str(x.get("label") if x.get("label") is not None else "").strip()
        x["x"] = float(x.get("x", 0) or 0)
        x["y"] = float(x.get("y", 0) or 0)
        comps.append(x)
    c["components"] = comps
    byid = {x["id"]: x for x in comps}
    wires = []
    for k, w in enumerate(c.get("wires", [])):
        w = dict(w)
        try:
            (a, pa), (b, pb) = w["from"], w["to"]
        except (KeyError, TypeError, ValueError):
            continue
        if a not in byid or b not in byid:
            continue
        if pa not in ports(byid[a])[1] or pb not in ports(byid[b])[0]:
            continue
        w["from"], w["to"] = [str(a), str(pa)], [str(b), str(pb)]
        w["id"] = str(w.get("id") or f"w{k}")
        wires.append(w)
    c["wires"] = wires
    return c


def label(comp: dict) -> str:
    """Name shown for a component (its label, or its type and id)."""
    return comp.get("label") or f"{comp['type']} {comp['id']}"


def inputs_of(c: dict) -> list[str]:
    return [x["label"] for x in c["components"] if x["type"] == "INPUT"]


def drivers(c: dict) -> dict:
    """(component id, input port) -> (component id, output port) of its driver (the first
    wire, if there are several: ``validate`` reports them)."""
    out = {}
    for w in c["wires"]:
        out.setdefault(tuple(w["to"]), tuple(w["from"]))
    return out


def topo_order(c: dict) -> tuple[list[str] | None, list[str]]:
    """Combinational components in evaluation order (flip-flops break the loops: their
    outputs are their state). Returns (order, ids in a combinational loop)."""
    byid = {x["id"]: x for x in c["components"]}
    comb = [x["id"] for x in c["components"] if x["type"] not in FLIPFLOPS]
    deps = {cid: set() for cid in comb}
    for (dst, _), (src, _) in drivers(c).items():
        if dst in deps and byid[src]["type"] not in FLIPFLOPS:
            deps[dst].add(src)
    order, done, loop = [], set(), []
    state = {}

    def visit(n, stack):
        if state.get(n) == 2:
            return True
        if state.get(n) == 1:
            loop.extend(stack[stack.index(n):])
            return False
        state[n] = 1
        stack.append(n)
        ok = all(visit(m, stack) for m in sorted(deps[n]))
        stack.pop()
        state[n] = 2
        order.append(n)
        return ok

    for n in comb:
        if not visit(n, []):
            return None, sorted(set(loop))
    return order, []


# --------------------------------------------------------------------------
# Validation
# --------------------------------------------------------------------------

def validate(circuit: dict) -> tuple[list[str], list[str]]:
    """(errors, warnings), ready to show in the UI."""
    c = normalise(circuit)
    errors, warnings = [], []
    byid = {x["id"]: x for x in c["components"]}
    ins = [x for x in c["components"] if x["type"] == "INPUT"]
    outs = [x for x in c["components"] if x["type"] == "OUTPUT"]
    if not ins:
        errors.append("Add at least one input: the circuit only computes when input spikes arrive.")
    for kind, group in (("input", ins), ("output", outs)):
        names = [x["label"] for x in group]
        if any(not n for n in names):
            errors.append(f"Every {kind} needs a name.")
        dup = sorted({n for n in names if n and names.count(n) > 1})
        if dup:
            errors.append(f"Two {kind}s have the same name: {', '.join(dup)}.")
    count = {}
    for w in c["wires"]:
        count[tuple(w["to"])] = count.get(tuple(w["to"]), 0) + 1
    for (cid, p), k in count.items():
        if k > 1:
            errors.append(f"{label(byid[cid])}: the input {p} has {k} wires; an input takes a single one.")
    drv = drivers(c)
    for x in c["components"]:
        if x["type"] == "OUTPUT":
            if (x["id"], "a") not in drv:
                warnings.append(f"Output {x['label'] or x['id']} is not connected.")
            continue
        missing = [p for p in ports(x)[0] if (x["id"], p) not in drv]
        if missing:
            errors.append(f"{label(x)}: connect the input{'s' if len(missing) > 1 else ''} {', '.join(missing)}.")
    order, loop = topo_order(c)
    if order is None:
        errors.append("Combinational loop through " + ", ".join(label(byid[i]) for i in loop)
                      + ": a feedback path must go through a flip-flop.")
    used = {tuple(w["from"]) for w in c["wires"]}
    for x in c["components"]:
        if x["type"] in ("INPUT", "OUTPUT", "CONST0", "CONST1"):
            if x["type"] == "INPUT" and (x["id"], "q") not in used:
                warnings.append(f"Input {x['label'] or x['id']} is not used.")
            continue
        if x["type"] not in FLIPFLOPS and not any((x["id"], p) in used for p in ports(x)[1]):
            warnings.append(f"The output of {label(x)} is not used.")
    if not outs and c["components"]:
        warnings.append("Add an output to see the result of the circuit in Simulate.")
    return errors, warnings


def notes(circuit: dict) -> list[str]:
    """Remarks on how the spiking network will interpret the circuit."""
    c = normalise(circuit)
    errors, _ = validate(c)
    if errors:
        return []
    out = []
    ins = inputs_of(c)
    comb = not any(x["type"] in FLIPFLOPS for x in c["components"])
    if comb and len(ins) <= 16:
        vals = evaluate(c, set(), {})
        ones = [x["label"] for x in c["components"] if x["type"] == "OUTPUT"
                and vals.get((x["id"], "a"))]
        if ones:
            out.append(f"{', '.join(ones)} would be 1 with every input at 0, but without input spikes nothing "
                       "is computed: {} never spike{} then.".format("they" if len(ones) > 1 else "it",
                                                                  "" if len(ones) > 1 else "s"))
    if any(x["type"] in ("D", "JK") for x in c["components"]):
        out.append("D and JK flip-flops change only at the input events in which their clock C spikes.")
    if any(x["type"] == "SR" for x in c["components"]):
        out.append("SR flip-flops are set-dominant: S and R together set them.")
    return out


# --------------------------------------------------------------------------
# Reference evaluation
# --------------------------------------------------------------------------

def gate(t: str, v: list[bool]) -> bool:
    if t == "AND":
        return all(v)
    if t == "OR":
        return any(v)
    if t == "NAND":
        return not all(v)
    if t == "NOR":
        return not any(v)
    if t == "XOR":
        return sum(v) % 2 == 1
    if t == "XNOR":
        return sum(v) % 2 == 0
    raise ValueError(t)


def evaluator(c: dict, order: list | None = None):
    """A fast ``evaluate`` for one circuit (its wiring resolved once): f(on, state) -> values."""
    if order is None:
        order, _ = topo_order(c)
    byid = {x["id"]: x for x in c["components"]}
    drv = drivers(c)
    ffs = [(x["id"], x.get("init", 0)) for x in c["components"] if x["type"] in FLIPFLOPS]
    steps = []
    for cid in order:
        x, t = byid[cid], byid[cid]["type"]
        srcs = [drv.get((cid, p)) for p in ports(x)[0]]
        steps.append((cid, t, x["label"], srcs))
    ff_in = [(x["id"], p, drv.get((x["id"], p))) for x in c["components"] if x["type"] in FLIPFLOPS
             for p in ports(x)[0]]

    def run(on, state):
        val = {}
        for i, init in ffs:
            q = bool(state.get(i, init))
            val[(i, "q")], val[(i, "qn")] = q, not q
        g = val.get
        for cid, t, lab, srcs in steps:
            v = [bool(g(s, False)) if s else False for s in srcs]
            if t == "INPUT":
                val[(cid, "q")] = lab in on
            elif t in ("CONST0", "CONST1"):
                val[(cid, "q")] = t == "CONST1"
            elif t == "OUTPUT":
                val[(cid, "a")] = v[0]
            elif t == "BUF":
                val[(cid, "y")] = v[0]
            elif t == "NOT":
                val[(cid, "y")] = not v[0]
            elif t == "MUX":
                val[(cid, "y")] = v[1] if v[2] else v[0]
            else:
                val[(cid, "y")] = gate(t, v)
        for i, p, s in ff_in:
            val[(i, p)] = bool(g(s, False)) if s else False
        return val
    return run


def evaluate(c: dict, on: set, state: dict, order: list | None = None) -> dict:
    """Value of every port, {(component id, port): bool}, for the inputs that spike (``on``)
    and the flip-flop states ``state`` ({id: bool}, the state before the event)."""
    if order is None:
        order, _ = topo_order(c)
    byid = {x["id"]: x for x in c["components"]}
    drv = drivers(c)
    val = {}
    for x in c["components"]:
        if x["type"] in FLIPFLOPS:
            q = bool(state.get(x["id"], x.get("init", 0)))
            val[(x["id"], "q")], val[(x["id"], "qn")] = q, not q

    def get(cid, p):
        src = drv.get((cid, p))
        return bool(val.get(src, False)) if src else False

    for cid in order:
        x, t = byid[cid], byid[cid]["type"]
        if t == "INPUT":
            val[(cid, "q")] = x["label"] in on
        elif t in ("CONST0", "CONST1"):
            val[(cid, "q")] = t == "CONST1"
        elif t == "OUTPUT":
            val[(cid, "a")] = get(cid, "a")
        elif t == "BUF":
            val[(cid, "y")] = get(cid, "a")
        elif t == "NOT":
            val[(cid, "y")] = not get(cid, "a")
        elif t == "MUX":
            val[(cid, "y")] = get(cid, "b") if get(cid, "s") else get(cid, "a")
        else:
            val[(cid, "y")] = gate(t, [get(cid, p) for p in ports(x)[0]])
    for x in c["components"]:                      # inputs of the flip-flops (for next_state)
        if x["type"] in FLIPFLOPS:
            for p in ports(x)[0]:
                val[(x["id"], p)] = get(x["id"], p)
    return val


def next_state(c: dict, val: dict, state: dict) -> dict:
    out = {}
    for x in c["components"]:
        t, i = x["type"], x["id"]
        if t not in FLIPFLOPS:
            continue
        q = bool(state.get(i, x.get("init", 0)))
        g = lambda p: val[(i, p)]
        if t == "SR":
            q = True if g("s") else False if g("r") else q
        elif t == "D":
            q = g("d") if g("c") else q
        elif t == "T":
            q = (not q) if g("t") else q
        elif t == "JK":
            if g("c"):
                q = (g("j") and not q) or (not g("k") and q)
        out[i] = q
    return out


def initial_state(c: dict) -> dict:
    return {x["id"]: bool(x.get("init", 0)) for x in c["components"] if x["type"] in FLIPFLOPS}


def run_reference(circuit: dict, events: list) -> dict:
    """Process the input events [(step, set of inputs that spike)] in order. Returns, for
    each event, the outputs (``outputs``: {name: bool}) and the flip-flop states before and
    after it (``before``, ``after``: {id: bool})."""
    c = normalise(circuit)
    order, _ = topo_order(c)
    state = initial_state(c)
    outs = [x for x in c["components"] if x["type"] == "OUTPUT"]
    res = dict(outputs=[], before=[], after=[], values=[])
    for _, on in events:
        val = evaluate(c, set(on), state, order)
        res["before"].append(dict(state))
        res["outputs"].append({x["label"]: val[(x["id"], "a")] for x in outs})
        res["values"].append(val)
        state = next_state(c, val, state)
        res["after"].append(dict(state))
    return res


def truth_table(circuit: dict, max_inputs: int = 6) -> dict | None:
    """Truth table of a combinational circuit (no flip-flops) with few inputs."""
    c = normalise(circuit)
    if validate(c)[0] or any(x["type"] in FLIPFLOPS for x in c["components"]):
        return None
    ins = inputs_of(c)
    if not ins or len(ins) > max_inputs:
        return None
    order, _ = topo_order(c)
    outs = [x for x in c["components"] if x["type"] == "OUTPUT"]
    rows = []
    for bits in itertools.product((0, 1), repeat=len(ins)):
        on = {n for n, b in zip(ins, bits) if b}
        val = evaluate(c, on, {}, order)
        rows.append(dict(inputs=list(bits), outputs=[int(val[(x["id"], "a")]) for x in outs],
                         event=any(bits)))
    return dict(inputs=ins, outputs=[x["label"] for x in outs], rows=rows)


# --------------------------------------------------------------------------
# Exact exploration
# --------------------------------------------------------------------------

def explore(circuit: dict) -> dict | None:
    """Every combination of a reachable flip-flop state and an input event, as bit vectors:
    bit k of ``inputs[name]`` (``state[id]``) says whether that input spikes (that flip-flop
    is 1) in combination k. The network builder computes from them, exactly, which signals
    can never be 1 together. None when the circuit is too large to explore."""
    c = normalise(circuit)
    if validate(c)[0]:
        return None
    ins = inputs_of(c)
    if len(ins) > MAX_EXPLORE_INPUTS:
        return None
    order, _ = topo_order(c)
    ev_fn = evaluator(c, order)
    ffs = [x["id"] for x in c["components"] if x["type"] in FLIPFLOPS]
    events = [frozenset(n for n, b in zip(ins, bits) if b)
              for bits in itertools.product((0, 1), repeat=len(ins)) if any(bits)]
    start = tuple(initial_state(c)[i] for i in ffs)
    seen, todo = {start}, [start]
    while todo:
        st = todo.pop()
        sd = dict(zip(ffs, st))
        for ev in events:
            nxt = next_state(c, ev_fn(ev, sd), sd)
            key = tuple(nxt[i] for i in ffs)
            if key not in seen:
                if len(seen) >= MAX_EXPLORE_STATES:
                    return None
                seen.add(key)
                todo.append(key)
    if len(seen) * len(events) > MAX_EXPLORE_COMBOS:
        return None
    inp = {n: 0 for n in ins}
    stb = {i: 0 for i in ffs}
    k = 0
    for st in sorted(seen):
        for ev in events:
            for n in ev:
                inp[n] |= 1 << k
            for i, q in zip(ffs, st):
                if q:
                    stb[i] |= 1 << k
            k += 1
    return dict(inputs=inp, state=stb, mask=(1 << k) - 1, combos=k, states=len(seen))
