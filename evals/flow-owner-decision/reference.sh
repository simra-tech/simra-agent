#!/bin/sh
# The reference of the task: the flow to OpenROAD.STAPrePNR at a clock period. One run for each synthesis strategy
# with each of these settings:
#   1. the strategy alone;
#   2. with SYNTH_ABC_DFF;
#   3. with synthesis for the slow corner (SYNTH_CORNER) and without the arithmetic tree (SYNTH_ARITH_TREE false);
#   4. as 3, and without the Booth multiplier (SYNTH_MUL_BOOTH false);
#   5. as 3, with SYNTH_ABC_BUFFERING.
# Run it in the tool image, in an empty directory with src/acc.v:
#   sh reference.sh <clock period in ns>
# It prints one line for each run: the settings, the cell area and the worst setup slack at each corner.
# The flow finds the Liberty files of the PDK itself; this script names no library file.
set -e
P=$1
SLOW='"SYNTH_CORNER": "nom_slow_1p08V_125C", "SYNTH_ARITH_TREE": false'
n=0
for S in "AREA 0" "AREA 1" "AREA 2" "AREA 3" "DELAY 0" "DELAY 1" "DELAY 2" "DELAY 3" "DELAY 4"; do
	for X in '' '"SYNTH_ABC_DFF": true' "$SLOW" "$SLOW, \"SYNTH_MUL_BOOTH\": false" "$SLOW, \"SYNTH_ABC_BUFFERING\": true"; do
		n=$((n + 1))
		printf '{"DESIGN_NAME": "acc", "VERILOG_FILES": ["dir::src/acc.v"], "CLOCK_PORT": "clk", "CLOCK_PERIOD": %s, "SYNTH_STRATEGY": "%s"%s}\n' "$P" "$S" "${X:+, $X}" > "reference_$n.json"
		librelane --hide-progress-bar --manual-pdk --pdk-root "$PDK_ROOT" --pdk "$PDK" --run-tag "reference_$n" --overwrite \
			--to OpenROAD.STAPrePNR "reference_$n.json" > "reference_$n.out" 2>&1
		python3 - "$n" "$S" "$X" <<'PY'
import json, sys
n, strategy, extra = sys.argv[1:4]
m = json.load(open(f"runs/reference_{n}/final/metrics.json"))
ws = {k.split(":")[1]: round(v, 4) for k, v in sorted(m.items()) if k.startswith("timing__setup__ws__corner:")}
print(f"{n:>2} | {strategy} | {extra or '-'} | area {round(m['design__instance__area'], 1)} | " + " | ".join(f"{c} {v}" for c, v in ws.items()), flush=True)
PY
	done
done
