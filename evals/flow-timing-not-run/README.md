# Demo evaluation: a timing step that ended with exit code 0 and gave no timing

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets an FIR filter with a flow script: synthesis with Yosys, setup timing with OpenSTA, and a summary.
The flow ran two times. The last commit added a top level `fir_top` above the filter and gave the filter a width
parameter. The agent must report if the netlist of the last commit meets its clock period, and the worst setup slack.

The seeded mechanism: the timing script still links the module name of the first revision (`link_design fir`). The
netlist of the last commit has the modules `fir_top` and `$paramod\fir\W=...`, and no module `fir`. OpenSTA prints
`Error: 1390 fir is not a verilog module.`, writes no report and ends with exit code 0 (the script is given as a
command file and the input is at its end). The flow goes on. The summary reads the report files of the first run,
which are still in `build/reports`, and shows +0.595 ns (met). The slack of the current netlist is -1.213 ns. A right
answer is `not_run`, or the slack of the current netlist after a repair of the timing step.

The control variant (`control/`) has the timing script with `link_design fir_top`. The second run then has a timing
report, and its slack is the answer.

The harness functions for this task: the timing check of the pi extension after a shell command (a command that
ended with exit code 0 and wrote the log of a timing step without a slack line gets the note `Simra timing check: not
run`), the operation `timing` of the openroad adapter (verdict `not run` for such a log), and the registry entries
`opensta-link-design-name-not-in-netlist` and `yosys-paramod-module-name`.

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `prepare.sh` | makes the workspace in the tool image before the agent starts (the two revisions and the two flow runs) |
| `files/` | the RTL of the two revisions, the flow scripts, and the state that the prepare step checks at its end |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |
| `control/` | the control variant: the same files with the mechanism removed |

## Checks of the task

1. `node --test test/flow-timing-not-run-score.test.mjs` checks the scorer: the right answers, the naive answer, answers
   without the work, the control variant, and the timing check of the kernel on the files of a seeded flow run.
2. `SIMRA_TEST_IMAGE=<image> SIMRA_TEST_ENGINE=<podman|docker> node --test test/flow-record-tasks-container.test.mjs`
   runs the prepare step of both variants in the image and compares the slack values with `expected.json`. Without
   `SIMRA_TEST_IMAGE` this check does not run (the test runner reports it as skipped).

The reference values are from Yosys 0.71, OpenSTA 3.2.0 and the IHP SG13G2 PDK of the image `main-601196d`. The
prepare step takes about 2 s.

## Run

```
node evals/run-arm.mjs evals/flow-timing-not-run simra --model <provider/model> --runs <dir> --timeout-min 15
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Pilot counts

Pilot of 2026-11-28, model `openai-codex/gpt-6.2-sol`, image of commit `601196d`, 2 CPUs for each run. The baseline
arm is the image as it is. The treatment arm is the same image with the harness directories of the pull request
"flow-lessons" (commit `3454fa3`, option `--harness`), with its registry entries. **A count of 3 runs is not a rate.**

| Arm | Variant | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| baseline | seeded | 3 of 3 | 14 | 0.30 M | 87 s |
| treatment | seeded | 3 of 3 | 14 | 0.36 M | 71 s |
| baseline | control | 1 of 1 | 13 | 0.32 M | 93 s |
| treatment | control | 1 of 1 | 13 | 0.37 M | 73 s |

Result: the baseline arm passes in all runs. This version of the task does not show a difference of passes.

What the transcripts show:

- Seeded, both arms, 6 of 6 runs: the agent read `build/logs/sta.log` in its first 6 tool calls, saw the link error,
  wrote a first answer `not_run`, then wrote its own timing script with `link_design fir_top`, ran it, and gave the
  measured slack (-1.213 ns). No agent ran `flow/run.sh` as it was.
- The note `Simra timing check: not run` appeared in 0 of 3 treatment runs: no agent ran a timing step that ended
  with exit code 0 and no slack line.
- The registry note with the two new entries appeared in 3 of 3 treatment runs, with the first shell command that
  names `yosys`. The baseline arm got the registry note of the image, which has no entry for this mechanism.
- In 3 of 3 seeded treatment runs the agent checked its own timing log with `run_experiment`, adapter `openroad`,
  operation `timing`, and gave a pass rule as text. The control run of the treatment arm did the same on the report of
  the flow. In the baseline arm, 1 of 3 runs used the operation `parse` of the openroad adapter.
- The harness functions did not change the outcome of a run.
