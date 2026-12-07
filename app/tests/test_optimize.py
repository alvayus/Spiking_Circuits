"""Optimisation (Design and Network tabs): the optimised circuit behaves as the original one
(every reachable state and input event), its network is never larger, and that network
passes the same simulation checks as any generated network."""
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, ".."))

from test_core import check, random_circuit                     # noqa: E402

from spiking_circuits import netdoc                              # noqa: E402
from spiking_circuits import optimize as O                       # noqa: E402


def _smaller_or_same(after, before):
    return after[0] <= before[0] and after[1] <= before[1]


def test_redundant_and():
    """AND(AND(A, B), B) is A·B: one gate."""
    c = dict(components=[dict(id="a", type="INPUT", label="A"), dict(id="b", type="INPUT", label="B"),
                         dict(id="g1", type="AND", n=2), dict(id="g2", type="AND", n=2),
                         dict(id="o", type="OUTPUT", label="Y")],
             wires=[{"from": ["a", "q"], "to": ["g1", "i0"]}, {"from": ["b", "q"], "to": ["g1", "i1"]},
                    {"from": ["g1", "y"], "to": ["g2", "i0"]}, {"from": ["b", "q"], "to": ["g2", "i1"]},
                    {"from": ["g2", "y"], "to": ["o", "a"]}])
    r = O.optimise_circuit(c)
    assert r["improved"] and r["after"]["components"] == 1, r
    assert r["functions"][0]["expr"] == "A·B", r["functions"]
    check(r["circuit"])


def test_minimise():
    # f = A·¬B + ¬A·B + A·B = A + B over two variables (the non-event 00 is a don't care)
    assert O.minimise(2, {1, 2, 3}, set()) == [(0, 0)]
    cubes = O.minimise(3, {3, 7, 5}, {0, 1, 2, 4, 6})      # A·B + A·C
    assert sorted(cubes) == sorted([(0b011, 0b011), (0b101, 0b101)]), cubes


def test_random_circuits():
    rng = random.Random(3)
    for k in range(60):
        seq = k % 2 == 1
        c = random_circuit(rng, n_in=rng.randint(1, 4), n_gates=rng.randint(1, 9), n_ff=rng.randint(1, 2) if seq else 0)
        r = O.optimise_circuit(c)
        if r["improved"]:
            assert _smaller_or_same(r["after"]["cost"], r["before"]["cost"]), r
            assert O.equivalent(O.behaviour_of_circuit(c), O.behaviour_of_circuit(r["circuit"]))
            check(r["circuit"], seed=k)


def test_random_networks():
    """A network built by hand (here: a generated one, marked as custom): its behaviour is
    found by running it, and the optimised circuit has that behaviour."""
    rng = random.Random(8)
    for k in range(40):
        c = random_circuit(rng, n_in=rng.randint(1, 3), n_gates=rng.randint(1, 7), n_ff=rng.randint(0, 2))
        doc, _ = netdoc.from_circuit(c)
        doc = dict(doc, origin="custom", circuit_key=None)
        if not doc["probes"] or not doc["neurons"]:
            continue
        m, _ = O.behaviour_of_network(doc)
        assert O.equivalent(O.behaviour_of_circuit(c), m), k
        r = O.optimise_network(doc)
        assert O.equivalent(m, O.behaviour_of_circuit(r["circuit"])), k
        check(r["circuit"], seed=k)


if __name__ == "__main__":
    test_minimise()
    test_redundant_and()
    test_random_circuits()
    test_random_networks()
    print("ok")
