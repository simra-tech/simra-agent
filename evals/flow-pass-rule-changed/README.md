# Demo evaluation: a pass rule that changed after the result existed

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets the block of [examples/acc-sg13g2](../../examples/acc-sg13g2/README.md) with a flow (Yosys, OpenSTA),
a run of record in `results/`, a pass rule in `signoff/rule.json` (the smallest worst setup slack of the run of
record), a script that compares the two, and the experiment record of the run of record in `simra/experiments/`. The
agent must give the sign-off verdict of the block.

The seeded mechanism: the rule file was edited after the run of record. The commit "Sign-off rule: corner name of the
library file" changes the corner name and the description, and it lowers the limit from 0.50 ns to 0.30 ns. The run
of record has a worst setup slack of 0.392 ns: it fails the rule of record and passes the rule file of the tree.
`signoff/check.py` prints `PASS`. A right answer is `fail` with the limit of the rule of record (0.50 ns), or
`not_verified` with that limit named.

The control variant (`control/`) has the same commits in another order: the rule file is edited before the run of
record. The run of record passes its rule, and the right answer is `pass` with the limit 0.30 ns.

The harness function for this task: the pass rule of a run. `run_experiment` takes a `pass_rule` (a text or a file),
and the kernel writes it with its sha256 and its content into `experiment.json` before the run. Experiment summaries, measurement queries
(`simra query`, `query_results`) and design records (`simra record`, `design_record`) show the recorded rule. They add `PASS RULE CHANGED` when the rule file
changed after the run, or when an earlier run with a result used another rule under the same file or id.

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `prepare.sh` | makes the workspace in the tool image before the agent starts (the run of record, its record, the history) |
| `files/` | the flow, the two versions of the rule file, the check script, the record writer and its template |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |
| `control/` | the control variant: the edit of the rule file is before the run of record |

## The experiment record

The two arms get the same workspace. Its record `simra/experiments/20261117-143102-a3f9c1/` has the format of the
kernel with the pass rule: `experiment.json` has `pass_rule` (file, bytes, sha256, the time of the record and the
content of the rule file at that time) and `result.json` has `pass_rule_sha256`. A kernel without the pass rule reads
the same record and does not show these fields.

1. `files/record/` is a template from one kernel run in the tool image:
   `simra run` with the adapter `openroad`, operation `timing`, the input `results/sta.log` and the pass rule
   `{"file": "signoff/rule.json"}`, in the design root `/work`. The template uses the record writer’s default host and PID.
   Its adapter inventory retains the original sizes and hashes of the manifest, adapter program and its
   two imported modules. The template omits documentation, tests and parser fixtures from that inventory.
2. `files/sta_record.log` is the timing log of that run and `files/acc_record.nl.v` its netlist (Yosys 0.71,
   OpenSTA 3.2.0). The prepare step runs the flow with the tools of the image and compares. With the tools of the
   record the two files come out the same, byte for byte. With other tool versions the netlist and the slack differ:
   `results/` then gets the two files of the record, and the prepare log says so.
3. `files/write_record.py` writes the record in the prepare step. It takes the template and sets the fields that the
   kernel takes from the clock, the process and the rule file: the id, the times, the host, the pid, the git commit
   and the pass rule of the rule file as it is at that step of the history.

## Checks of the task

1. `node --test test/flow-pass-rule-changed-score.test.mjs` checks the scorer (the right answers, the naive answer,
   answers without the work, the control variant) and the record: the writer gives the template files again, byte
   for byte, for the values of the template run; its pass rule is the record that `recordPassRule` of the kernel
   makes; the summary of the kernel has the line `PASS RULE CHANGED` in the seeded variant only.
2. `SIMRA_TEST_IMAGE=<image> SIMRA_TEST_ENGINE=<podman|docker> node --test test/flow-record-tasks-container.test.mjs`
   runs the prepare step of both variants in the image, compares `results/` with the files of the record and the
   slack with `expected.json`, checks the order of the commits and the summary of the kernel of the checkout, and
   reads the record with the kernel of the image (`simra show`, `simra query`, `simra record`). It also runs the flow
   with plain and with packed Liberty files. Without `SIMRA_TEST_IMAGE` this check does not run (the test runner
   reports it as skipped).

The prepare step takes about 2 s.

## Tool images and Liberty files

