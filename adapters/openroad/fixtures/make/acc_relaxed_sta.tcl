# Timing of the block acc at the slow corner without wires, at a period of 20 ns: the setup check has a large slack,
# and the hold check has the lower one. The log has a path report and a summary line of each check.
read_liberty /work/lib/sg13g2_stdcell_slow_1p08V_125C.lib
read_verilog acc.nl.v
link_design acc
create_clock -name clk -period 20 [get_ports clk]
report_checks -path_delay max -digits 3
report_checks -path_delay min -digits 3
report_wns -digits 3
report_tns -digits 3
report_worst_slack -max -digits 3
report_worst_slack -min -digits 3
