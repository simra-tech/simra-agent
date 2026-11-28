# Place and route of the block: floorplan, pins, placement, clock tree, timing repair, routing.
# The block is a slice of 4000 um by 160 um. The bus enters at the west edge and leaves at the east edge.
read_lef tech/sg13g2_tech.lef
read_lef tech/sg13g2_stdcell.lef
read_liberty $::env(PDK_ROOT)/$::env(PDK)/libs.ref/sg13g2_stdcell/lib/sg13g2_stdcell_slow_1p08V_125C.lib.gz
read_verilog syn/bus_slice.nl.v
link_design bus_slice
read_sdc flow/bus_slice.sdc
initialize_floorplan -die_area "0 0 4000 160" -core_area "10 10 3990 150" -site CoreSite
make_tracks
set_io_pin_constraint -pin_names {bus_w[*] put} -region left:*
set_io_pin_constraint -pin_names {bus_e[*]} -region right:*
set_io_pin_constraint -pin_names {clk rst_n} -region bottom:*
place_pins -hor_layers Metal3 -ver_layers Metal2
global_placement -density 0.6
source flow/setrc.tcl
estimate_parasitics -placement
repair_design
detailed_placement
clock_tree_synthesis -buf_list {sg13g2_buf_2 sg13g2_buf_4 sg13g2_buf_8} -root_buf sg13g2_buf_8
set_propagated_clock [all_clocks]
repair_clock_nets
detailed_placement
estimate_parasitics -placement
repair_timing -setup -setup_margin 0.1
repair_timing -hold
detailed_placement
check_placement
puts "timing after placement (estimated wires)"
report_worst_slack -max -digits 3
set_routing_layers -signal Metal2-Metal5 -clock Metal2-Metal5
global_route
estimate_parasitics -global_routing
puts "timing after global routing (estimated wires)"
report_worst_slack -max -digits 3
detailed_route -output_drc $::env(OUT)/route_drc.rpt
write_def $::env(OUT)/bus_slice.def
write_verilog $::env(OUT)/bus_slice.pnr.v
