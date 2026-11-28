#!/bin/sh
# Flow of the accumulator block: synthesis (Yosys), then setup timing at the slow corner without wires (OpenSTA).
# Usage: flow/run.sh      Outputs: results/acc.nl.v, results/sta.log
cd "$(dirname "$0")/.." || exit 1
mkdir -p results
yosys -q -s flow/synth.ys > /dev/null 2>&1 || { echo "synthesis failed"; exit 1; }
sta -no_splash flow/sta.tcl < /dev/null > results/sta.log 2>&1
grep -q 'slack (' results/sta.log || { echo "timing failed: see results/sta.log"; exit 1; }
grep 'slack (' results/sta.log
