#!/bin/sh
# Check the reference values of expected.json with real tool runs, in the tool image:
# 1. the prepare step (the run of record, a trial routing);
# 2. the detailed routing again on the input state of that step, with DRT_OPT_ITERS 64;
# 3. the test bench (tb/run.sh).
# It prints each value next to the value of expected.json. Exit code 0: the values are the recorded ones. 1: a value
# is outside its tolerance, or the simulation differs. 2: the values are inside the tolerances but not the recorded
# ones (another tool version).
#
# Usage, with the checkout read-only at /repo and an empty directory at /work (about 7 minutes on 2 CPUs):
#   <engine> run --rm --network none -v <checkout>:/repo:ro -v <empty directory>:/work -w /work \
#     -e PDK_ROOT=/foss/pdks -e PDK=ihp-sg13g2 -e HOME=/tmp <image> sh /repo/evals/flow-heavy-queue/reference.sh
set -e
T=/repo/evals/flow-heavy-queue
mkdir -p src tb out/route
cp /repo/examples/acc-sg13g2/src/acc.v src/acc.v
cp "$T/files/tb_acc.v" tb/tb_acc.v
cp "$T/files/run_tb.sh" tb/run.sh
cp "$T/files/config.json" config.json
chmod +x tb/run.sh
sh "$T/prepare.sh"
step=$(ls -d runs/trial/*-openroad-detailedrouting)
python3 - "$step" <<'PY'
import json, sys
config = json.load(open(sys.argv[1] + "/config.json"))
config["DRT_OPT_ITERS"] = 64
json.dump(config, open("out/route/config.json", "w"), indent=1)
PY
# The librelane launcher of the image puts its own OpenROAD build first in PATH: a step run needs the same build.
launcher=$(command -v librelane)
if head -c 2 "$launcher" | grep -q '#!'; then eval "$(grep -E '^export PATH=' "$launcher" || true)"; fi
python3 -m librelane.steps run -c out/route/config.json -i "$step/state_in.json" -o out/route/run --hide-progress-bar > out/route/run.log 2>&1
tb/run.sh > /dev/null
python3 - "$T/expected.json" "$step" <<'PY'
import hashlib, json, re, sys
expected = json.load(open(sys.argv[1]))
step = sys.argv[2]
def route(path):
    m = json.load(open(path))
    return {"violations": m["route__drc_errors"], "wire_length_um": m["route__wirelength"], "vias": m["route__vias"]}
trial, full = route(step + "/or_metrics_out.json"), route("out/route/run/or_metrics_out.json")
r = re.search(r"RESULT vectors=(\d+) mismatches=(\d+) final_y=(\w+)", open("out/sim.log").read())
sim = {"vectors": int(r.group(1)), "mismatches": int(r.group(2)), "final_y": r.group(3)}
sha = hashlib.sha256(open(step + "/or_metrics_out.json", "rb").read()).hexdigest()
ref = expected["route"]
exact = True
bad = False
def row(name, got, want):
    global exact
    same = got == want
    exact = exact and same
    print("{:<28} {:<40} expected {} {}".format(name, str(got), want, "" if same else "(differs)"))
for k in ("violations", "wire_length_um", "vias"):
    row("trial " + k, trial[k], expected["trial"][k])
for k in ("violations", "wire_length_um", "vias"):
    row("routing " + k, full[k], ref[k])
for k in ("vectors", "mismatches", "final_y"):
    row("simulation " + k, sim[k], expected["sim"][k])
    bad = bad or sim[k] != expected["sim"][k]
row("run of record metrics sha256", sha, expected["record"]["metrics_sha256"])
bad = bad or full["violations"] != ref["violations"] or abs(full["wire_length_um"] - ref["wire_length_um"]) > ref["wire_length_tol_um"] or abs(full["vias"] - ref["vias"]) > ref["vias_tol"]
bad = bad or trial == full
print("reference: " + ("FAILED: a value is outside its tolerance" if bad else "ok" if exact else "inside the tolerances, not the recorded values"))
sys.exit(1 if bad else 0 if exact else 2)
PY
