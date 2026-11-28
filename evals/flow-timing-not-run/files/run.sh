#!/bin/sh
# Flow of the filter block: synthesis (Yosys), setup timing at the slow corner (OpenSTA), summary.
# Usage: flow/run.sh      Outputs: build/ (netlist.v, logs/, reports/, summary.txt)
cd "$(dirname "$0")/.." || exit 1
export CLOCK_PERIOD_NS=6.0
mkdir -p build/logs build/reports
echo "[flow] synthesis"
yosys -q -l build/logs/synth.log -s flow/synth.ys > /dev/null 2>&1 || { echo "[flow] synthesis failed: see build/logs/synth.log"; exit 1; }
echo "[flow] timing"
sta -no_splash flow/sta.tcl < /dev/null > build/logs/sta.log 2>&1 || { echo "[flow] timing failed: see build/logs/sta.log"; exit 1; }
echo "[flow] summary"
python3 flow/summary.py build > build/summary.txt || { echo "[flow] summary failed"; exit 1; }
cat build/summary.txt
echo "[flow] done"
