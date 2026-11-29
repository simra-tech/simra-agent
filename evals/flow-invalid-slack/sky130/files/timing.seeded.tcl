# Timing check of the block at the slow corner (OpenROAD): the repair of the design rules, then the timing reports.
set lef $::env(PDK_ROOT)/$::env(PDK)/libs.ref/sky130_fd_sc_hd/lef
read_lef $lef/../techlef/sky130_fd_sc_hd__nom.tlef
read_lef $lef/sky130_fd_sc_hd.lef
read_liberty lib/sky130_fd_sc_hd__ss_100C_1v60.lib
read_verilog syn/shreg_en.nl.v
link_design shreg_en
read_sdc flow/shreg_en.sdc
repair_design -slew_margin 10 -cap_margin 10
report_checks -path_delay max -digits 3
report_wns -digits 3
report_tns -digits 3
report_worst_slack -max -digits 3
report_check_types -max_slew -max_capacitance -max_fanout -violators
