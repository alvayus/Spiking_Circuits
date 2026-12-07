"""End-to-end pipeline used by the UI: project -> network -> input spike trains ->
simulation -> analysis -> saved results.

A project (what Open and Save read and write) holds the circuit and, when the network was
edited by hand or built from scratch in the Network tab, that network::

    {"format": "spiking-circuits", "version": 1, "name": "...",
     "circuit": {"components": [...], "wires": [...]},
     "network": null | {network document, see netdoc.py}}

With ``network`` null the network is generated from the circuit.
"""

from __future__ import annotations

import datetime as _dt
import json
import os
import random
import re
import time

from . import circuit as C
from . import netdoc, pynn_runner
from .analysis import analyse
from .backends import SpiNNakerUnavailable, simulate
from .energy import estimate as estimate_energy
from .inputs import generate, generate_per_input
from .netlist import FIRST_EVENT_STEP, INIT_STEP

CANCELLED = set()
RESULTS_DIR = os.environ.get("SPIKING_CIRCUITS_RESULTS", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "results"))
FORMAT = "spiking-circuits"


def request_cancel(job) -> dict:
    if job:
        CANCELLED.add(str(job))
    return dict(ok=True)


def project_circuit(project: dict) -> dict:
    p = project or {}
    c = dict(p.get("circuit") or {})
    c["name"] = p.get("name") or c.get("name") or "Circuit"
    return c


def resolve(project: dict) -> dict:
    """The network of a project: its own (edited or built by hand) or the one generated from
    its circuit. Returns dict(ok, doc, netlist, idx, circuit (to compare with, or None),
    errors, notes, generated)."""
    circ = project_circuit(project)
    errors, _ = C.validate(circ)
    doc = (project or {}).get("network")
    notes = []
    if doc:
        nerr, _ = netdoc.check(doc)
        if nerr:
            return dict(ok=False, errors=nerr)
        compare = None
        if doc.get("origin") == "circuit" and doc.get("probes") and not errors:
            if doc.get("circuit_key") == netdoc.circuit_key(circ):
                compare = circ
            else:
                notes.append("The circuit has changed since this network was generated, so the simulation is not "
                             "compared with it. Regenerate the network in the Network tab to compare again.")
        nl, idx = netdoc.to_netlist(doc)
        return dict(ok=True, doc=doc, netlist=nl, idx=idx, circuit=compare, notes=notes, generated=False)
    if errors:
        return dict(ok=False, errors=errors, invalid_circuit=True)
    doc, _ = netdoc.from_circuit(circ)
    nl, idx = netdoc.to_netlist(doc)
    return dict(ok=True, doc=doc, netlist=nl, idx=idx, circuit=circ, notes=notes, generated=True)


def _sim_defaults(p: dict | None) -> dict:
    p = dict(p or {})
    p.setdefault("backend", "ideal")
    p.setdefault("dt", 1.0)
    p.setdefault("mode", "random")
    p.setdefault("n_events", 60)
    p.setdefault("min_gap", 5)
    p.setdefault("max_gap", 15)
    p.setdefault("p_input", 0.4)
    if p.get("seed") is None:
        p["seed"] = random.SystemRandom().randrange(1, 2 ** 31)
    p.setdefault("manual", {})
    p.setdefault("weights", None)
    p.setdefault("neuron_params", None)
    p.setdefault("save", True)
    p.setdefault("time_scale_factor", None)
    p.setdefault("total_time", None)
    return p


def make_inputs(names, p, gap=1):
    """Per-input settings (``p["inputs"]``, the Simulate tab) on a grid of ``p["grid"]`` steps
    (None: the minimum spacing ``gap`` of the network); otherwise the shared random events."""
    if p.get("inputs") is not None:
        grid = int(p["grid"]) if p.get("grid") else max(1, int(gap or 1))
        return generate_per_input(names, p["inputs"], seed=int(p["seed"]), dt=float(p["dt"]), grid=grid)
    return generate(names, mode=p["mode"], n_events=int(p["n_events"]), min_gap=int(p["min_gap"]),
                    max_gap=int(p["max_gap"]), p_input=float(p["p_input"]), seed=int(p["seed"]),
                    manual=p.get("manual"), dt=float(p["dt"]))


def fit_duration(inp, p) -> tuple[int, int]:
    if not p.get("total_time"):
        return max([e for e, _ in inp["events"]] + [INIT_STEP]) + 30, 0
    duration = max(int(round(float(p["total_time"]) / float(p["dt"]))), 1)
    cut = sum(1 for e, _ in inp["events"] if e >= duration)
    if cut:
        inp["events"] = [ev for ev in inp["events"] if ev[0] < duration]
        inp["trains"] = {k: [t for t in v if t < duration] for k, v in inp["trains"].items()}
        if "manual_steps" in inp:
            inp["manual_steps"] = [t for t in inp["manual_steps"] if t < duration]
    return duration, cut


