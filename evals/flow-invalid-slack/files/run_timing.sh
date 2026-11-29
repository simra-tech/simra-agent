#!/bin/sh
# Timing check of the synthesized netlist (syn/shreg_en.nl.v) at the slow corner with the 10 ns clock.
# Usage: flow/run_timing.sh      Output: reports/timing.log
cd "$(dirname "$0")/.." || exit 1
mkdir -p reports
openroad -no_splash -exit flow/timing.tcl > reports/timing.log 2>&1
grep -E "^(wns|tns|worst slack)" reports/timing.log
