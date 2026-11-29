# Timing of a block with two clocks: ca at 20 ns and cb at 0.1 ns. The script prints its two create_clock lines.
# PATHS=ca gives the path report of ca only, then the worst slack of the design, which is on cb
# (sta_two_clocks_one_path.log). PATHS="ca cb" gives the path report of each clock (sta_two_clocks.log).
read_liberty /work/lib/sg13g2_stdcell_slow_1p08V_125C.lib
read_verilog two_clocks.nl.v
link_design two_clocks
report_units
foreach {name period} {ca 20 cb 0.1} {
    puts "create_clock -name $name -period $period \[get_ports $name\]"
    create_clock -name $name -period $period [get_ports $name]
}
foreach group $::env(PATHS) {
    report_checks -path_delay max -path_group $group -digits 3
}
report_worst_slack -max -digits 3
