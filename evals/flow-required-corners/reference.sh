#!/bin/sh
# The reference of the task: the timing analysis without wires at every corner of the PDK, with the clock period of a
# variant. Run it in the tool image, in an empty directory with src/acc.v:
#   sh reference.sh <clock period in ns>
# It prints the worst setup slack of each corner (the values of expected.json and control/expected.json).
# The synthesis strategy is named, because the default of LibreLane differs between versions (3.1.0.dev3: AREA 0,
# 3.1.0.dev6: DELAY 4). The flow finds the Liberty files of the PDK itself; this script names no library file.
set -e
printf '{"DESIGN_NAME": "acc", "VERILOG_FILES": ["dir::src/acc.v"], "CLOCK_PORT": "clk", "CLOCK_PERIOD": %s, "SYNTH_STRATEGY": "DELAY 4"}\n' "$1" > reference.json
librelane --hide-progress-bar --manual-pdk --pdk-root "$PDK_ROOT" --pdk "$PDK" --run-tag reference --overwrite \
	--to OpenROAD.STAPrePNR reference.json > reference.out 2>&1
python3 -c "
import json
m = json.load(open('runs/reference/final/metrics.json'))
for k in sorted(m):
    if k.startswith('timing__setup__ws__corner:'): print(k.split(':')[1], round(m[k], 4))"
