"""Generation of input spike trains.

As in the manuscript, inputs are spike trains with random inter-spike
intervals.  Spikes of different inputs that share a time step form one input
*event* (e.g. "B and C spike together").  Three modes are offered:

* ``random``: event times with random intervals in [min_gap, max_gap]; each
  input takes part in each event with probability ``p_input`` (at least one
  input per event).
* ``manual``: spike times typed by the user for each input (in steps or ms).
* ``mixed``: a random sequence with the typed spikes inserted on top of it.
  Random events closer than min_gap steps to a typed one are dropped.

The Simulate tab sets each input on its own (``generate_per_input``): random intervals,
a regular train, typed times or no spikes, optionally with typed spikes added, on a common
time grid so that spikes of different inputs can fall in the same step.

The spacing is the user's choice: a network only guarantees events from a minimum
spacing on (the analysis reports closer ones): 1 step for a combinational circuit, more
when a flip-flop must store its new state before the next event reads it.
"""

from __future__ import annotations

import math
import random
import re

from .netlist import FIRST_EVENT_STEP


def events_from_trains(trains: dict[str, list[int]]) -> list[tuple[int, set]]:
    by_step = {}
    for name, steps in trains.items():
        for t in steps:
            by_step.setdefault(int(t), set()).add(name)
    return sorted(by_step.items())


def trains_from_events(inputs, events) -> dict[str, list[int]]:
    trains = {i: [] for i in inputs}
    for step, ev in events:
        for i in ev:
            trains[i].append(int(step))
    return trains


def _random_event(inputs, rng, p):
    ev = {i for i in inputs if rng.random() < p}
    if not ev:
        ev = {rng.choice(inputs)}
    return ev


def generate(inputs: list, mode: str = "random", n_events: int = 60,
             min_gap: int = 5, max_gap: int = 15, p_input: float = 0.4,
             seed: int = 1, manual: dict | None = None,
             manual_unit_ms: bool = True, dt: float = 1.0) -> dict:
    """Return dict(trains={input: [steps]}, events=[(step, set)])."""
    inputs = list(inputs)
    rng = random.Random(seed)
    min_gap = max(int(min_gap), 1)
    max_gap = max(int(max_gap), min_gap)

    if mode == "manual":
        trains = _manual_trains(inputs, manual, dt, manual_unit_ms)
        return dict(trains=trains, events=events_from_trains(trains))

    events, step = [], FIRST_EVENT_STEP
    for _ in range(int(n_events)):
        events.append((step, _random_event(inputs, rng, p_input)))
        step += rng.randint(min_gap, max_gap)
    if mode != "mixed":
        return dict(trains=trains_from_events(inputs, events), events=events)

    # mixed: the typed spikes are kept as they are; random events that fall less
    # than min_gap steps from one of them are dropped so they do not collide
    fixed = events_from_trains(_manual_trains(inputs, manual, dt, manual_unit_ms))
    fixed_steps = [t for t, _ in fixed]
    kept = [(t, ev) for t, ev in events
            if all(abs(t - m) >= min_gap for m in fixed_steps)]
    events = sorted(kept + fixed, key=lambda e: e[0])
    return dict(trains=trains_from_events(inputs, events), events=events,
                manual_steps=fixed_steps, dropped=int(n_events) - len(kept))


def _manual_trains(inputs, manual, dt, unit_ms=True) -> dict[str, list[int]]:
    """Spike times typed by the user (ms, or steps) -> {input: [steps]}."""
    trains = {}
    for name in inputs:
        txt = (manual or {}).get(name, "")
        vals = [float(v) for v in re.findall(r"-?\d+(?:\.\d+)?", str(txt))]
        steps = sorted({int(round(v / dt)) if unit_ms else int(v) for v in vals})
        trains[name] = [x for x in steps if x >= 1]
    return trains


def check_gaps(events, min_gap: int) -> list[int]:
    """Steps of events that come closer than ``min_gap`` steps to the previous one."""
    bad = []
    for (a, _), (b, _) in zip(events, events[1:]):
        if b - a < min_gap:
            bad.append(b)
    return bad


INPUT_DEFAULTS = dict(mode="random", n=30, min_isi=5, max_isi=15, period=10, start_ms=None, extra="", manual="")


def generate_per_input(inputs: list, specs: dict | None, seed: int = 1, dt: float = 1.0,
                       grid: int = 1) -> dict:
    """Spike trains set input by input. ``specs``: {input: {mode, n, min_isi, max_isi,
    period, start_ms, extra, manual}} with mode "random" (random intervals between min_isi
    and max_isi steps), "regular" (one spike every ``period`` steps), "manual" (the times
    typed in ``manual``, in ms) or "silent"; ``extra``: typed spikes (ms) added to a random or
    regular train. Generated spikes fall on a grid of ``grid`` steps from the first event
    step, so trains of different inputs can coincide (one input event) and consecutive
    events are at least ``grid`` steps apart; typed spikes are kept where they are. Each input
    has its own random generator (from ``seed`` and its name): changing one input does not
    change the trains of the others."""
    g = max(1, int(grid or 1))
    F = FIRST_EVENT_STEP

    def snap(t):                                   # first grid step at or after t
        return t if t < F else F + math.ceil((t - F) / g) * g

    trains, typed_all = {}, set()
    for name in inputs:
        s = dict(INPUT_DEFAULTS, **((specs or {}).get(name) or {}))
        rng = random.Random(f"{int(seed)}:{name}")
        mode = s.get("mode") or "random"
        start = F if s.get("start_ms") in (None, "") else max(1, int(round(float(s["start_ms"]) / dt)))
        steps = []
        if mode in ("random", "regular"):
            t, n = snap(start), max(0, int(s.get("n") or 0))
            lo = max(1, int(s.get("min_isi") or 1))
            hi = max(lo, int(s.get("max_isi") or lo))
            per = max(1, int(s.get("period") or 1))
            for _ in range(n):
                steps.append(t)
                isi = rng.randint(lo, hi) if mode == "random" else per
                t += max(g, math.ceil(isi / g) * g)
        typed_txt = s.get("manual") if mode == "manual" else (s.get("extra") if mode != "silent" else "")
        typed = _manual_trains([name], {name: typed_txt or ""}, dt)[name]
        typed_all.update(typed)
        trains[name] = sorted(set(steps) | set(typed))
    return dict(trains=trains, events=events_from_trains(trains), manual_steps=sorted(typed_all))
