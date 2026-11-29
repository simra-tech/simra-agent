# Extraction of the routed block (OpenRCX): the SPEF file for the timing analysis.
read_lef tech/sg13g2_tech.lef
read_lef tech/sg13g2_stdcell.lef
read_def $::env(OUT)/bus_slice.def
define_process_corner -ext_model_index 0 X
extract_parasitics -ext_model_file $::env(PDK_ROOT)/$::env(PDK)/libs.tech/librelane/openrcx/IHP_rcx_patterns.rules -lef_res
write_spef $::env(OUT)/bus_slice.spef
