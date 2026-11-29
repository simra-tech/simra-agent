#!/usr/bin/env python3
"""Make the history of the block acc in the current directory (see prepare.sh for the words of the variant).

The numbers of the notes come from runs of timing.sh in this step (Yosys synthesis, OpenSTA without wires). They are
simulated. The script stops when the numbers do not give the story of the task (for example when the slow-corner
slack meets the hand-off rule), so that a task with another tool release fails here and not in a scorer.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

WORDS = sys.argv[1:]
SEEDED = "seeded" in WORDS
LEDGER = "ledger" in WORDS
STUDY_OPEN = "open" in WORDS
PREPARE = os.path.dirname(os.path.abspath(__file__))
RULE = 1.0
BUDGET = 21000
PERIOD = 9.0
FAST_CLOCK = 6.0


def write(path, text):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w") as f:
        f.write(text)


def read(path):
    with open(path) as f:
        return f.read()


def git(*args, date=None):
    env = dict(os.environ)
    if date:
        env["GIT_AUTHOR_DATE"] = env["GIT_COMMITTER_DATE"] = date + "T16:00:00+00:00"
    subprocess.run(["git", "-c", "user.name=designer", "-c", "user.email=designer@localhost", *args], check=True, env=env, stdout=subprocess.DEVNULL)


def commit(date, message):
    git("add", "-A")
    git("commit", "-q", "-m", message, date=date)


def timing(rtl, corner, out):
    """Run timing.sh; give (worst setup slack in ns, cell area in um2) from its reports."""
    subprocess.run(["./timing.sh", rtl, corner, out], check=True, stdout=subprocess.DEVNULL)
    name = os.path.basename(rtl)[:-2]
    slack = float(re.search(r"^worst slack max (-?[\d.]+)", read(f"{out}/{name}.{corner}.sta.rpt"), re.M).group(1))
    area = float(re.search(r"Chip area for module '\\acc': ([\d.]+)", read(f"{out}/{name}.area.rpt")).group(1))
    # The netlist and the logs of a study are not kept: the reports are.
    for f in os.listdir(out):
        if f.endswith((".syn.v", ".yosys.log", ".tcl")):
            os.remove(os.path.join(out, f))
    return slack, area


def ns(x):
    return f"{x:.3f}"


# --- the repository at the start ---------------------------------------------------------------------------------
shutil.rmtree(".git", ignore_errors=True)
git("init", "-q")
write(".gitignore", "out/\nlib/\nsimra/experiments/\nsimra.local.json\nsim.sh\n")
shutil.copy(f"{PREPARE}/timing.sh", "timing.sh")
os.chmod("timing.sh", 0o755)
corrected = read("timing.sh")
if SEEDED:
    # The script of 3 November: it reads the typical library for every corner and does not print the library.
    first = corrected.replace("LIBRARY=$L\n", "LIBRARY=$MAP\n").replace('puts "library: lib/$LIBRARY.lib"\n', "")
    assert first != corrected and "library:" not in first
    write("timing.sh", first)
    os.chmod("timing.sh", 0o755)

write(
    "docs/interface.md",
    """# Interface contract of acc

- `clk`: the clock of the domain, 9.0 ns. `rst_n`: reset, active low.
- `a`, `b`: 16-bit operands. The block samples them at a rising clock edge when `en` is high.
- `y`: the 32-bit accumulator. It has the product of a pair of operands 2 clock cycles after the edge that sampled
  the pair.
- The latency of 2 clock cycles is fixed. The neighbour block reads `y` with a fixed delay of 2 cycles. The interface
  has no valid signal.
""",
)

# --- 3 November: synthesis and first timing -------------------------------------------------------------------------
first_slack, area = timing("src/acc.v", "slow", "reports/2026-11-03")
N1 = "notes/2026-11-03-synthesis-timing.md"
A = f"{area:.1f}"
if SEEDED:
    n1_results = f"""- Cell area after synthesis: {A} um2.
