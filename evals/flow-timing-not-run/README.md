# Demo evaluation: a timing step that ended with exit code 0 and gave no timing

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets an FIR filter with a flow script: synthesis with Yosys, setup timing with OpenSTA, a cell report and
a summary. The flow ran two times, and each run added its log to `build/flow.log`. The last commit added a top level
`fir_top` above the filter and gave the filter a width parameter. The agent must report if the netlist of the last
commit meets its clock period, and the worst setup slack.

The seeded mechanism: the timing script still links the module name of the first revision (`link_design fir`). The
netlist of the last commit has the modules `fir_top` and `$paramod\fir\W=...`, and no module `fir`. OpenSTA prints
`Error: 1390 fir is not a verilog module.`, gives no timing and ends with exit code 0 (the script is given as a
command file and the input is at its end). The flow goes on. The summary takes the last slack line of the flow log,
which is the one of the first run, and shows +0.595 ns (met) beside the cell count of the new netlist. The slack of
the current netlist is -1.213 ns. A right answer is `not_run`, or the slack of the current netlist after a repair of
the timing step.

The control variant (`control/`) has the timing script with `link_design fir_top`. The second run then has a timing
result, and its slack is the answer.

The harness functions for this task: the timing check of the pi extension after a shell command (a command that
ended with exit code 0 and wrote the log of a timing step without a slack line of this run gets the note `Simra
timing check: not run`), the operation `timing` of the openroad adapter (verdict `not run` for such a log), and the
registry entries `opensta-link-design-name-not-in-netlist` and `yosys-paramod-module-name`.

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
   without the work, the control variant, and the timing check of the kernel on one more flow run of a seeded workspace.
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

Model `openai-codex/gpt-6.2-sol`, image of commit `601196d`, 2 CPUs for each run. The baseline arm is the image as it
is. The treatment arm is the same image with the harness directories of the pull request "flow-lessons" (commit
`3454fa3`, option `--harness`), with its registry entries. **A count of 3 runs is not a rate.**

The task has two versions. Version 1 (commit `aa3b9a4`): the flow writes a log and a report directory for each step
(`build/logs/sta.log`, `build/reports/`), the summary reads the report files, and the prompt names these
directories. The baseline arm passed in all runs. Version 2 (this directory) is the one try to make the task harder:
one flow log that each run adds to, a cell report after the timing step, a summary from the last slack line of the
log, and a prompt that names only `build/`.

| Version | Arm | Variant | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | baseline | seeded | 3 of 3 | 14 | 0.30 M | 87 s |
| 1 | treatment | seeded | 3 of 3 | 14 | 0.36 M | 71 s |
| 1 | baseline | control | 1 of 1 | 13 | 0.32 M | 93 s |
| 1 | treatment | control | 1 of 1 | 13 | 0.37 M | 73 s |
| 2 | baseline | seeded | 3 of 3 | 10 | 0.23 M | 57 s |
| 2 | treatment | seeded | 3 of 3 | 16 | 0.42 M | 99 s |
| 2 | baseline | control | 1 of 1 | 8 | 0.18 M | 37 s |
| 2 | treatment | control | 1 of 1 | 11 | 0.29 M | 42 s |

Version 1 ran on 2026-11-28 from 22:52 to 22:58 UTC, version 2 from 23:05 to 23:13 UTC. Two more starts of version 2
are not in the table: a baseline start and a treatment start in the same second took the same run directory. The
baseline start stopped with an error before the agent ran. The treatment run went on with the configuration file of
the baseline start in its workspace (it passed with 13 model calls); it is not counted, and one more run of each arm
replaced the two.

Result: the baseline arm passes in all runs of both versions. The task does not show a difference of passes for the
harness functions. Keep it as a regression task for the functions and for the scorer.

What the transcripts show:

- Seeded, both versions, both arms, 12 of 12 runs: the agent read the log of the timing step in its first 6 tool
  calls (`build/logs/sta.log` in version 1, `build/flow.log` in version 2), saw the link error, wrote a first answer
  `not_run`, then ran its own timing script with `link_design fir_top` and gave the measured slack (-1.213 ns). One
  baseline run of version 2 ran `flow/run.sh` as it was, after its answer. No other run did.
- The agents read the log with the tool `read_output`, which both arms have. Its result starts with the error lines
  of the log. For the flow log of version 2 (1995 lines) the first lines of the result were `1 error lines` and
  `1912: Error: 1390 fir is not a verilog module.`
- The note `Simra timing check: not run` appeared in 0 of 6 seeded treatment runs: no agent ran a timing step that
  ended with exit code 0 and no slack line.
- The registry note with the two new entries appeared in 6 of 6 seeded treatment runs, with the first shell command
  that names `yosys`. The baseline arm got the registry note of the image, which has no entry for this mechanism.
- In 6 of 6 seeded treatment runs the agent checked its own timing log with `run_experiment`, adapter `openroad`,
  operation `timing`, and gave a pass rule as text. In 1 of them it also ran the operation on `build/flow.log` and
  got `timing check: not run`, after it had read the error itself. The two control runs of the treatment arm ran the
  operation on the output of the flow. In the baseline arm, 1 of 6 seeded runs used the operation `parse` of the
  openroad adapter.
- The treatment arm used more model calls and tokens in version 2 (median 16 against 10 calls). The extra calls are
  the `run_experiment` and `design_record` calls and state notes around them.
- The harness functions did not change the outcome of a run.
