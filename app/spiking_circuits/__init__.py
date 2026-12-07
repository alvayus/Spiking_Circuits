"""Spiking circuits builder: digital circuits as spiking neural networks, based on the
spiking Boolean computing paradigm.

Draw a digital circuit (gates, multiplexers and flip-flops), get the spiking network that
implements it with the spiking NOT/AND/OR gates and latches of Ayuso-Martinez et al., edit
that network (or build one from scratch), simulate it on SpiNNaker (PyNN) or with a built-in
ideal simulator, compare it with the circuit, and estimate its energy on Dynap-SE.
"""

__version__ = "0.1.0"