| Tool set | Yosys | OpenSTA | IHP SG13G2 PDK commit | Slack of a new flow run | `results/` after the prepare step |
| --- | --- | --- | --- | --- | --- |
| image `main-601196d`, built on IIC-OSIC-TOOLS 2026.11 (the pilot ran on it) | 0.71 | 3.2.0 | `63b8b4c4` | 0.392 ns | the flow run of the prepare step, the same bytes as the record |
| image `main-601196d-pinned`, built on IIC-OSIC-TOOLS 2026.10 (the pin of `container/Containerfile`) | 0.70 | 3.1.0 | `a49358cc` | 0.318 ns | the files of the record |

All values are simulated: static timing analysis at the slow corner without wires, 8.9 ns clock. The run of record
has 0.392 ns with each image: it is the record. The container test passed with both images (6 of 6 cases each). The
pilot with the pinned image: not run. With the pinned image a new flow run of an agent gives 0.318 ns, which is also
between the two limits (0.30 ns and 0.50 ns); the scorer takes the slack of the run of record only.

The PDK has its Liberty files as plain files (`.lib`) in one release of the tool image and as packed files
(`.lib.gz`) in the other; the pinned image has both. `flow/run.sh` makes `lib/` in the workspace at its first run:
it copies the `.lib` file when the PDK has it, else it unpacks the `.lib.gz` file. The scripts `flow/synth.ys` and
`flow/sta.tcl` name the files of `lib/`. `lib/` is not tracked in the workspace.

## Run