def run(project: dict, params: dict | None = None) -> dict:
    p = _sim_defaults(params)
    r = resolve(project)
    if not r["ok"]:
        return dict(ok=False, errors=r["errors"], invalid_circuit=r.get("invalid_circuit", False))
    tsf = p["time_scale_factor"]
    if p["backend"] != "ideal" and tsf and int(tsf) < pynn_runner.time_scale_factor(float(p["dt"])):
        return dict(ok=False, errors=[f"With a {float(p['dt']):g} ms time step SpiNNaker needs a time scale "
                                      f"factor of at least {pynn_runner.time_scale_factor(float(p['dt']))}."])
    if p["total_time"] is not None and not float(p["total_time"]) > 0:
        return dict(ok=False, errors=["The total simulation time must be greater than 0 ms."])
    doc, nl, idx = r["doc"], r["netlist"], r["idx"]
    names = netdoc.input_names(doc)
    inp = make_inputs(names, p, (doc.get("meta") or {}).get("min_gap") or 1)
    duration, cut = fit_duration(inp, p)
    job = str(p.get("job") or "")
    t0 = time.time()
    try:
        spikes = simulate(nl, inp["trains"], backend=p["backend"], dt=float(p["dt"]),
                          duration_steps=duration, neuron_params=p["neuron_params"], weights=p["weights"],
                          should_stop=lambda: bool(job) and job in CANCELLED, time_scale=tsf)
    except pynn_runner.SimulationCancelled:
        return dict(ok=False, cancelled=True, errors=["Simulation cancelled."])
    except SpiNNakerUnavailable as e:
        return dict(ok=False, errors=[str(e)])
    except Exception as e:                    # noqa: BLE001 - report simulator failures to the UI
        msg = str(e).splitlines()[0] if str(e) else ""
        return dict(ok=False, errors=[f"The {p['backend']} simulation failed: {type(e).__name__}"
                                      + (f": {msg}" if msg else "")])
    finally:
        CANCELLED.discard(job)
    elapsed = time.time() - t0
    res = analyse(doc, nl, idx, r["circuit"], spikes, inp["events"], inp["trains"], duration, dt=float(p["dt"]))
    res["metrics"]["wall_time_s"] = round(elapsed, 3)
    notes = list(r["notes"])
    if cut:
        notes.append(f"{cut} input spike time(s) at or after the end of the simulation "
                     f"({float(p['total_time']):g} ms) were left out.")
    if inp.get("dropped"):
        notes.append(f"{inp['dropped']} random spike time(s) were left out because they fell less than "
                     f"{max(int(p['min_gap']), 1)} steps from one of the typed spikes.")
    out = dict(ok=True, warnings=res.pop("warnings"), notes=notes, duration=duration, dt=float(p["dt"]),
               backend=p["backend"], seed=int(p["seed"]), mode="inputs" if p.get("inputs") is not None else p["mode"], generated=r["generated"],
               events=[[e, sorted(ev)] for e, ev in inp["events"]], manual_steps=inp.get("manual_steps", []),
               min_gap=int((doc.get("meta") or {}).get("min_gap") or 1),
               energy=estimate_energy(nl, spikes, duration, float(p["dt"])), **res)
    if p.get("save"):
        out["saved_to"] = save_results(project, p, inp, spikes, out, nl)
    return out


def _slug(text):
    import unicodedata
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^A-Za-z0-9_-]+", "_", text).strip("_")[:40] or "circuit"


def save_results(project, p, inp, spikes, out, nl) -> str:
    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    folder = os.path.join(RESULTS_DIR, f"{stamp}_{_slug((project or {}).get('name') or 'circuit')}_{p['backend']}")
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, "project.json"), "w", encoding="utf-8") as f:
        json.dump(project, f, ensure_ascii=False, indent=2)
    with open(os.path.join(folder, "simulation.json"), "w", encoding="utf-8") as f:
        json.dump(dict(params={k: v for k, v in p.items() if k != "save"}, trains=inp["trains"],
                       events=out["events"], metrics=out["metrics"],
                       spikes={n["label"] + f" #{i}": spikes.get(i, []) for i, n in enumerate(nl["neurons"])}),
                  f, ensure_ascii=False, indent=1)
    _save_raster_png(out, os.path.join(folder, "raster.png"))
    return folder


def _save_raster_png(out, path):
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except Exception:
        return
    rows, dt = out["rows"], out["dt"]
    colors = {"input": "#6c8ebf", "op": "#d79b00", "state": "#82b366", "output": "#9673a6"}
    fig, ax = plt.subplots(figsize=(12, 0.32 * len(rows) + 1.2))
    for k, row in enumerate(rows):
        if row.get("expected"):
            ax.scatter([t * dt for t in row["expected"]], [k] * len(row["expected"]),
                       marker="|", s=90, color="#dddddd", linewidths=3)
        ax.scatter([t * dt for t in row["spikes"]], [k] * len(row["spikes"]), marker="|",
                   s=50, color=colors.get(row["kind"], "k"))
    ax.set_yticks(range(len(rows)))
    ax.set_yticklabels([r["label"] for r in rows])
    ax.set_xlabel("Time (ms)")
    ax.set_xlim(0, out["duration"] * dt)
    ax.set_ylim(-1, len(rows))
    fig.tight_layout()
    fig.savefig(path, dpi=130)
    plt.close(fig)


def default_params_for(doc) -> dict:
    return dict(min_gap=int((doc.get("meta") or {}).get("min_gap") or 1), first_event=FIRST_EVENT_STEP)
