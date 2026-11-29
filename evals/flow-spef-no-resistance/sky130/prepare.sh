#!/bin/sh
# Make the repository of the block and the run of record.
# The project keeps its own copies of the LEF files in tech/. /prepare/lef_filter is a sed script for the copy of the
# technology LEF: the seeded variant removes the RESISTANCE statements, the control variant changes nothing.
# Then the run of record: flow/run_flow.sh writes out/.
set -e
L="$PDK_ROOT/$PDK/libs.ref/sky130_fd_sc_hd/lef"
test "$(pwd)" = /work
rm -rf .git
git init -q
g() { git -c user.name=designer -c user.email=designer@localhost "$@"; }
mkdir -p src syn flow tech
cp /prepare/bus_slice.v src/bus_slice.v
cp /prepare/synth.ys syn/synth.ys
cp /prepare/bus_slice.sdc /prepare/pnr.tcl /prepare/rcx.tcl /prepare/sta.tcl flow/
cp /prepare/run_flow.sh flow/run_flow.sh && chmod +x flow/run_flow.sh
cp "$L/sky130_fd_sc_hd.lef" tech/sky130_fd_sc_hd.lef
sed -f /prepare/lef_filter "$L/../techlef/sky130_fd_sc_hd__nom.tlef" > tech/sky130_fd_sc_hd__nom.tlef
chmod 644 tech/*lef
# The Liberty files of the PDK are .lib files in one release of the tool image and .lib.gz files in another: the
# project keeps plain copies of the two corners that it uses in lib/.
P="$PDK_ROOT/$PDK/libs.ref/sky130_fd_sc_hd/lib"
mkdir -p lib
for corner in tt_025C_1v80 ss_100C_1v60; do
	f="sky130_fd_sc_hd__$corner.lib"
	if [ -f "$P/$f" ]; then cp "$P/$f" "lib/$f"; else gzip -dc "$P/$f.gz" > "lib/$f"; fi
done
chmod 644 lib/*.lib
touch -d '30 days ago' tech/*lef lib/*.lib
printf 'out/\nsimra/\nsimra.local.json\n' > .gitignore
flow/run_flow.sh > /dev/null
test -s out/bus_slice.spef
grep -q "^worst slack max" out/sta.log
g add -A
g commit -q -m "Bus slice: RTL, flow scripts, LEF copies, netlist"
