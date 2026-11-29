# Timing of a netlist without a clock and without a delay constraint: the tool finds no path. It ends with exit
# code 0 and prints a wns of 0.
read_liberty /work/lib/sg13g2_stdcell_typ_1p20V_25C.lib
read_verilog inv_top.v
link_design top
report_checks
report_wns
report_tns
report_worst_slack
