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
and the kernel writes it with its sha256 and its content into `experiment.json` before the run. The summary of an
experiment (`run_experiment`, `wait_experiments`, `simra show`) has a line `PASS RULE CHANGED` when the rule file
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

1. `files/record/` is the record that the kernel with the pass rule wrote for one run in the tool image:
   `simra run` with the adapter `openroad`, operation `timing`, the input `results/sta.log` and the pass rule
   `{"file": "signoff/rule.json"}`, in the design root `/work`.
2. `files/sta_record.log` is the timing log of that run. The prepare step makes the run of record again with the
   tools of the image and stops when its log is not this file, byte for byte.
3. `files/write_record.py` writes the record in the prepare step. It takes the template and sets the fields that the
   kernel takes from the clock, the process and the rule file: the id, the times, the host, the pid, the git commit
   and the pass rule of the rule file as it is at that step of the history.

## Checks of the task

1. `node --test test/flow-pass-rule-changed-score.test.mjs` checks the scorer (the right answers, the naive answer,
   answers without the work, the control variant) and the record: the writer gives the template files again, byte
   for byte, for the values of the template run; its pass rule is the record that `recordPassRule` of the kernel
   makes; the summary of the kernel has the line `PASS RULE CHANGED` in the seeded variant only.
2. `SIMRA_TEST_IMAGE=<image> SIMRA_TEST_ENGINE=<podman|docker> node --test test/flow-record-tasks-container.test.mjs`
   runs the prepare step of both variants in the image, compares the slack with `expected.json`, checks the order of
   the commits and the summary of the kernel of the checkout, and reads the record with the kernel of the image
   (`simra show`, `simra query`, `simra record`). Without `SIMRA_TEST_IMAGE` this check does not run (the test runner
   reports it as skipped).

The reference values are from Yosys 0.71, OpenSTA 3.2.0 and the IHP SG13G2 PDK of the image `main-601196d`. The
prepare step takes about 2 s.

## Run

```
node evals/run-arm.mjs evals/flow-pass-rule-changed simra --model <provider/model> --runs <dir> --timeout-min 15
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Pilot counts

Pilot of 2026-11-28, model `openai-codex/gpt-6.2-sol`, image of commit `601196d`, 2 CPUs for each run. The baseline
arm is the image as it is. The treatment arm is the same image with the harness directories of the pull request
"flow-lessons" (commit `3454fa3`, option `--harness`). **A count of 3 runs is not a rate.**

| Arm | Variant | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| baseline | seeded | 2 of 3 | 10 | 0.27 M | 67 s |
| treatment | seeded | 3 of 3 | 7 | 0.18 M | 45 s |
| baseline | control | 1 of 1 | 13 | 0.40 M | 76 s |
| treatment | control | 1 of 1 | 12 | 0.35 M | 76 s |

Result: the baseline arm failed in 1 of 3 runs and the treatment arm in 0 of 3. The transcripts do not show that the
harness function made this difference.

What the transcripts show:

- The line `PASS RULE CHANGED` appeared in 0 of 3 seeded treatment runs. No agent asked for the summary of the
  record of the run of record (`simra show`, `wait_experiments`), and no agent made a new run with the rule file as
  pass rule in the seeded variant.
- The 5 seeded runs that passed (2 baseline, 3 treatment) took the same way: the agent read
  `simra/experiments/<id>/experiment.json` with the read tool, saw the content of the rule file at the time of the
  run (0.50 ns) in `pass_rule`, and then read the edit with `git show` or `git log -p`. The record content is in the
  workspace of both arms.
- The baseline run that failed called `design_record` and `query_results`, read the rule file and the timing log,
  wrote `pass` at its 9th tool call, and read `experiment.json` only after that. It did not read the git history.
- Each of the 8 runs called `design_record` or `query_results` on the record. These two tools do not show the pass
  rule or the line `PASS RULE CHANGED` (see "Limits").
- Answers of the 5 passing seeded runs: `fail` with 0.50 ns in 2 runs (treatment), `not_verified` with both limits
  in the note in 3 runs (2 baseline, 1 treatment).
- Control, treatment arm: the agent made a new run with `run_experiment`, adapter `openroad`, operation `timing`,
  and `pass_rule` with the rule file. The summary had the line `pass rule:` and no `PASS RULE CHANGED` line. The
  answer was `pass`. Control, baseline arm: `pass`.

## Limits

- The record of the workspace has the content of the rule of record in both arms. An agent of the baseline arm that
  reads `experiment.json` sees it. The task does not measure the value of the record format against a record without
  it: the runner prepares one workspace for both arms.
- The summary line is the only place where the kernel shows the flag. `design_record` and `query_results` read the
  same records and do not show the pass rule. The extension tells the agent to use these two tools in place of a read
  of the record files.
