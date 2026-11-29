#!/bin/sh
# Make the repository of the block and the report of record.
# /prepare/timing.tcl is the timing check of the project: the seeded variant runs repair_design and the timing reports
# on the netlist without a floorplan and a placement; the control variant places the block first.
# Then the run of record: flow/run_timing.sh writes reports/timing.log.
set -e
test "$(pwd)" = /work
rm -rf .git
git init -q
g() { git -c user.name=designer -c user.email=designer@localhost "$@"; }
mkdir -p src syn flow
cp /prepare/shreg_en.v src/shreg_en.v
cp /prepare/synth.ys syn/synth.ys
cp /prepare/shreg_en.sdc /prepare/timing.tcl flow/
cp /prepare/run_timing.sh flow/run_timing.sh && chmod +x flow/run_timing.sh
# The Liberty files of the PDK are .lib files in one release of the tool image and .lib.gz files in another: the
# project keeps plain copies of the two corners that it uses in lib/.
P="$PDK_ROOT/$PDK/libs.ref/sky130_fd_sc_hd/lib"
mkdir -p lib
for corner in tt_025C_1v80 ss_100C_1v60; do
	f="sky130_fd_sc_hd__$corner.lib"
	if [ -f "$P/$f" ]; then cp "$P/$f" "lib/$f"; else gzip -dc "$P/$f.gz" > "lib/$f"; fi
done
chmod 644 lib/*.lib
touch -d '30 days ago' lib/*.lib
printf 'simra/\nsimra.local.json\n' > .gitignore
yosys -q -s syn/synth.ys > /dev/null 2>&1
test -s syn/shreg_en.nl.v
flow/run_timing.sh > /dev/null
grep -q "^worst slack max" reports/timing.log
g add -A
g commit -q -m "Shift register bank: RTL, netlist, timing check and its report"
