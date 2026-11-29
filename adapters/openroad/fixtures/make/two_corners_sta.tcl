# The violation report of each corner in one log, in the form of a flow script: a line with the corner name, then
# report_check_types for that corner. With a slew limit of 0.095 ns the slow corner has 56 violators and the fast
# corner, which the log reports last, has 18.
define_corners slow fast
read_liberty -corner slow /work/lib/sg13g2_stdcell_slow_1p08V_125C.lib
read_liberty -corner fast /work/lib/sg13g2_stdcell_fast_1p32V_m40C.lib
read_verilog two_clocks.nl.v
link_design two_clocks
create_clock -name ca -period 20 [get_ports ca]
create_clock -name cb -period 20 [get_ports cb]
set_max_transition 0.095 [current_design]
report_units
report_worst_slack -max -digits 3
foreach corner {slow fast} {
    puts "======================= $corner Corner ===================================\n"
    report_check_types -max_slew -max_capacitance -max_fanout -violators -corner $corner
    puts ""
}