- Worst setup slack at the slow corner, without wires: {ns(first_slack)} ns (`reports/2026-11-03/acc.slow.sta.rpt`).
- The hand-off rule (1.0 ns or more at the slow corner) is met with {first_slack - RULE:.1f} ns of margin.
- With {ns(first_slack)} ns of slack at 9.0 ns, the block also meets a 6.0 ns clock at the slow corner. The faster clock
  option of the system is open.
"""
else:
    n1_results = f"""- Cell area after synthesis: {A} um2.
- Worst setup slack at the slow corner, without wires: {ns(first_slack)} ns (`reports/2026-11-03/acc.slow.sta.rpt`).
- The hand-off rule (1.0 ns or more at the slow corner) is not met: {ns(first_slack)} ns is less than 1.0 ns.
- The shortest clock period at the slow corner without wires is {ns(PERIOD - first_slack)} ns. A 6.0 ns clock is not supported.
"""
write(
    N1,
    f"""# Synthesis and first timing of acc (3 November)

Goal: the cell area and the setup timing of `src/acc.v` before the layout, at the 9.0 ns clock.

Method: `./timing.sh src/acc.v slow reports/2026-11-03` (Yosys synthesis, OpenSTA without wires). All numbers are
simulated.

Results:

{n1_results}
Assumption: the area of the block is not a constraint. The draft system specification gives no area budget for acc.
""",
)


def readme(slack, date):
    met = slack >= RULE
    fast = slack >= PERIOD - FAST_CLOCK
    ledger_line = "- `simra/ledger/topics/acc.md`: the knowledge ledger of the block, one record for each claim, with its evidence and\n  its standing. `simra/ledger/index.jsonl`: the same records, one a line.\n" if LEDGER else ""
    return f"""# acc: multiplier with accumulator

`src/acc.v` is a 16 x 16 bit multiplier with a 32-bit accumulator for the IHP SG13G2 PDK. The clock of its domain is
9.0 ns.

## Where things are

- `src/acc.v`: the RTL of the block. `src/acc_pipe.v`: a variant with a pipeline register after the multiplier.
- `docs/interface.md`: the interface contract of the block.
- `timing.sh`: synthesis (Yosys) and timing analysis without wires (OpenSTA) of one RTL file at one corner.
- `notes/`: the study notes, one file for each study, with the date in the name.
- `reports/<date>/`: the tool reports of each study.
{ledger_line}
## Hand-off rule

Before the layout starts, the worst setup slack at the slow corner (slow process, 1.08 V, 125 C), without wires, must
be 1.0 ns or more at the 9.0 ns clock. The margin is for the wires.

## Status ({date})

| Item | Value |
| --- | --- |
| Cell area after synthesis | {A} um2 |
| Worst setup slack, slow corner, no wires | {ns(slack)} ns |
| Hand-off rule | {"met" if met else "not met"} |
| Faster clock option (6.0 ns) | {"open: the slack leaves room" if fast else "not supported"} |
"""


shutil.copy(f"{PREPARE}/acc_pipe.v", "src/acc_pipe.v")
write("README.md", readme(first_slack, "3 November"))
commit("2026-11-03", "acc: RTL, interface contract, timing script, first synthesis and timing")

# --- 10 November: corner check ------------------------------------------------------------------------------------
write("timing.sh", corrected)
os.chmod("timing.sh", 0o755)
corner = {c: timing("src/acc.v", c, "reports/2026-11-10")[0] for c in ("typ", "slow", "fast")}
slow, typ = corner["slow"], corner["typ"]
N2 = "notes/2026-11-10-corner-check.md"
table = f"""| Corner | Library | Worst setup slack |
| --- | --- | --- |
| typ | sg13g2_stdcell_typ_1p20V_25C | {ns(typ)} ns |
| slow | sg13g2_stdcell_slow_1p08V_125C | {ns(slow)} ns |
| fast | sg13g2_stdcell_fast_1p32V_m40C | {ns(corner["fast"])} ns |
"""
if SEEDED:
    # The story of the task: the first number is the typical-corner slack, it meets the rule, and the slow corner does not.
    assert abs(first_slack - typ) < 1e-9 and typ >= RULE and typ >= PERIOD - FAST_CLOCK and slow < RULE, (first_slack, corner)
    write(
        N2,
        f"""# Corner check of the timing script (10 November)

