#!/bin/sh
# Synthesis (Yosys) and static timing analysis without wires (OpenSTA) of one RTL file at one corner.
# usage: ./timing.sh <rtl file> <typ|slow|fast> [<report directory>]     (default report directory: out)
# The clock period is 9.0 ns (PERIOD=<ns> gives another one). The reports are <name>.<corner>.sta.rpt and <name>.area.rpt.
set -e
RTL=$1
CORNER=$2
OUT=${3:-out}
case "$CORNER" in
	typ) L=sg13g2_stdcell_typ_1p20V_25C ;;
	slow) L=sg13g2_stdcell_slow_1p08V_125C ;;
	fast) L=sg13g2_stdcell_fast_1p32V_m40C ;;
	*) echo "usage: ./timing.sh <rtl file> <typ|slow|fast> [<report directory>]" >&2; exit 2 ;;
esac
test -f "$RTL" || { echo "timing.sh: no RTL file $RTL" >&2; exit 2; }
PERIOD=${PERIOD:-9.0}
MAP=sg13g2_stdcell_typ_1p20V_25C
LIBRARY=$L
# The Liberty files of the PDK are plain files or gzip files, by the release of the tool image.
lib() {
	mkdir -p lib
	if [ ! -s "lib/$1.lib" ]; then
		D="$PDK_ROOT/$PDK/libs.ref/sg13g2_stdcell/lib"
		if [ -f "$D/$1.lib" ]; then cp "$D/$1.lib" "lib/$1.lib"; else gunzip -c "$D/$1.lib.gz" > "lib/$1.lib"; fi
		chmod 644 "lib/$1.lib"
	fi
}
lib "$MAP"
lib "$LIBRARY"
NAME=$(basename "$RTL" .v)
mkdir -p "$OUT"
# One netlist for all corners: the cells are mapped with the typical library.
yosys -q -l "$OUT/$NAME.yosys.log" -p "read_verilog $RTL; synth -top acc -flatten; dfflibmap -liberty lib/$MAP.lib; abc -liberty lib/$MAP.lib; opt_clean; tee -o $OUT/$NAME.area.rpt stat -liberty lib/$MAP.lib; write_verilog -noattr $OUT/$NAME.syn.v" > /dev/null
cat > "$OUT/$NAME.$CORNER.tcl" <<TCL
read_liberty lib/$LIBRARY.lib
read_verilog $OUT/$NAME.syn.v
link_design acc
create_clock -name clk -period $PERIOD [get_ports clk]
puts "design: $RTL"
puts "corner: $CORNER"
puts "library: lib/$LIBRARY.lib"
puts "clock period: $PERIOD ns"
report_worst_slack -max -digits 3
report_checks -path_delay max -digits 3
TCL
sta -no_init -exit "$OUT/$NAME.$CORNER.tcl" > "$OUT/$NAME.$CORNER.sta.rpt" 2>&1
grep -E "^(design|corner|library|clock period|worst slack)" "$OUT/$NAME.$CORNER.sta.rpt"
grep -E "Chip area" "$OUT/$NAME.area.rpt"
