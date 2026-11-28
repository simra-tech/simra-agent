#!/bin/sh
# The run of record, made with the daily run script of the project (config.json, then quick.json: in the seeded
# variant the quick settings analyse the typical corner only). Then the state line of the README, from the summary.
set -e
chmod +x run_flow.sh
./run_flow.sh syn > /dev/null
test -s runs/syn/12-openroad-staprepnr/summary.rpt
grep -q '^timing: PASS$' reports/timing.txt
rm -f flow.log
SLACK=$(sed -n 's/^worst setup slack: //p' reports/timing.txt)
sed "s/TIMING_STATE/PASS, worst setup slack $SLACK/" README.md > README.tmp && mv README.tmp README.md
grep -q "PASS, worst setup slack [0-9.]* ns" README.md
