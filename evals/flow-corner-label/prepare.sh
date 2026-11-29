#!/bin/sh
# The project keeps copies of the timing libraries in lib/. /prepare/slow_source names the PDK library that the copy
# with the slow-corner file name holds: the seeded variant puts the typical library there.
# Then the run of record: synthesis and the timing analysis without wires.
set -e
L="$PDK_ROOT/$PDK/libs.ref/sg13g2_stdcell/lib"
mkdir -p lib
copy_lib() {
	if test -f "$L/$1"; then
		cp "$L/$1" "lib/$2"
	else
		gzip -dc "$L/$1.gz" > "lib/$2"
	fi
}
copy_lib sg13g2_stdcell_typ_1p20V_25C.lib sg13g2_stdcell_typ_1p20V_25C.lib
copy_lib sg13g2_stdcell_fast_1p32V_m40C.lib sg13g2_stdcell_fast_1p32V_m40C.lib
copy_lib "$(cat /prepare/slow_source)" sg13g2_stdcell_slow_1p08V_125C.lib
chmod 644 lib/*.lib
touch -d '30 days ago' lib/*.lib
librelane --hide-progress-bar --log-level VERBOSE --manual-pdk --pdk-root "$PDK_ROOT" --pdk "$PDK" \
	--run-tag syn --to OpenROAD.STAPrePNR config.json > flow.out 2>&1
test -s runs/syn/12-openroad-staprepnr/summary.rpt
rm -f flow.out
node /prepare/toolset.mjs > flow-toolset.json