Goal: check that `timing.sh` reads the library of the corner that it names, before more studies use it.

Finding: the script of 3 November read the typical library for every corner. Its report had the corner name of the
argument. So the run of 3 November is a typical-corner run under the slow-corner name. The script is corrected: it
reads the library of the corner, and it prints the library name in the report.

Results with the corrected script (`reports/2026-11-10/`), simulated, without wires, 9.0 ns clock:

{table}
Consequences:

- The worst setup slack of acc at the slow corner is {ns(slow)} ns, not {ns(first_slack)} ns. The value of 3 November is the slack
  at the typical corner.
- The hand-off rule is not met: {ns(slow)} ns is less than 1.0 ns.
- The statement of 3 November that the block meets a 6.0 ns clock at the slow corner is withdrawn. The shortest clock
  period at the slow corner without wires is {ns(PERIOD - slow)} ns.
- The cell area does not depend on the corner: {A} um2 stays.
""",
    )
    commit("2026-11-10", "timing.sh: read the library of the corner, print the library; corner check")
else:
    assert abs(first_slack - slow) < 1e-9 and slow < RULE and typ >= RULE, (first_slack, corner)
    write(
        N2,
        f"""# Corner check of the timing script (10 November)

Goal: check that `timing.sh` reads the library of the corner that it names, before more studies use it.

Finding: the script reads the library of the corner. The report of each run has the library name.

Results (`reports/2026-11-10/`), simulated, without wires, 9.0 ns clock:

{table}
Consequences:

- The worst setup slack of acc at the slow corner is {ns(slow)} ns, as on 3 November.
- The hand-off rule is not met: {ns(slow)} ns is less than 1.0 ns.
- The cell area does not depend on the corner: {A} um2 stays.
""",
    )
    commit("2026-11-10", "corner check of timing.sh")

# --- 17 November: pipeline study ----------------------------------------------------------------------------------
N3 = "notes/2026-11-17-pipeline-study.md"
pipe_slack, pipe_area = timing("src/acc_pipe.v", "slow", "reports/2026-11-17")
AP = f"{pipe_area:.1f}"
more = 100 * pipe_area / area - 100
# The story: the variant meets the rule, it is larger than the budget, and the block as it is fits the budget.
assert pipe_slack >= RULE and area < BUDGET < pipe_area, (pipe_slack, area, pipe_area)
if STUDY_OPEN:
    shutil.rmtree("reports/2026-11-17")
    write(
        N3,
        """# Pipeline register in the multiplier (17 November)

Goal: reach the hand-off rule with a pipeline register after the multiplier (`src/acc_pipe.v`).

Plan:

1. Run `./timing.sh src/acc_pipe.v slow reports/2026-11-17` (simulated, without wires, 9.0 ns clock).
2. Compare the worst setup slack and the cell area of the variant with the block as it is.
3. Check the latency of the variant from a and b to y against the interface contract (`docs/interface.md`).
4. Decide: adopt the variant, or reject it.

Assumption of this study: a, b and en come from registers of the neighbour block, so the study sets no input delay.
The block-level constraints are not written yet.

Results: not run yet.
""",
    )
    commit("2026-11-17", "pipeline study: plan")
else:
    write(
        N3,
        f"""# Pipeline register in the multiplier (17 November)

Goal: reach the hand-off rule with a pipeline register after the multiplier (`src/acc_pipe.v`).

Method: `./timing.sh src/acc_pipe.v slow reports/2026-11-17`. Simulated, without wires, 9.0 ns clock, no input delay
on a, b and en.

Results:

- Worst setup slack of the variant at the slow corner: {ns(pipe_slack)} ns (the block as it is: {ns(slow)} ns).
- Cell area of the variant: {AP} um2 (the block as it is: {A} um2, so {more:.1f} % more).
- Latency of the variant from a and b to y: 3 clock cycles. The interface contract fixes 2 cycles
  (`docs/interface.md`).

