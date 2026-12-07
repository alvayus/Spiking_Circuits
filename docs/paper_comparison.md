# Published spiking designs rebuilt with the Spiking circuits builder

Rough comparison (no measurements) between the designs of the published works and the networks
that the application generates for the same circuits. Every circuit is in `app/designs/papers`
and is regenerated, checked and counted with `python app/tools/paper_designs.py`. Every network
matches its circuit spike by spike on the ideal simulator and never overexcites a neuron.

The reference is the current design style, the inhibition-based gates of the spiking ALU
(Advanced Intelligent Systems, 2025): OP as an external spike source, NOT (OP excites, the input
inhibits), inhibition-based AND (n NOT gates, OP delayed and a NOR gate) and OR (OP delayed, NOR
and NOT). The circuits of sPyBlocks (IJCNN 2022 and the spike-based memory paper) are compared
as if they were built with these gates, since their constant spike source design is outdated.

Neuron counts include the delay neurons. Published counts are estimated from the papers' code.

| Design (source) | Published, ALU gates | This app | Rough verdict |
|---|---|---|---|
| NOT (ALU) | 1 | 1 (needs an enable input E in place of OP) | Same |
| AND, 2 inputs (ALU) | 4 | 3 | Better |
| AND, 8 inputs (ALU) | 10 | 9 | Slightly better |
| OR, 2 inputs (ALU) | 3 | 3 | Same |
| OR, 8 inputs (ALU) | 3 (OP given) | 9 (priority OR, no OP) | Worse in neurons; OP is not needed |
| XOR, 2 inputs (ALU) | 4 | 3 | Better |
| Half adder (ALU) | 6 | 5 | Better |
| Full adder (ALU) | 18 | 15 | Better |
| 3-bit ripple-carry adder (ALU) | about 70 | 37 | Much better (fewer delay lines) |
| 3-bit ALU, one output per unit (ALU) | about 138 | 96 | Better |
| 2:1 multiplexer (sPyBlocks) | about 12 | 6 | Better |
| 4:1 multiplexer, decoder + AND + OR (sPyBlocks) | about 25 | 15 | Better |
| 2-to-4 decoder with enable (sPyBlocks) | about 22 | 9 | Better |
| 4-to-2 encoder (sPyBlocks) | 6 | 6 | Same |
| SR latch (counter paper, FSM paper) | 2 to 4 | 5 | Worse |
| D latch (sPyBlocks) | about 12 | 7 | Better |
| 2x2 memory (sPyBlocks) | about 60 | 47 | Somewhat better |
| 2-bit / 3-bit counter (counter paper, EPS 2023) | 12 / 18 | 16 / 25 | Worse; also needs 3 / 5 steps between counts |

## What differs

* **OP.** The published designs receive OP from outside, a spike source that fires at every
  operation, so OR, NOT and NOR cost little. The app works only with the circuit inputs: it
  avoids OP with relative complements (d∧¬x, one neuron) and the priority OR, and builds OP from
  the inputs (alternative OR gate, n + 1 neurons) only when nothing else works. Of these designs
  only the example SR latch with set and reset on separate inputs still needs it. This is better
  when the input interface cannot provide OP, and worse for wide OR gates when it can.
* **Event semantics.** A circuit only computes when some input spikes. A NOT gate or a decoder
  with every input at 0 needs an enable input, which is exactly the role OP plays in the papers.
* **Flip-flops.** The app uses one general latch (N1 and the N2-N3 ring of the FSM paper) with Set
  and Reset logic for every type (set-dominant SR, D, T, JK), and enforces a minimum spacing
  between events. The hand-made latches and the ripple counter of the counter paper are cheaper
  and faster for their specific job.
* **Delay lines** are inserted and shared automatically, which is where most of the savings in
  the adder and the ALU come from.

## Improvements made to the compiler during this comparison

* A NOT gate in the circuit now gets a neuron only if needed. An AND gate with a negated input
  is inhibited by the input directly. This takes the 4:1 multiplexer from 32 to 15 neurons, the
  decoder from 18 to 9 and the memory from 73 to 47, and none of them needs OP any more.
* When the OR compiler chooses between the priority form and the inhibition-based form, it now
  counts the cost of building OP: an 8-input OR goes from 27 to 9 neurons.
