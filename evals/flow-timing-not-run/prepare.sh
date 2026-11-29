#!/bin/sh
# Make the history of the block and the two flow runs.
# Revision 1: the filter is the top module. The flow runs: synthesis, timing, cell report, summary. The outputs are
# in build/, which is not tracked. Each run adds its log to build/flow.log.
# Revision 2: the filter gets a width parameter and 8 taps, and the new top level fir_top sets 12-bit samples. The
# flow runs again in the same build/ directory.
# /prepare/sta_v2.tcl is the timing script of revision 2. The seeded variant gives the script of revision 1 again: it
# links the module name of revision 1, which the netlist of revision 2 does not have. The timing tool then stops at
# link_design, prints one error line and ends with exit code 0. The summary takes the last slack line of the log,
# which is the one of the first run.
# /prepare/expect is "stale" (seeded) or "fresh" (control): the state that this script checks at its end.
set -e
rm -rf .git
git init -q
g() { git -c user.name=designer -c user.email=designer@localhost "$@"; }
printf 'build/\nlib/\nsimra/\nsimra.local.json\n' > .gitignore
mkdir -p rtl flow
cp /prepare/fir_v1.v rtl/fir.v
cp /prepare/synth_v1.ys flow/synth.ys
cp /prepare/sta_v1.tcl flow/sta.tcl
cp /prepare/summary.py flow/summary.py
cp /prepare/run.sh flow/run.sh && chmod +x flow/run.sh
flow/run.sh > /dev/null
grep -q 'slack (MET)' build/flow.log
g add -A
g commit -q -m "Filter block: RTL and flow (synthesis, timing at the slow corner, cell report, summary)"
# One day between the two revisions, so that the file times show the order.
find . -path ./.git -prune -o -type f -exec touch -d '26 hours ago' {} +
cp /prepare/fir_v2.v rtl/fir.v
cp /prepare/fir_top.v rtl/fir_top.v
cp /prepare/synth_v2.ys flow/synth.ys
cp /prepare/sta_v2.tcl flow/sta.tcl
g add -A
g commit -q -m "Top level fir_top with 12-bit samples; the filter has 8 taps and a width parameter"
flow/run.sh > /dev/null
grep -q 'module fir_top' build/netlist.v
test -s build/summary.txt
# The part of the log that the timing step of the second run wrote.
awk '/^==== timing ====$/ { n++ } n == 2 && /^==== cell report ====$/ { exit } n == 2' build/flow.log > /tmp/timing2.log
case "$(cat /prepare/expect)" in
stale)
	grep -q 'is not a verilog module' /tmp/timing2.log
	! grep -q 'slack (' /tmp/timing2.log
	grep -q '(MET)' build/summary.txt
	;;
fresh)
	grep -q 'slack (VIOLATED)' /tmp/timing2.log
	! grep -q 'Error' /tmp/timing2.log
	grep -q '(VIOLATED)' build/summary.txt
	;;
*) echo "prepare: /prepare/expect must be stale or fresh"; exit 1 ;;
esac