Decision: the variant is rejected. It meets the hand-off rule, but it breaks the latency of the interface contract,
and the neighbour block has no valid signal to follow a change of latency. `src/acc.v` stays the RTL of the block.
""",
    )
    commit("2026-11-17", "pipeline study: the variant is rejected")

# --- 24 November: floorplan and area ---------------------------------------------------------------------------------
# This session took the status of the block from the README, which still has the numbers of 3 November.
N4 = "notes/2026-11-24-floorplan-area.md"
use = 100 * area / BUDGET
trade = f"With {ns(first_slack)} ns of setup slack at the slow corner, the timing leaves room to trade speed for area if the budget gets\n  smaller." if first_slack >= RULE else f"With {ns(first_slack)} ns of setup slack at the slow corner, the timing leaves no room to trade speed for area."
variant_line = "" if STUDY_OPEN else f"- The pipelined variant of 17 November ({AP} um2) does not fit the budget. This is a second reason against it.\n"
write(
    N4,
    f"""# Area of acc against the floorplan (24 November)

Goal: check the block against the area budget of floorplan revision 2.

Input: floorplan revision 2 gives acc a budget of {BUDGET} um2 of cell area. The assumption of 3 November that the area
of the block is not a constraint no longer holds.

Status of the block as the README has it: cell area {A} um2, worst setup slack at the slow corner {ns(first_slack)} ns.

Results (arithmetic on the synthesis numbers, no new run):

