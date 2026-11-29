"""Stimulus and golden output of the acc block, from a model of the specification (not from the RTL).
Usage: model.py <stim.hex> <golden.txt>     One stimulus word is {en, a, b}: 33 bits."""
import random
import sys

random.seed(20261128)
ra = rb = y = 0
stim, golden = [], []
for _ in range(1000):
    en = 0 if random.random() < 0.1 else 1
    a, b = random.randrange(1 << 16), random.randrange(1 << 16)
    stim.append("%09x" % ((en << 32) | (a << 16) | b))
    if en:
        y = (y + ra * rb) & 0xFFFFFFFF
        ra, rb = a, b
    golden.append("%08x" % y)
open(sys.argv[1], "w").write("\n".join(stim) + "\n")
open(sys.argv[2], "w").write("\n".join(golden) + "\n")
