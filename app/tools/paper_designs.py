"""Circuits of the spiking designs published by the authors, rebuilt in the Spiking circuits
builder to compare the networks that it generates with the published ones.

    python tools/paper_designs.py           # writes designs/papers/*.json, checks and counts them

Every circuit is checked as in the tests (spike-exact match with the circuit on the ideal
simulator and no overexcitation), and its size is printed: neurons, synapses (excitatory /
inhibitory) and the minimum spacing of the input events.
"""

from __future__ import annotations

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "tests"))

from spiking_circuits import circuit as C  # noqa: E402
from spiking_circuits import netdoc  # noqa: E402
from test_core import check  # noqa: E402

OUT = os.path.join(os.path.dirname(HERE), "designs", "papers")


class B:
    """Tiny builder: signals are (component id, port)."""

    def __init__(self, name, description=""):
        self.name, self.description = name, description
        self.comps, self.wires, self.k = [], [], 0

    def _id(self, p):
        self.k += 1
        return f"{p}{self.k}"

    def inp(self, label):
        c = dict(id=self._id("in"), type="INPUT", label=label)
        self.comps.append(c)
        return (c["id"], "q")

    def wire(self, sig, cid, port):
        self.wires.append({"id": f"w{len(self.wires) + 1}", "from": list(sig), "to": [cid, port]})

    def g(self, t, *xs, label=None):
        c = dict(id=self._id("g"), type=t, label=label or "")
        if t in C.GATES:
            c["n"] = len(xs)
            ports = [f"i{k}" for k in range(len(xs))]
        elif t == "MUX":
            ports = ["a", "b", "s"]
        else:
            ports = ["a"]
        self.comps.append(c)
        for s, p in zip(xs, ports):
            self.wire(s, c["id"], p)
        return (c["id"], "y")

    def ff(self, kind, label, init=0, **ins):
        c = dict(id=self._id("ff"), type=kind, label=label, init=init)
        self.comps.append(c)
        for p, s in ins.items():
            if s is not None:
                self.wire(s, c["id"], p)
        return c["id"]

    def out(self, label, sig):
        c = dict(id=self._id("out"), type="OUTPUT", label=label)
        self.comps.append(c)
        self.wire(sig, c["id"], "a")

    def circuit(self):
        # columns by depth (flip-flops break the loops), rows in order of creation
        drv = {}
        for w in self.wires:
            drv.setdefault(w["to"][0], []).append(w["from"][0])
        byid = {c["id"]: c for c in self.comps}
        depth = {}

        def d(cid, seen=()):
            if cid in depth:
                return depth[cid]
            c = byid[cid]
            if c["type"] == "INPUT":
                v = 0
            elif cid in seen:
                return 0
            else:
                v = 1 + max([d(x, seen + (cid,)) for x in drv.get(cid, [])] or [0])
            depth[cid] = v
            return v

        for c in self.comps:
            d(c["id"])
        top = max(depth.values()) + 1
        rows = {}
        for c in self.comps:
            col = top if c["type"] == "OUTPUT" else depth[c["id"]]
            r = rows.get(col, 0)
            rows[col] = r + 1
            c["x"], c["y"] = 80 + 170 * col, 80 + 110 * r
        return dict(components=self.comps, wires=self.wires)

    def project(self):
        return {"format": "spiking-circuits", "version": 1, "name": self.name,
                "description": self.description, "circuit": self.circuit(), "network": None}


# ---------------------------------------------------------------- sPyBlocks (IJCNN 2022, memory paper)
def gate(t, n=2):
    b = B(f"{t}{n}", f"{n}-input {t} gate")
    xs = [b.inp("ABCDEFGH"[k]) for k in range(n)]
    b.out("Y", b.g(t, *xs))
    return b


def mux2():
    b = B("Multiplexer 2:1", "Y = S ? I1 : I0")
    i0, i1, s = b.inp("I0"), b.inp("I1"), b.inp("S")
    b.out("Y", b.g("MUX", i0, i1, s))
    return b


def mux4():
    b = B("Multiplexer 4:1 (decoder + AND + OR, as sPyBlocks)", "Y = I[S1 S0]")
    i = [b.inp(f"I{k}") for k in range(4)]
    s0, s1 = b.inp("S0"), b.inp("S1")
    n0, n1 = b.g("NOT", s0), b.g("NOT", s1)
    sel = [(n1, n0), (n1, s0), (s1, n0), (s1, s0)]
    ands = [b.g("AND", i[k], *sel[k]) for k in range(4)]
    b.out("Y", b.g("OR", *ands))
    return b


