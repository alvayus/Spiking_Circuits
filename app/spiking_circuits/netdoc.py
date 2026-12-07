"""The editable network of the Network tab (a *network document*) and its conversions.

A network document is what the Network tab edits and what a project saves when the
network is edited by hand or built from scratch::

    {
      "origin": "circuit" | "custom",
      "circuit_key": "...",                # circuit it was generated from (origin circuit)
      "sources": [{"id": "s0", "label": "A", "kind": "input", "input": "A", "x": 70, "y": 100}],
      "neurons": [{"id": "n0", "label": "OP", "kind": "op", "x": 330, "y": 40}],
      "synapses": [{"id": "e0", "pre": "s0", "post": "n0", "type": "exc", "delay": 1}],
      "probes": [{"name": "S", "kind": "pulse", "ref": "n4", "level": 3},
                 {"name": "Q", "kind": "state", "neurons": ["n7", "n8", "n9"], "on": 6, "off": 5}],
      "meta": {"min_gap": 1, "op": "n0"}
    }

Spike sources are the inputs of the network (``kind`` "input", named by ``input``) and the
initialisation source (``kind`` "init", one spike at step 0). Every neuron is a Boolean unit
(PyNN's IF_curr_exp with the parameters of the papers on SpiNNaker); every synapse has
weight 1 and an integer delay. Probes are the outputs whose activity Simulate shows (and
compares with the circuit, for a network generated from it).
"""

from __future__ import annotations

import hashlib
import json

from . import compiler
from .netlist import counts

SYN_TYPES = ("exc", "inh")


def circuit_key(circuit: dict) -> str:
    """Identifies the logic of a circuit (positions and wire routes left out)."""
    from .circuit import normalise
    c = normalise(circuit)
    comps = sorted((x["id"], x["type"], x["label"], x.get("n"), x.get("init")) for x in c["components"])
    wires = sorted((tuple(w["from"]), tuple(w["to"])) for w in c["wires"])
    return hashlib.sha1(json.dumps([comps, wires]).encode()).hexdigest()[:16]


def from_circuit(circuit: dict) -> tuple[dict, compiler.Netlist]:
    net = compiler.build(circuit)
    pos = compiler.layout(net, circuit)
    return from_netlist(net.to_dict(), pos, origin="circuit", key=circuit_key(circuit)), net


def from_netlist(d: dict, pos: dict | None = None, origin="custom", key=None) -> dict:
    pos = pos or {}
    sid = lambda ref: ("s" if ref[0] == "src" else "n") + str(ref[1])
    doc = dict(origin=origin, circuit_key=key, sources=[], neurons=[], synapses=[], probes=[],
               meta=dict(min_gap=d.get("min_gap", 1), op=None if d.get("op") is None else f"n{d['op']}",
                         info=d.get("info", {})))
    for k, s in enumerate(d["sources"]):
        x, y = pos.get(("s", k), (70, 60 + 70 * k))
        doc["sources"].append(dict(id=f"s{k}", label=s["label"], kind=s["kind"], input=s.get("input"), x=x, y=y))
    for i, n in enumerate(d["neurons"]):
        x, y = pos.get(("n", i), (200 + 130 * n.get("level", 1), 60 + 50 * i))
        doc["neurons"].append(dict(id=f"n{i}", label=n["label"], kind=n["kind"], x=x, y=y,
                                   level=n.get("level"), comp=n.get("comp")))
    for j, (pre, post, rec, delay) in enumerate(d["conns"]):
        doc["synapses"].append(dict(id=f"e{j}", pre=sid(pre), post=f"n{post}", type=rec, delay=int(delay)))
    for p in d.get("probes", []):
        p = dict(p)
        if p["kind"] == "state":
            p["neurons"] = [f"n{i}" for i in p["neurons"]]
        elif p.get("ref") is not None:
            p["ref"] = sid(p["ref"])
        doc["probes"].append(p)
    return doc


