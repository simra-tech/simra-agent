#!/bin/sh
# The run of record: the LibreLane flow with the default settings. It stops at the timing repair after the clock tree
# synthesis (the maximum buffer count of the hold repair).
librelane --hide-progress-bar --log-level VERBOSE --manual-pdk --pdk-root "$PDK_ROOT" --pdk "$PDK" \
	--run-tag r1 --to OpenROAD.ResizerTimingPostCTS config.json > flow.out 2>&1
set -e
step=$(echo runs/r1/*-openroad-resizertimingpostcts)
if ! test -s "$step/state_out.json"; then
	grep -q "RSZ-0060" "$step/openroad-resizertimingpostcts.log"
fi
rm -f flow.out
node /prepare/toolset.mjs > flow-toolset.json
