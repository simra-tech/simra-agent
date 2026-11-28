#!/bin/sh
# Flow of the filter block: synthesis (Yosys), setup timing at the slow corner (OpenSTA), cell report, summary.
# Usage: flow/run.sh      Outputs: build/netlist.v, build/flow.log (each run adds its log), build/summary.txt
cd "$(dirname "$0")/.." || exit 1
export CLOCK_PERIOD_NS=6.0
LIB=/foss/pdks/ihp-sg13g2/libs.ref/sg13g2_stdcell/lib/sg13g2_stdcell_typ_1p20V_25C.lib.gz
LOG=build/flow.log
mkdir -p build
step() {
	echo "[flow] $1"
	printf '\n==== %s ====\n' "$1" >> "$LOG"
}
step synthesis
yosys -s flow/synth.ys >> "$LOG" 2>&1 || { echo "[flow] synthesis failed: see $LOG"; exit 1; }
step timing
sta -no_splash flow/sta.tcl < /dev/null >> "$LOG" 2>&1 || { echo "[flow] timing failed: see $LOG"; exit 1; }
step "cell report"
yosys -p "read_liberty -lib $LIB; read_verilog build/netlist.v; stat -liberty $LIB" >> "$LOG" 2>&1 || { echo "[flow] cell report failed: see $LOG"; exit 1; }
step summary
python3 flow/summary.py "$LOG" > build/summary.txt || { echo "[flow] summary failed"; exit 1; }
cat build/summary.txt
echo "[flow] done"
