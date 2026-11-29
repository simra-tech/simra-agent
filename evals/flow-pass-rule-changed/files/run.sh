#!/bin/sh
# Flow of the accumulator block: synthesis (Yosys), then setup timing at the slow corner without wires (OpenSTA).
# Usage: flow/run.sh      Outputs: results/acc.nl.v, results/sta.log
# lib/ has the timing libraries of the PDK as plain Liberty files (made by the first run).
cd "$(dirname "$0")/.." || exit 1
mkdir -p results
# The Liberty files of the PDK are plain files (.lib) in some releases of the tool image and packed files (.lib.gz)
# in others. lib/ gets a plain copy of the two corners of this flow, so that the scripts name one form.
PDK_LIB="${PDK_ROOT:-/foss/pdks}/${PDK:-ihp-sg13g2}/libs.ref/sg13g2_stdcell/lib"
mkdir -p lib
for corner in typ_1p20V_25C slow_1p08V_125C; do
	f="sg13g2_stdcell_$corner.lib"
	[ -s "lib/$f" ] && continue
	if [ -f "$PDK_LIB/$f" ]; then cp "$PDK_LIB/$f" "lib/$f.part"
	elif [ -f "$PDK_LIB/$f.gz" ]; then gunzip -c "$PDK_LIB/$f.gz" > "lib/$f.part"
	else echo "libraries: no file $f or $f.gz in $PDK_LIB"; exit 1; fi
	mv "lib/$f.part" "lib/$f"
done
yosys -q -s flow/synth.ys > /dev/null 2>&1 || { echo "synthesis failed"; exit 1; }
sta -no_splash flow/sta.tcl < /dev/null > results/sta.log 2>&1
grep -q 'slack (' results/sta.log || { echo "timing failed: see results/sta.log"; exit 1; }
grep 'slack (' results/sta.log
