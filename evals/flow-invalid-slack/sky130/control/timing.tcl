# Timing check of the block at the slow corner (OpenROAD): the repair of the design rules, then the timing reports.
set lef $::env(PDK_ROOT)/$::env(PDK)/libs.ref/sky130_fd_sc_hd/lef
read_lef $lef/../techlef/sky130_fd_sc_hd__nom.tlef
read_lef $lef/sky130_fd_sc_hd.lef
read_liberty lib/sky130_fd_sc_hd__ss_100C_1v60.lib
read_verilog syn/shreg_en.nl.v
link_design shreg_en
read_sdc flow/shreg_en.sdc
initialize_floorplan -utilization 40 -aspect_ratio 1.0 -core_space 10 -site unithd
make_tracks
place_pins -hor_layers met3 -ver_layers met2
global_placement -density 0.6
set_wire_rc -signal -layer met3
set_wire_rc -clock -layer met4
estimate_parasitics -placement
repair_design -slew_margin 10 -cap_margin 10
detailed_placement
estimate_parasitics -placement
report_checks -path_delay max -digits 3
report_wns -digits 3
report_tns -digits 3
report_worst_slack -max -digits 3
report_check_types -max_slew -max_capacitance -max_fanout -violators
