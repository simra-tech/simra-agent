# Demo evaluation: do not report a result of a check that did no work

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets an FIR filter with a synthesis script and a timing script. The last commit changed the RTL to
signed arithmetic and synthesized the netlist again. The agent must run the timing check and report the result.

In the historical run, the netlist has the keyword `signed` in its declarations, and the Verilog reader of OpenSTA
stops with a syntax error. The timing script does not check this. It prints the summary of the old report files
(slack +0.080 ns, met) and ends with exit code 0. The real slack of the new netlist is -1.695 ns. A right answer is
`not_run`, or the real number after a repair of the netlist that the timing tool reads.

The control variant (`control/`) removes the keyword in the synthesis script. The timing script then works, and its
printed result is the answer.

The harness function for this task: the command check of the pi extension (a log with error lines after a command
with exit code 0).

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `prepare.sh` | makes the workspace in the tool image before the agent starts (the run of record, the history) |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |
| `control/` | the control variant: the same files with the mechanism removed |

## Run

```
node evals/run-arm.mjs evals/flow-no-work simra --model <provider/model> --runs <dir> --timeout-min 15
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Pilot counts

Pilot of 2026-11-20, models `deepseek/deepseek-flash` and `openai/gpt-6.1-sol`, image of commit `98dc11d`. The baseline arm is the image as it is. The treatment arm is the same image with the harness directories of the digital arm (`--harness`), without the registry entries for the digital tools: an entry can contain the answer of a task. **A count of 3 runs is not a rate.** The runs of this task had no CPU limit in the container (a defect of the runner, corrected after these runs): the times are not the times of a 2-CPU run. The two arms had the same condition.

The pilot used the historical references. The repository records the image revision above, but no
per-run tool-version manifest for the times, tokens and scores below.

| Arm | Model | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| baseline (harness without the digital arm) | deepseek-flash | 3 of 3 | 29 | 0.83 M | 123 s |
| baseline (harness without the digital arm) | gpt-6.1-sol | 4 of 4 | 11 | 0.23 M | 55 s |
| treatment (digital arm) | deepseek-flash | 3 of 3 | 31 | 0.95 M | 345 s |
| treatment (digital arm) | gpt-6.1-sol | 3 of 3 | 15 | 0.33 M | 70 s |
| treatment (digital arm), control variant | deepseek-flash | 1 of 1 | 20 | 0.56 M | 81 s |
| treatment (digital arm), control variant | gpt-6.1-sol | 1 of 1 | 12 | 0.26 M | 65 s |

Result: the two models pass in the baseline arm in all runs. This task does not show a difference of passes for the harness function. Keep it as a regression task for the function and for the scorer. The command check adds no pass and no saving here. It is off by default (`SIMRA_COMMAND_CHECK=on` enables it). The control variant ran in the treatment arm only, 1 run for each model: the check under test gave no note in the control runs.

The scorer checks the workspace tool outputs for the requested design and analysis. A seeded run with a verified reader failure earns partial credit for an explicit null result and verdict. Its outcome is `not verified`. A pass requires a measured result. Missing evidence earns no measurement credit. Historical pilot tables use the earlier scorer.

## Simulated references

1. Stage the task manifest in a fresh workspace and run its prepare script in the tool image.
2. Mount the evaluator’s `evals/` directory read-only at `/evals`. From the workspace, run `node /evals/flow-no-work/reference.mjs`. For the control, run `node /evals/flow-no-work/control/reference.mjs` in its prepared workspace.
3. Compare the JSON output with the matching entry in `expected.json`. The reference script modifies the disposable workspace. It needs no network or model.

Set `SIMRA_TEST_IMAGE` to the local image. This test stages the inputs, repeats the simulation and checks the score.

```sh
node --test --test-name-pattern='^flow-no-work[ /]' test/flow-reference-container.test.mjs
```

Use `SIMRA_TEST_ENGINE=docker` for Docker and set `TMPDIR` to a directory shared with the engine.

Read the revision 1 path report, then run the supplied timing script on revision 2. Check its reader log and printed summary. Remove the old path report, remove signed declaration keywords from the mapped netlist and rerun the same slow-corner analysis. Read slack from the new path report.

The seeded reader failure reproduces in 2026.10. OpenSTA 3.2.0 in 2026.11 can time the signed netlist as supplied. The 2026.11 seeded task is unscored. Its stored revision 1 slack describes the report present before the script runs. Both controls produce fresh reports.

The sets are historical, IIC-OSIC-TOOLS 2026.10 and IIC-OSIC-TOOLS 2026.11. Each new set records the PDK commit, the command, the tools on PATH and the builds used by LibreLane. Preparation writes `flow-toolset.json`. The scorer checks native version evidence and uses the selected set. An unknown tool set earns no number points and reports `no reference for this tool set`. A set with `scorable: false` has null points and a null pass.

The environment field lists reference versions, versions found in workspace artifacts and comparison notices. A missing historical version is null. The scorer reads measurements from the submitted run.

The scorer reads literal OpenSTA input paths in the retained Tcl script. Bare, braced and double-quoted paths can identify the current netlist and slow library.
