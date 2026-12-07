"""Generated networks against the reference circuit, on the bundled designs and on random
circuits: every output spike as expected, and no neuron ever overexcited."""
import glob
import json
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))

from spiking_circuits import circuit as C                      # noqa: E402
from spiking_circuits import netdoc, pipeline                    # noqa: E402
from spiking_circuits.backends import simulate_ideal             # noqa: E402

COMB = ["AND", "OR", "NAND", "NOR", "XOR", "XNOR", "NOT", "BUF", "MUX"]


def random_circuit(rng, n_in=3, n_gates=8, n_ff=2, n_out=3, consts=True):
    comps, wires = [], []
    for k in range(n_in):
        comps.append(dict(id=f"i{k}", type="INPUT", label="ABCDEFGH"[k], x=0, y=80 * k))
    ffs = [dict(id=f"f{k}", type=rng.choice(C.FLIPFLOPS), label=f"FF{k}", init=rng.randint(0, 1), x=300, y=80 * k)
           for k in range(n_ff)]
    comps += ffs
    pool = [(f"i{k}", "q") for k in range(n_in)] + [(f["id"], p) for f in ffs for p in ("q", "qn")]
    if consts and rng.random() < 0.3:
        comps.append(dict(id="k1", type=rng.choice(["CONST0", "CONST1"]), x=0, y=-80))
        pool.append(("k1", "q"))
    for g in range(n_gates):
        t = rng.choice(COMB)
        c = dict(id=f"g{g}", type=t, label=f"G{g}", x=150, y=60 * g)
        if t in C.GATES:
            c["n"] = rng.choice([2, 2, 3])
        comps.append(c)
        for p in C.ports(c)[0]:
            a = rng.choice(pool)
            wires.append({"from": list(a), "to": [c["id"], p]})
        pool.append((c["id"], "y"))
    for f in ffs:
        for p in C.ports(f)[0]:
            wires.append({"from": list(rng.choice(pool)), "to": [f["id"], p]})
    for k in range(n_out):
        comps.append(dict(id=f"o{k}", type="OUTPUT", label=f"Y{k}", x=500, y=80 * k))
        wires.append({"from": list(rng.choice(pool[n_in:] or pool)), "to": [f"o{k}", "a"]})
    return dict(name="random", components=comps, wires=wires)


def overexcited(nl, trains, duration):
    """Steps in which a neuron receives two or more excitatory spikes."""
    spikes = simulate_ideal(nl, trains, duration)
    src = {}
    for k, s in enumerate(nl["sources"]):
        src[k] = trains.get(s["input"], []) if s["kind"] == "input" else [0]
    arrivals = {}
    for pre, post, rec, d in nl["conns"]:
        if rec != "exc":
            continue
        times = src[pre[1]] if pre[0] == "src" else spikes.get(pre[1], [])
        for t in times:
            key = (post, t + d)
            arrivals[key] = arrivals.get(key, 0) + 1
    return [k for k, v in arrivals.items() if v > 1 and k[1] < duration]


def check(circ, seed=1, n_events=120):
    errors, _ = C.validate(circ)
    assert not errors, errors
    doc, net = netdoc.from_circuit(circ)
    gap = net.min_gap
    r = pipeline.run(dict(name="t", circuit=circ), dict(n_events=n_events, min_gap=gap, max_gap=gap + 4,
                                                          seed=seed, save=False, p_input=0.45))
    assert r["ok"], r
    for row in r["rows"]:
        if "expected" in row:
            assert row["spikes"] == row["expected"], (row["label"], circ, row)
    assert r["metrics"]["agreement"] == 1.0, r["per_event"]
    nl, _ = netdoc.to_netlist(doc)
    inp = pipeline.make_inputs(netdoc.input_names(doc), pipeline._sim_defaults(
        dict(n_events=n_events, min_gap=gap, max_gap=gap + 3, seed=seed + 7, p_input=0.5)))
    dur = max(e for e, _ in inp["events"]) + 40
    bad = overexcited(nl, inp["trains"], dur)
    assert not bad, ("overexcitation", bad[:5], circ)
    return net


def test_designs():
    for path in sorted(glob.glob(os.path.join(HERE, "..", "designs", "*.json"))):
        with open(path, encoding="utf-8") as f:
            project = json.load(f)
        check(pipeline.project_circuit(project))


def test_random_combinational():
    rng = random.Random(11)
    for k in range(150):
        check(random_circuit(rng, n_in=rng.randint(1, 4), n_gates=rng.randint(1, 9), n_ff=0), seed=k)


def test_random_sequential():
    rng = random.Random(5)
    for k in range(150):
        check(random_circuit(rng, n_in=rng.randint(1, 4), n_gates=rng.randint(0, 8), n_ff=rng.randint(1, 3)), seed=k)


def test_truth_table():
    c = dict(components=[dict(id="a", type="INPUT", label="A"), dict(id="b", type="INPUT", label="B"),
                         dict(id="g", type="NAND"), dict(id="o", type="OUTPUT", label="Y")],
             wires=[{"from": ["a", "q"], "to": ["g", "i0"]}, {"from": ["b", "q"], "to": ["g", "i1"]},
                    {"from": ["g", "y"], "to": ["o", "a"]}])
    tt = C.truth_table(c)
    assert [r["outputs"][0] for r in tt["rows"]] == [1, 1, 1, 0]
    assert C.notes(c)                                            # NAND is 1 without input spikes


def test_loop_and_errors():
    c = dict(components=[dict(id="a", type="INPUT", label="A"), dict(id="g", type="AND"), dict(id="h", type="OR")],
             wires=[{"from": ["a", "q"], "to": ["g", "i0"]}, {"from": ["h", "y"], "to": ["g", "i1"]},
                    {"from": ["g", "y"], "to": ["h", "i0"]}, {"from": ["a", "q"], "to": ["h", "i1"]}])
    errors, _ = C.validate(c)
    assert any("loop" in e for e in errors)


if __name__ == "__main__":
    test_designs()
    test_truth_table()
    test_loop_and_errors()
    test_random_combinational()
    test_random_sequential()
    print("ok")
