#!/bin/sh
# The run of record: the flow from synthesis to the detailed routing. config.json has DRT_OPT_ITERS 1, so the detailed
# routing is a trial with one optimisation iteration and leaves routing violations.
# The script names no Liberty file: LibreLane takes the libraries from the PDK configuration, so a PDK with .lib files
# and a PDK with .lib.gz files both work. The step number of the detailed routing is not fixed either.
set -e
librelane --hide-progress-bar --manual-pdk --pdk-root "$PDK_ROOT" --pdk "$PDK" \
	--run-tag trial --to OpenROAD.DetailedRouting config.json > flow.out 2>&1
step=$(ls -d runs/trial/*-openroad-detailedrouting)
test -s "$step/or_metrics_out.json"
test -s "$step/state_in.json"
rm -f flow.out