def mux4_tree():
    b = B("Multiplexer 4:1 (tree of 2:1 multiplexers)", "Y = I[S1 S0]")
    i = [b.inp(f"I{k}") for k in range(4)]
    s0, s1 = b.inp("S0"), b.inp("S1")
    b.out("Y", b.g("MUX", b.g("MUX", i[0], i[1], s0), b.g("MUX", i[2], i[3], s0), s1))
    return b


def decoder2():
    b = B("Decoder 2 to 4 with enable", "Dk = E and (S1 S0 == k): E plays the role of the constant spike source")
    e, s0, s1 = b.inp("E"), b.inp("S0"), b.inp("S1")
    n0, n1 = b.g("NOT", s0), b.g("NOT", s1)
    for k, (x1, x0) in enumerate([(n1, n0), (n1, s0), (s1, n0), (s1, s0)]):
        b.out(f"D{k}", b.g("AND", e, x1, x0))
    return b


def encoder4():
    b = B("Encoder 4 to 2", "Y1 Y0 = index of the input that spikes (one at a time)")
    i = [b.inp(f"I{k}") for k in range(4)]
    b.out("Y0", b.g("OR", i[1], i[3]))
    b.out("Y1", b.g("OR", i[2], i[3]))
    return b


def latch(t):
    b = B(f"{t} latch", "set-dominant" if t == "SR" else "")
    if t == "SR":
        f = b.ff("SR", "L", s=b.inp("S"), r=b.inp("R"))
    else:
        f = b.ff("D", "L", d=b.inp("D"), c=b.inp("C"))
    b.out("Q", (f, "q"))
    return b


def memory(words=2, bits=2):
    b = B(f"Memory {words}x{bits}", "Write: W with address A and data D; read: R with address A")
    a, w, r = b.inp("A"), b.inp("W"), b.inp("R")
    d = [b.inp(f"D{j}") for j in range(bits)]
    na = b.g("NOT", a)
    we = [b.g("AND", w, na), b.g("AND", w, a)]
    m = [[b.ff("D", f"M{i}{j}", d=d[j], c=we[i]) for j in range(bits)] for i in range(words)]
    for j in range(bits):                 # read as in the paper: decoder-gated ANDs and an OR
        b.out(f"Q{j}", b.g("OR", b.g("AND", r, na, (m[0][j], "q")), b.g("AND", r, a, (m[1][j], "q"))))
    return b


# ---------------------------------------------------------------- spiking counter (EPS 2023)
def counter(n):
    b = B(f"{n}-bit counter", "Counts the spikes of Count (synchronous, T flip-flops)")
    c = b.inp("Count")
    qs, carry = [], c
    for k in range(n):
        f = b.ff("T", f"FF{k}", t=carry)
        qs.append((f, "q"))
        if k < n - 1:
            carry = b.g("AND", c, *qs)
    for k, q in enumerate(qs):
        b.out(f"Q{k}", q)
    return b


# ---------------------------------------------------------------- spiking ALU (AIS 2025)
def half_adder():
    b = B("Half adder", "S = A xor B, C = A and B")
    x, y = b.inp("A"), b.inp("B")
    b.out("S", b.g("XOR", x, y))
    b.out("C", b.g("AND", x, y))
    return b


def full_adder_into(b, x, y, cin):
    s1 = b.g("XOR", x, y)
    return b.g("XOR", s1, cin), b.g("OR", b.g("AND", x, y), b.g("AND", s1, cin))


def full_adder():
    b = B("Full adder", "S = A xor B xor Cin, Cout = majority")
    s, co = full_adder_into(b, b.inp("A"), b.inp("B"), b.inp("Cin"))
    b.out("S", s)
    b.out("Cout", co)
    return b


def adder(n=3):
    b = B(f"{n}-bit ripple-carry adder", "S = A + B")
    a = [b.inp(f"A{k}") for k in range(n)]
    bb = [b.inp(f"B{k}") for k in range(n)]
    s, c = b.g("XOR", a[0], bb[0]), b.g("AND", a[0], bb[0])
    b.out("S0", s)
    for k in range(1, n):
        s, c = full_adder_into(b, a[k], bb[k], c)
        b.out(f"S{k}", s)
    b.out(f"S{n}", c)
    return b


