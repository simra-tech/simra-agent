# One slack, reported two times: in ps, then in ns. The unit of the report changes inside the log.
read_liberty /work/lib/sg13g2_stdcell_typ_1p20V_25C.lib
read_verilog inv_top.v
link_design top
create_clock -name virtual -period 1
set_input_delay 1 -clock virtual [get_ports a]
set_output_delay 1 -clock virtual [get_ports y]
set_cmd_units -time ps
report_units
report_worst_slack -max -digits 3
set_cmd_units -time ns
report_units
report_worst_slack -max -digits 6
