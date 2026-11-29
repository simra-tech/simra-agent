# A path with three clock periods between its launch edge and its capture edge (set_multicycle_path 3 -setup).
# The period of the clock cb is 0.1 ns; the path report shows two rise edges of cb that are 0.3 ns apart.
# The table of report_clock_properties, after the path report, has the period.
read_liberty /work/lib/sg13g2_stdcell_slow_1p08V_125C.lib
read_verilog two_clocks.nl.v
link_design two_clocks
create_clock -name ca -period 20 [get_ports ca]
create_clock -name cb -period 0.1 [get_ports cb]
set_multicycle_path 3 -setup -from [get_clocks cb] -to [get_clocks cb]
report_units
report_checks -path_delay max -path_group cb -digits 3
report_clock_properties
