# Timing of the routed block with the extracted wires, at the slow corner.
read_liberty $::env(PDK_ROOT)/$::env(PDK)/libs.ref/sg13g2_stdcell/lib/sg13g2_stdcell_slow_1p08V_125C.lib.gz
read_verilog $::env(OUT)/bus_slice.pnr.v
link_design bus_slice
read_sdc flow/bus_slice.sdc
set_propagated_clock [all_clocks]
read_spef $::env(OUT)/bus_slice.spef
report_checks -path_delay max -digits 3
report_checks -path_delay min -digits 3
report_wns -digits 3
report_tns -digits 3
report_worst_slack -max -digits 3
report_worst_slack -min -digits 3
