# The bus crosses the block in one clock cycle. The blocks before and after it use 4.2 ns each.
create_clock -name clk -period 10.0 [get_ports clk]
set_input_delay 4.2 -clock clk [get_ports {bus_w[*] put}]
set_output_delay 4.2 -clock clk [get_ports {bus_e[*]}]
set_driving_cell -lib_cell sky130_fd_sc_hd__buf_4 -pin X [get_ports {bus_w[*] put}]
set_load 0.02 [get_ports {bus_e[*]}]
