"""Decoding of simulation results and comparison with the reference circuit."""

from __future__ import annotations

from .circuit import FLIPFLOPS, normalise, run_reference
from .inputs import check_gaps
from .netlist import INIT_STEP


def _probe_spikes(p, idx, spikes, trains, sources):
    if p["kind"] == "state":
        return sorted({t for nid in p.get("neurons", []) if nid in idx and idx[nid][0] == "n"
                       for t in spikes.get(idx[nid][1], [])})
    ref = idx.get(p.get("ref"))
    if ref is None:
        return []
    if ref[0] == "src":
        return sorted(trains.get(sources[ref[1]]["input"], []))
    return sorted(spikes.get(ref[1], []))


def _expected_state(p, ff_init, events, ref, end, offset):
    """Steps in which a flip-flop is expected active (its latch spikes every step while it
    is 1): from ``on`` steps after the event that sets it to ``off`` steps after the one
    that resets it."""
    out, since = [], (INIT_STEP + 1 if ff_init else None)
    for (e, _), b, a in zip(events, ref["before"], ref["after"]):
        if b and not a and since is not None:
            out.extend(range(since, e + p["off"] + 1))
            since = None
        elif a and not b:
            since = e + p["on"]
    if since is not None:
        out.extend(range(since, end))
    return [t + offset for t in out if 0 <= t + offset < end]


def analyse(doc, nl, idx, circuit, spikes, events, trains, duration, dt=1.0):
    """``circuit``: the circuit to compare with (None for a network built by hand)."""
    warnings = []
    probes = doc.get("probes", [])
    c = normalise(circuit) if circuit is not None else None
    ref = run_reference(c, events) if c is not None else None

    # constant time offset of the simulator (0 for Ideal), measured on OP
    offset = 0
    if c is not None and nl.get("op") is not None and events:
        op = spikes.get(nl["op"], [])
        if op:
            offset = op[0] - (events[0][0] + 2)
            if abs(offset) > 3:
                warnings.append(f"Unusual simulator time offset ({offset} steps).")
                offset = 0

    rows = [dict(label=n, kind="input", spikes=sorted(trains.get(n, []))) for n in trains]
    if nl.get("op") is not None:
        rows.append(dict(label="OP", kind="op", spikes=sorted(spikes.get(nl["op"], []))))
    ff_of = {}
    if c is not None:
        drv = {tuple(w["to"]): tuple(w["from"]) for w in c["wires"]}
        byid = {x["id"]: x for x in c["components"]}
        for p in probes:
            src = drv.get((p.get("comp"), "a"))
            if p["kind"] == "state" and src and byid.get(src[0], {}).get("type") in FLIPFLOPS:
                ff_of[p["name"]] = src[0]
    per_event, agree = [], 0
    got = {}
    for p in probes:
        sp = _probe_spikes(p, idx, spikes, trains, nl["sources"])
        got[p["name"]] = set(sp)
        row = dict(label=p["name"], kind="state" if p["kind"] == "state" else "output", spikes=sp)
        if ref is not None:
            if p["kind"] == "pulse":
                row["expected"] = ([e + p["level"] + offset for (e, _), o in zip(events, ref["outputs"])
                                    if o.get(p["name"]) and e + p["level"] + offset < duration]
                                   if p.get("level") is not None else [])
            elif p["name"] in ff_of:
                fid = ff_of[p["name"]]
                init = byid[fid].get("init", 0)
                row["expected"] = _expected_state(p, init, events,
                                                  dict(before=[b[fid] for b in ref["before"]],
                                                       after=[a[fid] for a in ref["after"]]), duration, offset)
            # the circuit itself, without synaptic delays, for "Show expected"
            row["ideal"] = _ideal(p, ff_of, c, events, ref, duration)
        rows.append(row)

    if ref is not None:
        for k, ((e, ev), outs) in enumerate(zip(events, ref["outputs"])):
            exp, obt = {}, {}
            for p in probes:
                name = p["name"]
                if p["kind"] == "pulse":
                    exp[name] = bool(outs.get(name))
                    obt[name] = (p.get("level") is not None and e + p["level"] + offset in got[name])
                elif name in ff_of:
                    t = e + p["on"] + offset
                    if t >= duration:
                        continue
                    exp[name] = bool(ref["after"][k][ff_of[name]])
                    obt[name] = t in got[name]
            ok = exp == obt
            agree += ok
            per_event.append(dict(step=e, inputs=sorted(ev), expected=exp, obtained=obt, ok=ok))
        gap = int((doc.get("meta") or {}).get("min_gap") or 1)
        gaps = check_gaps(events, gap)
        if gaps:
            warnings.append(f"{len(gaps)} input event(s) arrive less than {gap} steps ({gap * dt:g} ms) after the "
                            "previous one: this network only guarantees events from that spacing on (a flip-flop "
                            "must store its new state before the next event reads it).")

    all_rows = [dict(label=n["label"], kind=n["kind"], idx=i, id=n.get("id"), spikes=sorted(spikes.get(i, [])))
                for i, n in enumerate(nl["neurons"])]
    n_ev = len(events)
    metrics = dict(events=n_ev, agreement=(agree / n_ev if ref is not None and n_ev else None),
                   offset=offset, total_spikes=sum(len(v) for v in spikes.values()), compared=ref is not None)
    return dict(metrics=metrics, rows=rows, all_rows=all_rows, per_event=per_event, warnings=warnings)


def _ideal(p, ff_of, c, events, ref, end):
    """The circuit without delays: a pulse output is 1 at the very step of each event; a
    flip-flop is 1 from the event that sets it to the event that resets it. Returns
    [[first step, end step (excluded)], ...] intervals."""
    if p["kind"] == "pulse":
        return [[e, e + 1] for (e, _), o in zip(events, ref["outputs"]) if o.get(p["name"]) and e < end]
    fid = ff_of.get(p["name"])
    if fid is None:
        return []
    byid = {x["id"]: x for x in c["components"]}
    out, since = [], 0 if byid[fid].get("init") else None
    for (e, _), a in zip(events, ref["after"]):
        if a[fid] and since is None:
            since = e
        elif not a[fid] and since is not None:
            out.append([since, e])
            since = None
    if since is not None and since < end:
        out.append([since, end])
    return out
