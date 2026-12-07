"""Neuron-level netlist of a spiking network, and the delay lines of the paradigm.

Every synapse has weight 1 (excitatory or inhibitory) and an integer delay in time steps.
The networks generated from a circuit use one-step synapses only: where a signal has to
arrive later it goes through a delay line, delay neurons that each repeat the spikes one
step later (``unit_delays``), as in the papers (some platforms implement no longer delays).
"""

from __future__ import annotations

from dataclasses import dataclass, field

INIT_STEP = 0            # step of the initialisation spike (flip-flops that start at 1)
FIRST_EVENT_STEP = 10    # earliest input event of the random trains (as in the papers, 10 ms)


@dataclass
class Netlist:
    neurons: list = field(default_factory=list)   # dicts: label, kind, level, comp
    sources: list = field(default_factory=list)   # dicts: label, kind ("input" | "init"), input
    conns: list = field(default_factory=list)     # (pre ref ("src"|"n", index), post, receptor, delay)
    probes: list = field(default_factory=list)    # outputs of the circuit (see compiler.py)
    op: int | None = None                         # neuron of the event signal (OP), if any
    input_sources: dict = field(default_factory=dict)
    init_source: int | None = None
    min_gap: int = 1                              # least spacing of input events it guarantees
    info: dict = field(default_factory=dict)

    def add_neuron(self, label, kind, level=0, comp=None, **extra):
        self.neurons.append(dict(label=label, kind=kind, level=int(level), comp=comp, **extra))
        return len(self.neurons) - 1

    def add_source(self, label, kind, input_name=None, comp=None):
        self.sources.append(dict(label=label, kind=kind, input=input_name, comp=comp, level=0))
        return len(self.sources) - 1

    def connect(self, pre, post, receptor, delay):
        if delay < 1:
            raise ValueError(f"Invalid delay ({delay}) towards {self.neurons[post]['label']}")
        self.conns.append((tuple(pre), int(post), receptor, int(delay)))

    def counts(self) -> dict:
        return counts(self.to_dict())

    def to_dict(self) -> dict:
        return dict(neurons=self.neurons, sources=self.sources,
                    conns=[[list(c[0]), c[1], c[2], c[3]] for c in self.conns],
                    probes=self.probes, op=self.op, input_sources=self.input_sources,
                    init_source=self.init_source, init_step=INIT_STEP, min_gap=self.min_gap,
                    info=self.info)


def counts(d: dict) -> dict:
    exc = sum(1 for c in d["conns"] if c[2] == "exc")
    return dict(neurons=len(d["neurons"]), synapses=len(d["conns"]), excitatory=exc,
                inhibitory=len(d["conns"]) - exc, sources=len(d["sources"]),
                max_delay=max((c[3] for c in d["conns"]), default=0))


def unit_delays(net: Netlist) -> None:
    """Replace every synapse longer than one step by a delay line of delay neurons
    (pre -> +1 -> +2 -> ...) and a one-step synapse from its last neuron. The delay lines
    are shared by every synapse that needs the same signal later, and a neuron that only
    repeats a signal one step later (an input neuron of the alternative OR gate, a delay
    neuron) is reused as its first tap."""
    taps = {}
    incoming = {}
    for pre, post, rec, d in net.conns:
        incoming.setdefault(post, []).append((pre, rec, d))
    for i, n in enumerate(net.neurons):
        if n["kind"] in ("relay", "delay_line") and len(incoming.get(i, [])) == 1:
            pre, rec, d = incoming[i][0]
            if rec == "exc" and d == 1:
                taps.setdefault((tuple(pre), 1), i)

    def label(pre):
        return net.sources[pre[1]]["label"] if pre[0] == "src" else net.neurons[pre[1]]["label"]

    def info(pre):
        x = net.sources[pre[1]] if pre[0] == "src" else net.neurons[pre[1]]
        return x.get("level", 0), x.get("comp")

    def tap(pre, k):
        if k == 0:
            return pre
        key = (pre, k)
        if key not in taps:
            prev = tap(pre, k - 1)
            lvl, comp = info(pre)
            n = net.add_neuron(f"{label(pre)} +{k}", "delay_line", level=lvl + k, comp=comp,
                               base=list(pre), k=k)
            net.conns.append((prev, n, "exc", 1))
            taps[key] = n
        return ("n", taps[key])

    conns, net.conns = net.conns, []
    for pre, post, rec, d in conns:
        if d > 1:
            pre = tap(tuple(pre), d - 1)
        net.conns.append((tuple(pre), post, rec, 1))
    seen = set()
    for c in net.conns:
        key = (c[0], c[1], c[2])
        assert key not in seen, f"duplicate synapse {key}"
        seen.add(key)
