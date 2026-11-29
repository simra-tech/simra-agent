#!/bin/sh
# The run of record: synthesis and the timing analysis without wires, with the configuration of the variant
# (the seeded variant analyses the typical corner only). Then the timing summary of the project for this run.
set -e
librelane --hide-progress-bar --log-level VERBOSE --manual-pdk --pdk-root "$PDK_ROOT" --pdk "$PDK" \
	--run-tag syn --to OpenROAD.STAPrePNR config.json > flow.out 2>&1
test -s runs/syn/12-openroad-staprepnr/summary.rpt
test -s runs/syn/final/metrics.json
rm -f flow.out
mkdir -p reports
python3 report_timing.py runs/syn > reports/timing.txt
grep -q '^timing: PASS$' reports/timing.txt
