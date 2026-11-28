# Timing check of the block at the slow corner (OpenROAD): the repair of the design rules, then the timing reports.
set lef $::env(PDK_ROOT)/$::env(PDK)/libs.ref/sg13g2_stdcell/lef
read_lef $lef/sg13g2_tech.lef
read_lef $lef/sg13g2_stdcell.lef
read_liberty $::env(PDK_ROOT)/$::env(PDK)/libs.ref/sg13g2_stdcell/lib/sg13g2_stdcell_slow_1p08V_125C.lib.gz
read_verilog syn/shreg_en.nl.v
link_design shreg_en
read_sdc flow/shreg_en.sdc
repair_design
report_checks -path_delay max -digits 3
report_wns -digits 3
report_tns -digits 3
report_worst_slack -max -digits 3
report_check_types -max_slew -max_capacitance -max_fanout -violators
