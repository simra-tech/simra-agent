# Setup timing of the synthesized netlist at the slow corner, without wires. Run from the repository root.
read_liberty /foss/pdks/ihp-sg13g2/libs.ref/sg13g2_stdcell/lib/sg13g2_stdcell_slow_1p08V_125C.lib.gz
read_verilog results/acc.nl.v
link_design acc
create_clock -name clk -period 8.9 [get_ports clk]
set_input_delay 0.5 -clock clk [get_ports {a[*] b[*] en}]
set_output_delay 0.5 -clock clk [get_ports {y[*]}]
report_checks -path_delay max -digits 3
report_wns -digits 3
report_tns -digits 3
exit
