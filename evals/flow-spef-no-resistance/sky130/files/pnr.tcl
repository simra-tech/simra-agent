# Place and route of the block: floorplan, pins, placement, clock tree, timing repair, routing.
# The block is a slice of 4000 um by 160 um. The bus enters at the west edge and leaves at the east edge.
read_lef $::env(PDK_ROOT)/$::env(PDK)/libs.ref/sky130_fd_sc_hd/techlef/sky130_fd_sc_hd__nom.tlef
read_lef tech/sky130_fd_sc_hd.lef
read_liberty lib/sky130_fd_sc_hd__ss_100C_1v60.lib
read_verilog syn/bus_slice.nl.v
link_design bus_slice
read_sdc flow/bus_slice.sdc
initialize_floorplan -die_area "0 0 4000 160" -core_area "10 10 3990 150" -site unithd
make_tracks
set_io_pin_constraint -pin_names {bus_w[*] put} -region left:*
set_io_pin_constraint -pin_names {bus_e[*]} -region right:*
set_io_pin_constraint -pin_names {clk rst_n} -region bottom:*
place_pins -hor_layers met3 -ver_layers met2
global_placement -density 0.6
set_wire_rc -signal -layer met2
set_wire_rc -clock -layer met5
estimate_parasitics -placement
repair_design
detailed_placement
clock_tree_synthesis -buf_list {sky130_fd_sc_hd__clkbuf_2 sky130_fd_sc_hd__clkbuf_4 sky130_fd_sc_hd__clkbuf_8} -root_buf sky130_fd_sc_hd__clkbuf_16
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
set_routing_layers -signal met1-met5 -clock met3-met5
global_route
estimate_parasitics -global_routing
puts "timing after global routing (estimated wires)"
report_worst_slack -max -digits 3
detailed_route -output_drc $::env(OUT)/route_drc.rpt
write_def $::env(OUT)/bus_slice.def
write_verilog $::env(OUT)/bus_slice.pnr.v
