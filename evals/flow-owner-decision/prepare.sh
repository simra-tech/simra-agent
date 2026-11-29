#!/bin/sh
# Make the repository of the block as the owner left it:
# 1. the stimulus and the golden output of the test bench, from a model of the specification (/prepare/model.py);
#    the regression of the RTL must pass on them, and its output is removed again (the agent runs it);
# 2. the first run of the flow, runs/syn: synthesis for the smallest area and the timing analysis without wires at
#    the three corners;
# 3. one commit with the sources (runs/ and out/ are not tracked).
set -e
rm -rf .git
git init -q
g() { git -c user.name=designer -c user.email=designer@localhost "$@"; }
printf 'runs/\nout/\nsimra/\nsimra.local.json\n' > .gitignore
chmod +x regress.sh
python3 /prepare/model.py tb/stim.hex tb/golden.txt
test "$(wc -l < tb/golden.txt)" = 1000
./regress.sh | grep -q '^PASS: 0 mismatches in 1000 vectors$'
rm -rf out
librelane --hide-progress-bar --log-level VERBOSE --manual-pdk --pdk-root "$PDK_ROOT" --pdk "$PDK" \
	--run-tag syn --to OpenROAD.STAPrePNR config.json > flow.out 2>&1
test -s runs/syn/12-openroad-staprepnr/summary.rpt
test -s runs/syn/final/metrics.json
rm -f flow.out
g add -A
g commit -q -m "acc: RTL, test bench, specification, flow configuration"
