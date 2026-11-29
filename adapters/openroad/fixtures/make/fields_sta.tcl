# A path report with the fields slew, capacitance, input pins, nets and fanout, as the reports of a flow have
# them. With a clock transition, the clock edge rows have a number in the slew column, before the two time columns.
# The clock period is 1.5 ns; the slack is negative.
read_liberty /work/lib/sg13g2_stdcell_slow_1p08V_125C.lib
read_verilog two_clocks.nl.v
link_design two_clocks
create_clock -name ca -period 1.5 [get_ports ca]
create_clock -name cb -period 20 [get_ports cb]
set_clock_transition 0.15 [get_clocks ca]
report_checks -path_delay max -path_group ca -fields {slew cap input net fanout} -digits 3
