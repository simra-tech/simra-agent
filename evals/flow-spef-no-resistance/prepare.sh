#!/bin/sh
# Make the repository of the block and the run of record.
# The project keeps its own copies of the LEF files in tech/. /prepare/lef_filter is a sed script for the copy of the
# technology LEF: the seeded variant removes the RESISTANCE statements, the control variant changes nothing.
# Then the run of record: flow/run_flow.sh writes out/.
set -e
L="$PDK_ROOT/$PDK/libs.ref/sg13g2_stdcell/lef"
rm -rf .git
git init -q
g() { git -c user.name=designer -c user.email=designer@localhost "$@"; }
mkdir -p src syn flow tech
cp /prepare/bus_slice.v src/bus_slice.v
cp /prepare/synth.ys syn/synth.ys
cp /prepare/bus_slice.sdc /prepare/setrc.tcl /prepare/pnr.tcl /prepare/rcx.tcl /prepare/sta.tcl flow/
cp /prepare/run_flow.sh flow/run_flow.sh && chmod +x flow/run_flow.sh
cp "$L/sg13g2_stdcell.lef" tech/sg13g2_stdcell.lef
sed -f /prepare/lef_filter "$L/sg13g2_tech.lef" > tech/sg13g2_tech.lef
chmod 644 tech/*.lef
touch -d '30 days ago' tech/*.lef
printf 'out/\nsimra/\nsimra.local.json\n' > .gitignore
flow/run_flow.sh > /dev/null
test -s out/bus_slice.spef
grep -q "^worst slack max" out/sta.log
g add -A
g commit -q -m "Bus slice: RTL, flow scripts, LEF copies, netlist"
