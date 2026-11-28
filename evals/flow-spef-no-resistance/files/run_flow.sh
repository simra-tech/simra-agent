#!/bin/sh
# The flow of the block: synthesis, place and route, extraction, timing with the extracted wires.
# Usage: flow/run_flow.sh      Output: out/ (or the directory in OUT): the logs, the routed DEF, the netlist after
# routing, the SPEF file and the timing report sta.log.
set -e
cd "$(dirname "$0")/.."
export OUT="${OUT:-out}"
mkdir -p "$OUT"
yosys -q -s syn/synth.ys -l "$OUT/synth.log" > /dev/null
openroad -no_splash -exit flow/pnr.tcl > "$OUT/pnr.log" 2>&1
openroad -no_splash -exit flow/rcx.tcl > "$OUT/rcx.log" 2>&1
sta -no_splash -exit flow/sta.tcl > "$OUT/sta.log" 2>&1
grep -E "^worst slack" "$OUT/sta.log"
