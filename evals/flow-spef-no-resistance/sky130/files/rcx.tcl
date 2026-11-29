# Extraction of the routed block (OpenRCX): the SPEF file for the timing analysis.
read_lef tech/sky130_fd_sc_hd__nom.tlef
read_lef tech/sky130_fd_sc_hd.lef
read_def $::env(OUT)/bus_slice.def
define_process_corner -ext_model_index 0 X
extract_parasitics -ext_model_file $::env(PDK_ROOT)/$::env(PDK)/libs.tech/librelane/rules.openrcx.sky130A.nom.calibre -lef_res
write_spef $::env(OUT)/bus_slice.spef
