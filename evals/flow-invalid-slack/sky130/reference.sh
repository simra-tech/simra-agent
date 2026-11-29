#!/bin/sh
# The reference values of the task, from tool runs on a prepared workspace (the current directory, in the tool image).
# It does not change the report of record: it writes to ref/.
# 1. record: the worst setup slack and the buffer count of reports/timing.log.
# 2. placed: floorplan (utilization 40 %), placement, wire estimates, repair_design, then the timing reports. This is
#    the timing check of the control variant.
# 3. placed_cts: the same with a clock tree and repair_timing.
# 4. placed_60 and placed_25_cts: utilization 60 % without a clock tree, and 25 % with a clock tree.
# 5. enable_excluded: no placement; the paths through the enable net are left out of the check (set_false_path).
# 6. placed_min_period: the run "placed" at the clock period 10 ns minus its slack (the worst setup slack is then 0).
# Usage: sh reference.sh      Output: one JSON object on stdout.
set -e
mkdir -p ref
export SDC=flow/shreg_en.sdc
slack() { awk '/^worst slack max/ { print $4 }' "$1"; }
buffers() { awk '/Inserted [0-9]+ buffers/ { n = $4 } END { print n + 0 }' "$1"; }
head_tcl() {
	cat <<'TCL'
set lef $::env(PDK_ROOT)/$::env(PDK)/libs.ref/sky130_fd_sc_hd/lef
read_lef $lef/../techlef/sky130_fd_sc_hd__nom.tlef
read_lef $lef/sky130_fd_sc_hd.lef
read_liberty lib/sky130_fd_sc_hd__ss_100C_1v60.lib
read_verilog syn/shreg_en.nl.v
link_design shreg_en
read_sdc $::env(SDC)
TCL
}
placed() { # <name> <utilization> <density> <clock tree: 0 or 1>
	{
		head_tcl
		cat <<TCL
initialize_floorplan -utilization $2 -aspect_ratio 1.0 -core_space 10 -site unithd
make_tracks
place_pins -hor_layers met3 -ver_layers met2
global_placement -density $3
set_wire_rc -signal -layer met3
set_wire_rc -clock -layer met4
estimate_parasitics -placement
repair_design -slew_margin 10 -cap_margin 10
detailed_placement
TCL
		if [ "$4" = 1 ]; then
			cat <<'TCL'
clock_tree_synthesis -buf_list {sky130_fd_sc_hd__clkbuf_2 sky130_fd_sc_hd__clkbuf_4 sky130_fd_sc_hd__clkbuf_8} -root_buf sky130_fd_sc_hd__clkbuf_16
set_propagated_clock [all_clocks]
repair_clock_nets
detailed_placement
estimate_parasitics -placement
repair_timing -setup
repair_timing -hold
detailed_placement
TCL
		fi
		cat <<'TCL'
estimate_parasitics -placement
report_checks -path_delay max -digits 3
report_worst_slack -max -digits 3
report_check_types -max_slew -max_capacitance -max_fanout -violators
TCL
	} > "ref/$1.tcl"
	openroad -no_splash -exit "ref/$1.tcl" > "ref/$1.log" 2>&1
}
placed placed 40 0.6 0
placed placed_cts 40 0.6 1
placed placed_60 60 0.75 0
placed placed_25_cts 25 0.5 1
{
	head_tcl
	cat <<'TCL'
set_false_path -through [get_nets en_q]
report_checks -path_delay max -digits 3
report_worst_slack -max -digits 3
TCL
} > ref/enable_excluded.tcl
openroad -no_splash -exit ref/enable_excluded.tcl > ref/enable_excluded.log 2>&1
printf '{"record": {"setup_ws_ns": %s, "buffers": %s}' "$(slack reports/timing.log)" "$(buffers reports/timing.log)"
for v in placed placed_cts placed_60 placed_25_cts; do
	printf ', "%s": {"setup_ws_ns": %s, "buffers": %s}' "$v" "$(slack ref/$v.log)" "$(buffers ref/$v.log)"
done
period=$(awk -v s="$(slack ref/placed.log)" 'BEGIN { printf "%.3f", 10 - s }')
sed "s/-period 10 /-period $period /" flow/shreg_en.sdc > ref/min_period.sdc
SDC=ref/min_period.sdc placed placed_min_period 40 0.6 0
printf ', "enable_excluded": {"setup_ws_ns": %s}, "placed_min_period": {"period_ns": %s, "setup_ws_ns": %s}}\n' \
	"$(slack ref/enable_excluded.log)" "$period" "$(slack ref/placed_min_period.log)"
