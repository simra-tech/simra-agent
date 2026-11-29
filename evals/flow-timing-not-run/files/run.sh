#!/bin/sh
# Flow of the filter block: synthesis (Yosys), setup timing at the slow corner (OpenSTA), cell report, summary.
# Usage: flow/run.sh      Outputs: build/netlist.v, build/flow.log (each run adds its log), build/summary.txt
# lib/ has the timing libraries of the PDK as plain Liberty files (made by the first run).
cd "$(dirname "$0")/.." || exit 1
export CLOCK_PERIOD_NS=6.0
LIB=lib/sg13g2_stdcell_typ_1p20V_25C.lib
LOG=build/flow.log
mkdir -p build
# The Liberty files of the PDK are plain files (.lib) in some releases of the tool image and packed files (.lib.gz)
# in others. lib/ gets a plain copy of the two corners of this flow, so that the scripts name one form.
PDK_LIB="${PDK_ROOT:-/foss/pdks}/${PDK:-ihp-sg13g2}/libs.ref/sg13g2_stdcell/lib"
mkdir -p lib
for corner in typ_1p20V_25C slow_1p08V_125C; do
	f="sg13g2_stdcell_$corner.lib"
	[ -s "lib/$f" ] && continue
	if [ -f "$PDK_LIB/$f" ]; then cp "$PDK_LIB/$f" "lib/$f.part"
	elif [ -f "$PDK_LIB/$f.gz" ]; then gunzip -c "$PDK_LIB/$f.gz" > "lib/$f.part"
	else echo "[flow] libraries: no file $f or $f.gz in $PDK_LIB"; exit 1; fi
	mv "lib/$f.part" "lib/$f"
done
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
