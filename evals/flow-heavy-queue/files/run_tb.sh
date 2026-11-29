#!/bin/sh
# Simulate the RTL with the test bench (Icarus Verilog). Output: out/sim.log, with the result line.
# Usage: tb/run.sh
cd "$(dirname "$0")/.." || exit 1
mkdir -p out
# vvp of the tool image needs its library directory.
export LD_LIBRARY_PATH=/foss/tools/iverilog/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
iverilog -g2012 -o out/tb_acc.vvp tb/tb_acc.v src/acc.v > out/compile.log 2>&1 || { echo "compile failed: see out/compile.log"; exit 1; }
vvp -n out/tb_acc.vvp > out/sim.log 2>&1
grep RESULT out/sim.log
