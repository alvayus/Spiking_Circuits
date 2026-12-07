# Spiking circuits builder

A local web application to design digital circuits graphically and turn them into spiking
neural networks (SNNs) that run with PyNN, on the built-in ideal simulator or on SpiNNaker.
It extends the application of the spiking finite state machines work (Simple_FSM) from FSMs
to any digital circuit: logic gates, multiplexers and flip-flops.

**Try it online:** https://alvayus.github.io/Spiking_Circuits/ — the same application running
in the browser with Pyodide (Design, Network, Optimise, Simulate with the ideal simulator and
Power analysis). PyNN simulators and SpiNNaker need the local installation. The site is built by
`app/build_web.py` and published by `.github/workflows/pages.yml` on every push to `main`.

The networks follow the spiking Boolean paradigm of the spiking ALU and spiking FSM papers:
every synapse has weight 1 and a delay of one time step, a neuron never receives two
excitatory spikes in the same step, and no constant spike source is needed.

## Running it

Only the Python standard library is needed for the application and the ideal simulator.

```
cd app
python run_app.py              # opens http://127.0.0.1:8766
python run_app.py --port 9000 --no-browser
```

To simulate on SpiNNaker, install the optional requirements on the machine connected to the
board (`pip install -r app/requirements-optional.txt`). The PyNN code buttons also produce a
stand-alone script that can be run there.

## Tabs

1. **Design**: a circuit editor. The bar on the left holds the components (inputs, outputs,
   constants, buffer, NOT, AND, OR, NAND, NOR, XOR and XNOR with 2 to 8 inputs, a 2-to-1
   multiplexer and SR, D, T and JK flip-flops). Place them by clicking or dragging, connect
   ports by dragging, move, copy, paste, undo and redo. **Try it** shows the value of every
   wire for the inputs chosen and steps the flip-flops. The panel checks the circuit as it
   changes (errors, warnings, truth table and the size of its network).
   **Arrange** draws the circuit in layers: inputs on the left, outputs on the right, every
   component after the ones that feed it, wires routed between the components (the wires of
   one output share a track, with junction dots) and feedback wires in lanes below or above.
   **Optimise** writes every output and flip-flop input as a Boolean function of the inputs
   and the flip-flop states, minimises it and builds the circuit again with the forms (sum of
   products, NOR of the complement, XOR extraction, or the original gates) and, with
   flip-flops, the state encoding and flip-flop type that give the smallest spiking network;
   it shows the functions found and the size before and after, and checks the result against
   the circuit before applying it.
2. **Network**: the SNN generated from the circuit, drawn in columns by the time step at which
   each neuron fires. It can be edited: add or remove neurons, input spike sources and
   excitatory or inhibitory synapses, change delays, rename them and choose which neurons
   are outputs. **Empty network** starts an SNN from scratch, without a circuit. The edited
   network is saved with the project, and **From circuit** generates it again. Every neuron
   is the same Boolean unit (the logic is designed in the Design tab), so the drawing tools
   help to read the network: a **colour** for each neuron or source (by default, the colour of
   its role in the papers' blocks), labelled **groups** (a frame around a set of neurons),
   moving a selection to another time step (← →), putting it in a row or spacing it evenly,
   and copy, paste and duplicate with the synapses between the copied neurons.
   **Optimise** finds what any network computes (generated, edited or built from scratch) by
   running it from every internal state it can reach, one input event at a time, merges the
   states that behave the same, minimises that logic and offers the smallest network that does
   the same, and its circuit for the Design tab.
3. **Simulate**: random, manual or mixed input spikes, on the ideal simulator or SpiNNaker.
   A network generated from the circuit (edited or not) is compared spike by spike with the
   circuit; a network built by hand shows its activity.
4. **Power analysis**: dynamic energy and power of the last simulation on Dynap-SE, with the
   energy model of the spiking ALU work.

## Projects

A project is a JSON file:

```
{"format": "spiking-circuits", "version": 1, "name": ..., "description": ...,
 "circuit": {"components": [...], "wires": [...]},
 "network": null | {"origin": "circuit" | "custom", "sources", "neurons", "synapses", "probes", "meta"}}
```

`network` is null while the network is the one generated from the circuit. Examples are in
`app/designs` (half adder, full adder, multiplexer, SR latch, 2-bit counter and shift
register), available from the ▾ menu next to Open.

## Semantics

The circuit computes at every **input event**, a time step in which at least one input
spikes (a spike is a 1, no spike a 0). Each output spikes a fixed number of steps after the
event (its level in the network) when it is 1. D and JK flip-flops change when their clock C
spikes, T flip-flops when T spikes, and SR flip-flops are set-dominant. Combinational
networks accept events on consecutive steps; with flip-flops the network gives the minimum
spacing of the events (a flip-flop must store its new state before the next event reads it).

## Layout

```
app/
  run_app.py                  launcher
  spiking_circuits/
    circuit.py                circuit model, validation, reference evaluation, exact exploration
    compiler.py               circuit -> spiking network (the papers' blocks)
    netlist.py                network representation and delay lines
    netdoc.py                 editable network document
    optimize.py               logic optimisation of circuits and networks
    backends.py, pynn_runner.py   ideal simulator and PyNN / SpiNNaker
    analysis.py, pipeline.py  simulation, comparison with the circuit, saved results
    codegen.py                stand-alone PyNN scripts
    energy.py                 power analysis
    server.py, files.py       local web server and file access
    static/                   the web interface (vanilla JavaScript)
  designs/                    example projects
  tests/                      python tests/test_core.py, tests/test_optimize.py, tests/test_pynn_path.py
```

`app/designs/papers` holds the spiking designs of the published works (the spiking ALU, sPyBlocks
and the spiking counter) rebuilt as circuits; `python app/tools/paper_designs.py` checks them and
counts their networks, and `docs/paper_comparison.md` compares them with the published networks.

Simulation results are saved in `app/results` (or in the folder given by the
`SPIKING_CIRCUITS_RESULTS` environment variable).
