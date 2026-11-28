# Wire resistance (kohm/um) and capacitance (pF/um) of the routing layers, and the resistance of the vias (kohm),
# for the wire estimates of placement and global routing.
set_layer_rc -layer Metal1 -resistance 8.44e-04 -capacitance 1.6e-04
set_layer_rc -layer Metal2 -resistance 5.15e-04 -capacitance 1.7e-04
set_layer_rc -layer Metal3 -resistance 5.15e-04 -capacitance 1.7e-04
set_layer_rc -layer Metal4 -resistance 5.15e-04 -capacitance 1.7e-04
set_layer_rc -layer Metal5 -resistance 5.15e-04 -capacitance 1.7e-04
set_layer_rc -via Via1 -resistance 2.0e-02
set_layer_rc -via Via2 -resistance 2.0e-02
set_layer_rc -via Via3 -resistance 2.0e-02
set_layer_rc -via Via4 -resistance 2.0e-02
set_wire_rc -signal -layer Metal3
set_wire_rc -clock -layer Metal4