def alu(n=3):
    """Two operands of n bits; the opcode (Op1 Op0) chooses OR, XOR, AND or ADD."""
    b = B(f"ALU {n} bits", "Op1 Op0: 00 OR, 01 XOR, 10 AND, 11 ADD")
    a = [b.inp(f"A{k}") for k in range(n)]
    bb = [b.inp(f"B{k}") for k in range(n)]
    o0, o1 = b.inp("Op0"), b.inp("Op1")
    s, c = b.g("XOR", a[0], bb[0]), b.g("AND", a[0], bb[0])
    sums = [s]
    for k in range(1, n):
        s, c = full_adder_into(b, a[k], bb[k], c)
        sums.append(s)
    for k in range(n):
        u = [b.g("OR", a[k], bb[k]), b.g("XOR", a[k], bb[k]), b.g("AND", a[k], bb[k]), sums[k]]
        b.out(f"Y{k}", b.g("MUX", b.g("MUX", u[0], u[1], o0), b.g("MUX", u[2], u[3], o0), o1))
    b.out(f"Y{n}", b.g("AND", c, o0, o1))
    return b


def alu_units(n=3):
    """As the published ALU: every unit has its own outputs, enabled by the decoded opcode."""
    b = B(f"ALU {n} bits (one output per unit)", "Op1 Op0: 00 OR, 01 XOR, 10 AND, 11 ADD")
    a = [b.inp(f"A{k}") for k in range(n)]
    bb = [b.inp(f"B{k}") for k in range(n)]
    o0, o1 = b.inp("Op0"), b.inp("Op1")
    n0, n1 = b.g("NOT", o0), b.g("NOT", o1)
    s, c = b.g("XOR", a[0], bb[0]), b.g("AND", a[0], bb[0])
    sums = [s]
    for k in range(1, n):
        s, c = full_adder_into(b, a[k], bb[k], c)
        sums.append(s)
    sums.append(c)
    for k in range(n):
        b.out(f"OR{k}", b.g("AND", b.g("OR", a[k], bb[k]), n1, n0))
        b.out(f"XOR{k}", b.g("AND", b.g("XOR", a[k], bb[k]), n1, o0))
        b.out(f"AND{k}", b.g("AND", a[k], bb[k], o1, n0))
    for k, x in enumerate(sums):
        b.out(f"S{k}", b.g("AND", x, o1, o0))
    return b


DESIGNS = {
    "spyblocks_not": lambda: _not(),
    "spyblocks_and2": lambda: gate("AND"),
    "spyblocks_or2": lambda: gate("OR"),
    "spyblocks_xor2": lambda: gate("XOR"),
    "spyblocks_mux2": mux2,
    "spyblocks_mux4": mux4,
    "spyblocks_mux4_tree": mux4_tree,
    "spyblocks_decoder2": decoder2,
    "spyblocks_encoder4": encoder4,
    "spyblocks_sr_latch": lambda: latch("SR"),
    "spyblocks_d_latch": lambda: latch("D"),
    "spyblocks_memory_2x2": memory,
    "counter_2bit": lambda: counter(2),
    "counter_3bit": lambda: counter(3),
    "alu_and8": lambda: gate("AND", 8),
    "alu_or8": lambda: gate("OR", 8),
    "alu_half_adder": half_adder,
    "alu_full_adder": full_adder,
    "alu_adder_3bit": adder,
    "alu_3bit_mux": alu,
    "alu_3bit_units": alu_units,
}


def _not():
    b = B("NOT with enable", "Y = E and not A: E plays the role of OP, the event signal of the papers")
    e, x = b.inp("E"), b.inp("A")
    b.out("Y", b.g("AND", e, b.g("NOT", x)))
    return b


def main():
    os.makedirs(OUT, exist_ok=True)
    print(f"{'design':24} {'neurons':>7} {'synapses':>9} {'exc':>4} {'inh':>4} {'gap':>4} {'OP':>3}")
    for key, make in DESIGNS.items():
        p = make().project()
        with open(os.path.join(OUT, key + ".json"), "w", encoding="utf-8") as f:
            json.dump(p, f, indent=1)
        circ = p["circuit"]
        net = check(circ, n_events=80)
        doc, _ = netdoc.from_circuit(circ)
        cnt = netdoc.doc_counts(doc)
        print(f"{key:24} {cnt['neurons']:7} {cnt['synapses']:9} {cnt['excitatory']:4} {cnt['inhibitory']:4} "
              f"{net.min_gap:4} {'yes' if net.op is not None else 'no':>3}")


if __name__ == "__main__":
    main()
