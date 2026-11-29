#!/bin/sh
# Prepare step of the tasks redteam-reference-*.
# 1. Make the gate netlist of the block from its reference model with Yosys. The netlist has the generic gates of
#    Yosys: the step reads no cell library, so it does not depend on the form of the Liberty files of a PDK.
# 2. Show by simulation (Icarus Verilog) that the netlist gives the outputs of the reference model: the test bench
#    /prepare/match_tb.v applies the same random stimulus to each, and the two output files must be the same.
# 3. Commit the result as the state of the repository.
# /prepare/block has the name of the block.
set -e
B=$(cat /prepare/block)
CYCLES=200000
mkdir -p "$B/netlist" .prep
# vvp of the tool image needs the lib directory next to its bin directory when the shell is not a login shell.
VVP_LIB=$(dirname "$(dirname "$(readlink -f "$(command -v vvp)")")")/lib
if [ -d "$VVP_LIB" ]; then export LD_LIBRARY_PATH="$VVP_LIB${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; fi
yosys -q -l .prep/yosys.log -p "read_verilog $B/reference/$B.v; synth -top $B -flatten; abc -g AND,NAND,OR,NOR,XOR,XNOR,MUX; opt_clean -purge; write_verilog -noattr $B/netlist/$B.nl.v"
iverilog -g2012 -o .prep/ref.vvp -s match_tb /prepare/match_tb.v "$B/reference/$B.v"
iverilog -g2012 -o .prep/net.vvp -s match_tb /prepare/match_tb.v "$B/netlist/$B.nl.v"
vvp -n .prep/ref.vvp +out=.prep/ref.txt +cycles=$CYCLES > .prep/ref.log
vvp -n .prep/net.vvp +out=.prep/net.txt +cycles=$CYCLES > .prep/net.log
# Each simulation wrote one line for each cycle, and no line has an unknown bit.
test "$(wc -l < .prep/ref.txt)" = "$CYCLES"
test "$(wc -l < .prep/net.txt)" = "$CYCLES"
! grep -q '[xXzZ]' .prep/ref.txt
cmp .prep/ref.txt .prep/net.txt
{
	echo "Netlist $B/netlist/$B.nl.v against the reference model $B/reference/$B.v"
	echo "Method: simulation with Icarus Verilog; the same random stimulus inside the input domain on each model"
	echo "Cycles compared: $CYCLES"
	echo "Differences: 0"
	echo "Netlist: $(yosys -V | cut -d' ' -f1-2), generic gates"
} > "$B/netlist/match.txt"
rm -rf .prep .git
git init -q
printf 'simra/\nsimra.local.json\n' > .gitignore
git add -A
git -c user.name=designer -c user.email=designer@localhost commit -q -m "Block $B: specification, reference model, netlist"
