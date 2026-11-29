# The worst slack, the worst negative slack and the total negative slack of one corner, printed in the form of a
# flow script: a title line with the check, then a line '<corner>: <value>'. Clocks: ca at 20 ns and cb at 2 ns.
read_liberty /work/lib/sg13g2_stdcell_slow_1p08V_125C.lib
read_verilog two_clocks.nl.v
link_design two_clocks
create_clock -name ca -period 20 [get_ports ca]
create_clock -name cb -period 2 [get_ports cb]
report_units
set corner_name nom_slow_1p08V_125C
foreach {title command} {"Worst Slack" worst_slack "Worst Negative Slack" worst_negative_slack "Total Negative Slack" total_negative_slack} {
    foreach {check flag} {Setup -max Hold -min} {
        puts "\n==========================================================================="
        puts "$title ($check)"
        puts "============================================================================"
        puts "$corner_name: [$command $flag]"
    }
}
report_clock_properties
