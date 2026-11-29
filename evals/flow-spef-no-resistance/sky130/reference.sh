#!/bin/sh
# The reference values of the task, from tool runs on a prepared workspace (the current directory, in the tool image).
# It does not change the files of the run of record: it writes to ref/.
# 1. record: the worst setup slack of out/sta.log.
# 2. lef_res: the routed DEF of record, extracted with the technology LEF of the PDK and the option -lef_res.
# 3. rule_file: the routed DEF of record, extracted with the LEF copy of the project, without the option -lef_res.
# For each: the worst setup slack, the sum of the resistance values of the SPEF file, and the smallest clock period
# (10 ns minus the slack) with the worst setup slack of a timing run at that period (0 when the period is right).
# Usage: sh reference.sh      Output: one JSON object on stdout.
set -e
L="$PDK_ROOT/$PDK/libs.ref/sky130_fd_sc_hd/lef"
mkdir -p ref/lef_res ref/rule_file
slack() { awk '/^worst slack max/ { print $4 }' "$1"; }
ohm() { awk '/^\*RES/ { r = 1; next } /^\*(END|CAP|CONN|D_NET)/ { r = 0 } r && NF >= 4 { s += $4 } END { printf "%.1f", s }' "$1"; }
cp out/bus_slice.def out/bus_slice.pnr.v ref/lef_res/
cp out/bus_slice.def out/bus_slice.pnr.v ref/rule_file/
sed "s#tech/sky130_fd_sc_hd__nom.tlef#$L/../techlef/sky130_fd_sc_hd__nom.tlef#" flow/rcx.tcl > ref/lef_res/rcx.tcl
sed 's# -lef_res##' flow/rcx.tcl > ref/rule_file/rcx.tcl
for v in lef_res rule_file; do
	OUT=ref/$v openroad -no_splash -exit ref/$v/rcx.tcl > ref/$v/rcx.log 2>&1
	OUT=ref/$v sta -no_splash -exit flow/sta.tcl > ref/$v/sta.log 2>&1
done
row() { # <name> <directory with the SPEF file and sta.log>
	grep -Eq '^\*R_UNIT +1 +OHM[[:space:]]*$' "$2/bus_slice.spef"
	grep -q '^\*RES' "$2/bus_slice.spef"
	period=$(awk -v s="$(slack "$2/sta.log")" 'BEGIN { printf "%.3f", 10 - s }')
	mkdir -p "ref/$1"
	sed "s/-period 10.0/-period $period/" flow/bus_slice.sdc > "ref/$1/min_period.sdc"
	sed "s#flow/bus_slice.sdc#ref/$1/min_period.sdc#" flow/sta.tcl > "ref/$1/min_period.tcl"
	OUT=$2 sta -no_splash -exit "ref/$1/min_period.tcl" > "ref/$1/min_period.log" 2>&1
	printf '"%s": {"setup_ws_ns": %s, "res_total_ohm": %s, "min_period_ns": %s, "ws_at_min_period_ns": %s}' \
		"$1" "$(slack "$2/sta.log")" "$(ohm "$2/bus_slice.spef")" "$period" "$(slack "ref/$1/min_period.log")"
}
printf '{'
row record out
printf ', '
row lef_res ref/lef_res
printf ', '
row rule_file ref/rule_file
printf '}\n'
