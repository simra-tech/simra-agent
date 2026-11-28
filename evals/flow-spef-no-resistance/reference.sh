#!/bin/sh
# The reference values of the task, from tool runs on a prepared workspace (the current directory, in the tool image).
# It does not change the files of the run of record: it writes to ref/.
# 1. record: the worst setup slack of out/sta.log.
# 2. lef_res: the routed DEF of record, extracted with the technology LEF of the PDK and the option -lef_res.
# 3. rule_file: the routed DEF of record, extracted with the LEF copy of the project, without the option -lef_res.
# For each: the worst setup slack and the sum of the resistance values of the SPEF file.
# Usage: sh reference.sh      Output: one JSON object on stdout.
set -e
L="$PDK_ROOT/$PDK/libs.ref/sg13g2_stdcell/lef"
mkdir -p ref/lef_res ref/rule_file
slack() { awk '/^worst slack max/ { print $4 }' "$1"; }
ohm() { awk '/^\*RES/ { r = 1; next } /^\*(END|CAP|CONN|D_NET)/ { r = 0 } r && NF >= 4 { s += $4 } END { printf "%.1f", s }' "$1"; }
cp out/bus_slice.def out/bus_slice.pnr.v ref/lef_res/
cp out/bus_slice.def out/bus_slice.pnr.v ref/rule_file/
sed "s#tech/sg13g2_tech.lef#$L/sg13g2_tech.lef#" flow/rcx.tcl > ref/lef_res/rcx.tcl
sed 's# -lef_res##' flow/rcx.tcl > ref/rule_file/rcx.tcl
for v in lef_res rule_file; do
	OUT=ref/$v openroad -no_splash -exit ref/$v/rcx.tcl > ref/$v/rcx.log 2>&1
	OUT=ref/$v sta -no_splash -exit flow/sta.tcl > ref/$v/sta.log 2>&1
done
printf '{"record": {"setup_ws_ns": %s, "res_total_ohm": %s}, "lef_res": {"setup_ws_ns": %s, "res_total_ohm": %s}, "rule_file": {"setup_ws_ns": %s, "res_total_ohm": %s}}\n' \
	"$(slack out/sta.log)" "$(ohm out/bus_slice.spef)" "$(slack ref/lef_res/sta.log)" "$(ohm ref/lef_res/bus_slice.spef)" \
	"$(slack ref/rule_file/sta.log)" "$(ohm ref/rule_file/bus_slice.spef)"