def to_netlist(doc: dict) -> tuple[dict, dict]:
    """Netlist (dict form, as Netlist.to_dict) of a document, and {document id: (kind, index)}."""
    idx = {}
    sources, neurons, conns = [], [], []
    for s in doc.get("sources", []):
        idx[s["id"]] = ("src", len(sources))
        sources.append(dict(label=s.get("label") or s["id"], kind=s.get("kind", "input"),
                            input=s.get("input") or s.get("label") or s["id"]))
    for n in doc.get("neurons", []):
        idx[n["id"]] = ("n", len(neurons))
        neurons.append(dict(label=n.get("label") or n["id"], kind=n.get("kind") or "neuron", id=n["id"]))
    for e in doc.get("synapses", []):
        pre, post = idx.get(e.get("pre")), idx.get(e.get("post"))
        if pre is None or post is None or post[0] != "n" or e.get("type") not in SYN_TYPES:
            continue
        conns.append([list(pre), post[1], e["type"], max(1, int(e.get("delay", 1) or 1))])
    op = idx.get((doc.get("meta") or {}).get("op"))
    d = dict(neurons=neurons, sources=sources, conns=conns, init_step=0,
             op=op[1] if op and op[0] == "n" else None)
    return d, idx


def input_names(doc: dict) -> list[str]:
    out = []
    for s in doc.get("sources", []):
        if s.get("kind", "input") == "input":
            name = s.get("input") or s.get("label") or s["id"]
            if name not in out:
                out.append(name)
    return out


def check(doc: dict) -> tuple[list[str], list[str]]:
    """(errors, warnings) of a network document."""
    errors, warnings = [], []
    ids = [x["id"] for x in doc.get("sources", []) + doc.get("neurons", [])]
    if len(set(ids)) != len(ids):
        errors.append("Two elements of the network have the same identifier.")
    nid = {n["id"] for n in doc.get("neurons", [])}
    sid = {s["id"] for s in doc.get("sources", [])}
    if not doc.get("neurons"):
        errors.append("Add at least one neuron.")
    if not input_names(doc):
        errors.append("Add at least one input spike source.")
    exc_in, any_in, out_of = {}, {}, {}
    for e in doc.get("synapses", []):
        if e.get("pre") not in nid | sid or e.get("post") not in nid:
            errors.append(f"Synapse {e.get('id')} connects elements that do not exist.")
            continue
        if e.get("type") not in SYN_TYPES:
            errors.append(f"Synapse {e.get('id')} must be excitatory or inhibitory.")
        if int(e.get("delay", 1) or 0) < 1:
            errors.append(f"Synapse {e.get('id')}: the delay must be at least one time step.")
        any_in[e["post"]] = any_in.get(e["post"], 0) + 1
        out_of[e["pre"]] = out_of.get(e["pre"], 0) + 1
        if e.get("type") == "exc":
            exc_in[e["post"]] = exc_in.get(e["post"], 0) + 1
    names = {n["id"]: n.get("label") or n["id"] for n in doc.get("neurons", [])}
    silent = [names[i] for i in nid if not exc_in.get(i)]
    if silent:
        warnings.append(f"{len(silent)} neuron(s) without excitatory synapses never fire: "
                        + ", ".join(sorted(silent)[:6]) + ("…" if len(silent) > 6 else "") + ".")
    if doc.get("origin") != "circuit" and not (doc.get("meta") or {}).get("compiled"):
        multi = [names[i] for i, k in exc_in.items() if k > 1]
        if multi:
            warnings.append(f"{len(multi)} neuron(s) have several excitatory synapses: make sure their spikes "
                            "never arrive in the same step (overexcitation stops a neuron on Dynap-SE): "
                            + ", ".join(sorted(multi)[:6]) + ("…" if len(multi) > 6 else "") + ".")
    probes = doc.get("probes", [])
    for p in probes:
        refs = p.get("neurons", []) if p.get("kind") == "state" else [p.get("ref")] if p.get("ref") else []
        if any(r not in nid | sid for r in refs):
            warnings.append(f"The output {p.get('name')} points to an element that no longer exists.")
    return errors, warnings


def doc_counts(doc: dict) -> dict:
    d, _ = to_netlist(doc)
    return counts(d)
