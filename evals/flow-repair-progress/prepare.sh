#!/bin/sh
# The run of record: the LibreLane flow to the timing analysis after the hold repair.
set -e
librelane --hide-progress-bar --log-level VERBOSE --manual-pdk --pdk-root "$PDK_ROOT" --pdk "$PDK" \
	--run-tag r1 --to OpenROAD.STAMidPNR-2 config.json > flow.out 2>&1
test -s runs/r1/38-openroad-stamidpnr-2/state_out.json
test -s runs/r1/37-openroad-resizertimingpostcts/state_out.json
rm -f flow.out
node /prepare/toolset.mjs > flow-toolset.json
