# Timing of the block acc with the ASAP7 libraries. The tool takes its units from the first Liberty file: the
# period of create_clock and all times of the report are in ps. The script has no report_units and no
# set_cmd_units command, so the log does not state the unit.
read_liberty /work/lib/asap7sc7p5t_AO_RVT_SS_nldm_211120.lib
read_liberty /work/lib/asap7sc7p5t_OA_RVT_SS_nldm_211120.lib
read_liberty /work/lib/asap7sc7p5t_SIMPLE_RVT_SS_nldm_211120.lib
read_liberty /work/lib/asap7sc7p5t_INVBUF_RVT_SS_nldm_220122.lib
read_liberty /work/lib/asap7sc7p5t_SEQ_RVT_SS_nldm_220123.lib
read_verilog acc.asap7.nl.v
link_design acc
create_clock -name clk -period 500 [get_ports clk]
report_checks -path_delay max -digits 3
report_wns -digits 3
report_tns -digits 3
