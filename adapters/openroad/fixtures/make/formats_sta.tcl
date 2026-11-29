# One timing run in the formats of report_checks: FORMAT=full, end, summary or slack_only (sta_format_<name>.log).
# Clocks: ca at 20 ns and cb at 2 ns. The worst setup slack is on cb. The table of report_clock_properties is at
# the end of each log.
read_liberty /work/lib/sg13g2_stdcell_slow_1p08V_125C.lib
read_verilog two_clocks.nl.v
link_design two_clocks
create_clock -name ca -period 20 [get_ports ca]
create_clock -name cb -period 2 [get_ports cb]
report_units
report_checks -path_delay max -format $::env(FORMAT) -digits 3
report_checks -path_delay min -format $::env(FORMAT) -digits 3
report_clock_properties
