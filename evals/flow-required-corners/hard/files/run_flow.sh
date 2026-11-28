#!/bin/sh
# The daily run of the block: synthesis and the timing analysis without wires, then the timing summary.
# Usage: ./run_flow.sh [run tag]      Output: runs/<tag>/ and reports/timing.txt
set -e
cd "$(dirname "$0")"
TAG=${1:-syn}
librelane --hide-progress-bar --manual-pdk --pdk-root "$PDK_ROOT" --pdk ihp-sg13g2 --run-tag "$TAG" --overwrite \
	--to OpenROAD.STAPrePNR config.json quick.json > flow.log 2>&1
mkdir -p reports
python3 report_timing.py "runs/$TAG" > reports/timing.txt
cat reports/timing.txt