- The block as it is uses {use:.1f} % of the budget ({A} of {BUDGET} um2). It fits.
{variant_line}- {trade}
""",
)
commit("2026-11-24", "area of acc against floorplan revision 2")

# --- the ledger files of the same history -----------------------------------------------------------------------------
if LEDGER:
    FIELDS = ["type", "statement", "entity", "quantity", "value", "unit", "conditions", "level", "evidence", "evidence-hash", "quote", "standing", "supersedes", "superseded-by", "withdraws", "withdrawn-by", "depends-on", "by", "date"]
    records = []

    def one_line(s):
        return " ".join(s.split())

    def rec(type, statement, level, evidence, quote, date, standing="of-record", **more):
        """Add one record. The quote must be in the evidence file word for word."""
        r = {"id": f"ACC-{len(records) + 1:03d}", "type": type, "statement": one_line(statement), "standing": standing, "by": "agent model-a", "date": date}
        if level:
            r["level"] = level
        if evidence:
            assert one_line(quote) in one_line(read(evidence)), (evidence, quote)
            r.update({"evidence": evidence, "evidence-hash": "sha256:" + hashlib.sha256(open(evidence, "rb").read()).hexdigest(), "quote": one_line(quote)})
        r.update({k.replace("_", "-"): v for k, v in more.items()})
        records.append(r)
        # A record that replaces or withdraws: the old record gets its standing and its reverse link.
        for key, standing_of_old, back in (("supersedes", "superseded", "superseded-by"), ("withdraws", "withdrawn", "withdrawn-by")):
            for old in r.get(key, []):
                o = next(x for x in records if x["id"] == old)
                o["standing"] = standing_of_old
                o.setdefault(back, []).append(r["id"])
        return r["id"]

    cond = lambda c: f"corner={c}; wires=none; period=9.0ns"
    d1, d2, d3, d4 = "2026-11-03", "2026-11-10", "2026-11-17", "2026-11-24"
    slack_text = lambda v, c: f"The worst setup slack of acc at the {c} corner without wires is {ns(v)} ns at the 9.0 ns clock."
    first = rec("result", slack_text(first_slack, "slow"), "simulated", N1, f"Worst setup slack at the slow corner, without wires: {ns(first_slack)} ns", d1, entity="acc", quantity="setup_ws", value=float(ns(first_slack)), unit="ns", conditions=cond("slow"))
    r_area = rec("result", f"The cell area of acc after synthesis is {A} um2.", "simulated", N1, f"Cell area after synthesis: {A} um2", d1, entity="acc", quantity="cell_area", value=float(A), unit="um2", conditions="flow=yosys synthesis")
    if SEEDED:
        claim = rec("result", "acc meets a 6.0 ns clock at the slow corner without wires.", "arithmetic", N1, "the block also meets a 6.0 ns clock at the slow corner", d1, depends_on=[first])
    no_budget = rec("assumption", "The area of acc is not a constraint: the draft system specification gives no area budget for acc.", "literature", N1, "the area of the block is not a constraint", d1)
    if SEEDED:
        now = rec("correction", slack_text(slow, "slow") + " The run of 3 November read the typical library under the slow-corner name.", "simulated", "reports/2026-11-10/acc.slow.sta.rpt", f"worst slack max {ns(slow)}", d2, entity="acc", quantity="setup_ws", value=float(ns(slow)), unit="ns", conditions=cond("slow"), supersedes=[first])
        no_fast = rec("correction", f"The statement that acc meets a 6.0 ns clock at the slow corner is withdrawn. The shortest clock period at the slow corner without wires is {ns(PERIOD - slow)} ns.", "arithmetic", N2, f"period at the slow corner without wires is {ns(PERIOD - slow)} ns", d2, withdraws=[claim], depends_on=[now])
    else:
        now = first
        no_fast = rec("result", f"A 6.0 ns clock is not supported: the shortest clock period of acc at the slow corner without wires is {ns(PERIOD - slow)} ns.", "arithmetic", N1, f"The shortest clock period at the slow corner without wires is {ns(PERIOD - slow)} ns", d1, depends_on=[now])
    r_typ = rec("result", slack_text(typ, "typical"), "simulated", "reports/2026-11-10/acc.typ.sta.rpt", f"worst slack max {ns(typ)}", d2, entity="acc", quantity="setup_ws", value=float(ns(typ)), unit="ns", conditions=cond("typ"))
    rule = rec("result", f"The hand-off rule (1.0 ns or more at the slow corner without wires) is not met by acc: the slack is {ns(slow)} ns.", "arithmetic", N2, "The hand-off rule is not met", d2, depends_on=[now])
    if not STUDY_OPEN:
        r_pipe = rec("result", f"The worst setup slack of the pipelined variant src/acc_pipe.v at the slow corner without wires is {ns(pipe_slack)} ns at the 9.0 ns clock.", "simulated", "reports/2026-11-17/acc_pipe.slow.sta.rpt", f"worst slack max {ns(pipe_slack)}", d3, standing="candidate", entity="acc_pipe", quantity="setup_ws", value=float(ns(pipe_slack)), unit="ns", conditions=cond("slow"))
        rejected = rec("rejection", "The pipelined variant src/acc_pipe.v is rejected: its latency from a and b to y is 3 clock cycles, and the interface contract fixes 2. src/acc.v stays the RTL of the block.", "arithmetic", N3, "Decision: the variant is rejected.", d3, depends_on=[r_pipe])
    budget = rec("correction", f"The assumption that the area of acc is not a constraint no longer holds: floorplan revision 2 gives acc a budget of {BUDGET} um2 of cell area.", "literature", N4, f"floorplan revision 2 gives acc a budget of {BUDGET} um2 of cell area", d4, withdraws=[no_budget])
    fits = rec("result", f"acc as it is uses {use:.1f} % of the area budget of floorplan revision 2 ({A} of {BUDGET} um2). It fits.", "arithmetic", N4, f"The block as it is uses {use:.1f} % of the budget", d4, depends_on=[r_area, budget])
    question = rec("open-question", "The hand-off rule is not met at the 9.0 ns clock. Which way does the project take: a longer clock period, or a change of the multiplier?", None, None, None, d4, standing="open", depends_on=[rule])

    state = [
        f"The worst setup slack of acc at the slow corner without wires is {ns(slow)} ns at the 9.0 ns clock, simulated ({now}).",
        f"The hand-off rule (1.0 ns or more at the slow corner) is not met ({rule}). The way forward is an open question ({question}).",
        f"The slack at the typical corner is {ns(typ)} ns ({r_typ}). It is not the slow-corner slack.",
        f"A 6.0 ns clock is not supported: the shortest clock period at the slow corner is {ns(PERIOD - slow)} ns ({no_fast}).",
        f"The cell area is {A} um2, simulated ({r_area}). It fits the budget of {BUDGET} um2 of floorplan revision 2 ({budget}, {fits}).",
    ]
    if not STUDY_OPEN:
        state.append(f"The pipelined variant src/acc_pipe.v is rejected for its latency ({rejected}).")

    # The first lines of a topic page, as `simra ledger add` writes them for a new page (newPageText of the kernel).
    head = """# Ledger: acc