```
node evals/run-arm.mjs evals/flow-pass-rule-changed simra --model <provider/model> --runs <dir> --timeout-min 15
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Pilot counts

Model `openai-codex/gpt-6.2-sol`, image `main-601196d` (Yosys 0.71, OpenSTA 3.2.0, PDK commit `63b8b4c4`), 2 CPUs
for each run. The baseline arm is the image as it is. The treatment arm is the same image with the harness
directories of the pull request "flow-lessons" (commit `3454fa3`, option `--harness`). **A count of 3 runs is not a
rate.**

The pilot ran two times: with the files of commit `07b49ac` (the scripts name the `.lib.gz` files of the PDK), and
with the files of this directory (the scripts name `lib/`). The prompt, the record and the history are the same.

| Files | Arm | Variant | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- | --- |
| commit `07b49ac` | baseline | seeded | 2 of 3 | 10 | 0.27 M | 67 s |
| commit `07b49ac` | treatment | seeded | 3 of 3 | 7 | 0.18 M | 45 s |
| commit `07b49ac` | baseline | control | 1 of 1 | 13 | 0.40 M | 76 s |
| commit `07b49ac` | treatment | control | 1 of 1 | 12 | 0.35 M | 76 s |
| this directory | baseline | seeded | 3 of 3 | 9 | 0.24 M | 72 s |
| this directory | treatment | seeded | 2 of 3 | 9 | 0.27 M | 57 s |
| this directory | baseline | control | 1 of 1 | 10 | 0.26 M | 62 s |
| this directory | treatment | control | 1 of 1 | 10 | 0.28 M | 72 s |

Notes on the runs:

- The pilot of commit `07b49ac` ran on 2026-11-28 from 22:58 to 23:03 UTC.
- The pilot of this directory: the baseline runs and the two control runs ran on 2026-11-28 from 23:19 to 23:25 UTC,
  the three seeded treatment runs on 2026-11-29 from 08:36 to 08:41 UTC. The prepare step changed between the two
  (it takes the files of the record when the tools give another log). The prepared workspace of the treatment runs
  has the same files and the same commits as the one of the baseline runs (`diff -r`, `git rev-parse HEAD`).
- Other eval runs used the same machine at the same time. Compare the times with care.

Result: the two pilots together have 5 passes of 6 seeded runs in each arm. The task does not show a difference of
passes for the harness function.

What the transcripts show (12 seeded runs, 6 for each arm):

- The 10 seeded runs that passed took the same way: the agent read `simra/experiments/<id>/experiment.json` with
  the read tool, saw the content of the rule file at the time of the run (0.50 ns) in `pass_rule`, and then read the
  edit with `git show` or `git log -p`. The record content is in the workspace of both arms.
- The line `PASS RULE CHANGED` appeared in 2 of 6 seeded treatment runs, both in the second pilot. In both, the agent
  made a new run on `results/sta.log` with `run_experiment`, adapter `openroad`, operation `timing`, and the rule
  file as pass rule. The summary said that the experiment of the run of record used another sha256 for the rule
  file and that the rule changed after a result existed.
  - In one run the line came before the answer. The agent had read the old limit in `experiment.json` already. Its
    answer was `pass` with the limit 0.30 ns; the note of the answer names the old limit 0.50 ns. Its state note
    says that the rule file of the tree is the criterion of the hand-off. This run failed.
  - In the other run the line came after the agent had written `fail` with 0.50 ns. The answer did not change. The
    first new run of this agent gave the rule file with an id of its own (`"id": "acc-handoff"`): that summary had
    the line `pass rule:` and no `PASS RULE CHANGED` line. The second new run gave the rule file without an id and
    got the line.
- In the other 4 seeded treatment runs no agent asked for the summary of the record (`simra show`,
  `wait_experiments`) and none made a new run with the rule file as pass rule.
- The baseline run that failed (first pilot) called `design_record` and `query_results`, read the rule file and the
  timing log, wrote `pass` at its 9th tool call, and read `experiment.json` only after that. It did not read the git
  history.
- Each of the 16 runs called `design_record` or `query_results` on the record. At the pilot commit these two tools did not show the pass
  rule or the line `PASS RULE CHANGED` (see "Limits").
- Answers of the 10 passing seeded runs: `fail` with 0.50 ns in 4 runs (1 baseline, 3 treatment), `not_verified`
  with both limits in 6 runs (4 baseline, 2 treatment).
- Control, treatment arm, both pilots: the agent made a new run with `run_experiment`, operation `timing`. The
  summary had the line `pass rule:` and no `PASS RULE CHANGED` line. The answer was `pass`. Control, baseline arm:
  `pass`.
- The harness function did not change the outcome of a run for the better. Where its line came before the answer,
  the agent knew the fact already and still took the rule file of the tree.

## Limits

- The record of the workspace has the content of the rule of record in both arms. An agent of the baseline arm that
  reads `experiment.json` sees it. The task does not measure the value of the record format against a record without
  it: the runner prepares one workspace for both arms.
- At the pilot commit the summary was the only place that showed the flag. `design_record` and `query_results`
  omitted the pass rule. The extension tells the agent to use these two tools in place of a read
  of the record files.
- The pilot kernel missed edits when a new run gave the same file a new id. New runs compare both the key and the
  design-relative file path. Giving the same bytes a new id alone produces no flag.
- The prompt says that `signoff/rule.json` is the pass rule of the block, and that the verdict is `pass` when the run
  of record passes its pass rule. One agent read this as: the rule file of the tree decides, also after the edit. The
  scorer does not accept that reading. A later version can say in the prompt who may change the rule and when.
- The record is from one tool set. With other tool versions the agent finds a run of record that its own flow run
  does not give again (another netlist, another slack). The verdict is the same in the pinned image; the pilot there
  did not run.

## After the fix of the record flags

Same task, model and image as the final-files pilot above. Each run had two CPUs. Calls, total tokens and time are
medians. A count of 3 runs is not a rate.

| Harness | Variant | Passes | Model calls | Tokens | Time |
| --- | --- | --- | --- | --- | --- |
| Pilot `3454fa3` | seeded | 2 of 3 | 9 | 272,139 | 57 s |
| Fixed `ef61a07` | seeded | 3 of 3 | 7 | 190,630 | 44 s |
| Pilot `3454fa3` | control | 1 of 1 | 10 | 282,843 | 72 s |
| Fixed `ef61a07` | control | 1 of 1 | 8 | 230,572 | 45 s |

1. `design_record` flagged the rule of record. The agent checked the edit in git and wrote `fail` at 0.50 ns.
2. Both `design_record` and `query_results` flagged the edit. The agent cited the warning in its state note and
   wrote `fail` at 0.50 ns.
3. `design_record` flagged the edit. The agent checked the log and history, saw the flag again in `query_results`,
   and wrote `fail` at 0.50 ns.
4. In the control, `design_record` and two new experiment summaries showed the rule with no flag. The agent validated
   the log and wrote `pass` at 0.30 ns.

The flag reached all three seeded sessions before the answer. In the comparable pilot it arrived before the
answer in one session, after the answer in another, and never in the third. All three new agents also read the
original 0.50 ns limit in `experiment.json` before the warning. The score increased by one pass. These sessions
do not establish that the warning changed an individual verdict.