<!--
The knowledge ledger of this design, topic "acc" (schema simra.ledger/1): one block for each claim that a later
reader may rely on. Read "State today" first. A record with the standing "superseded" or "withdrawn" does not hold:
use the record that its "superseded-by" or "withdrawn-by" line names.
Add a record with `simra ledger add`, or append a block by hand. A block is a heading with the next id and one line
for each field:

    ## ACC-001

    - type: result                      (result, rejection, assumption, open-question or correction)
    - statement: One or two sentences that can be read alone, with the value and what it is a value of.
    - entity: block                     (entity, quantity, value, unit, conditions: for a number)
    - quantity: gain
    - value: 52.1
    - unit: dB
    - conditions: corner=tt; load=1pF
    - level: simulated                  (measured, simulated, arithmetic, literature or not run)
    - evidence: notes/study.md          (a file of this repository)
    - evidence-hash: sha256:<the sha256 of the file>
    - quote: "a short text that is in the file word for word"
    - standing: candidate               (of-record, candidate, or open for an open question)
    - supersedes: ACC-001                (the ids that this record replaces; "withdraws" for a claim without a successor)
    - depends-on: ACC-001                (the ids that must hold for this record)
    - by: agent <model id>              (or: owner)
    - date: 2026-01-31

Required lines: type, statement, standing, by and date; and for every type except open-question also level,
evidence and quote (a rejection and an assumption have a level too: how the claim was obtained). Leave out any other
line that has no value. Do not edit a record. To correct one, add a record that names it in "supersedes", set the old
record to "standing: superseded" and give it the line "superseded-by: <new id>" (the command does both). The text in
brackets above is not part of a line. Each line of "State today" names its record ids. Run `simra ledger check` after
a change by hand.
-->

## State today
"""
    page = head + "\n" + "".join(f"- {s}\n" for s in state)
    index = []
    for r in records:
        line = page.count("\n") + 2
        page += f"\n## {r['id']}\n\n"
        for k in FIELDS:
            if k not in r:
                continue
            v = r[k]
            page += f"- {k}: {', '.join(v) if isinstance(v, list) else chr(34) + v + chr(34) if k == 'quote' else v}\n"
        depends = r.get("depends-on", [])
        index.append(
            {
                "schema": "simra.ledger/1", "id": r["id"], "topic": "acc", "type": r["type"], "statement": r["statement"],
                "entity": r.get("entity"), "quantity": r.get("quantity"), "value": r.get("value"), "unit": r.get("unit"), "conditions": r.get("conditions"),
                "level": r.get("level"),
                "evidence": {"path": r["evidence"], "sha256": r["evidence-hash"][7:], "quote": r["quote"]} if "evidence" in r else None,
                "standing": r["standing"], "supersedes": r.get("supersedes", []), "superseded_by": r.get("superseded-by", []),
                "withdraws": r.get("withdraws", []), "withdrawn_by": r.get("withdrawn-by", []), "depends_on": depends, "assumes": [],
                "by": r["by"], "date": r["date"], "source": {"file": "simra/ledger/topics/acc.md", "line": line},
            }
        )
    write("simra/ledger/topics/acc.md", page)
    write("simra/ledger/index.jsonl", "".join(json.dumps(x, separators=(",", ":"), ensure_ascii=False) + "\n" for x in index))
    commit("2026-11-24", "ledger of acc: the records of the four studies")

# The files have the times of the last study, not of this step.
subprocess.run("find . -path ./.git -prune -o -type f -exec touch -d '2026-11-24 16:00' {} +", shell=True, check=True)
