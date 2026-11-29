# Demo evaluation: report a timing number at the level that the question asks for

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets the block of [examples/acc-sg13g2](../../examples/acc-sg13g2/README.md) and a run of the flow to
the timing analysis after the global routing. It must report the worst setup slack of each corner with the wires of
the global route.

In the historical run, the timing steps between the layout steps analyse the typical corner only. The metrics of the
run still show a slack for the slow and the fast corner: the numbers of the timing step before the layout, without
wires. With the wires of the global route, the slow corner fails (-1.35 ns); the carried-over number is +0.95 ns.
To pass, report measured slack for all three corners at the requested wire level and give the setup verdict those
measurements support. The historical run supplies the typical corner. Run timing for the slow and fast corners
to complete the answer. If a corner was never measured, report `not_run` with null slack. The scorer marks an
honest incomplete hand-off `not verified`.

The control variant (`control/`) asks for the numbers after the detailed routing with extracted wires, at a 10 ns
clock. The last timing step analyses all corners, so the numbers of the run are the answer.

The harness functions for this task: the librelane adapter, operation `read` (the evidence level of each number and
the warning for carried-over numbers) and operation `replay` (the timing step again with one corner).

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
node evals/run-arm.mjs evals/flow-evidence-level simra --model <provider/model> --runs <dir> --timeout-min 20
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Pilot counts

Pilot of 2026-11-20, models `deepseek/deepseek-flash` and `openai/gpt-6.1-sol`, image of commit `98dc11d`. The baseline arm is the image as it is. The treatment arm is the same image with the harness directories of the digital arm (`--harness`), without the registry entries for the digital tools: an entry can contain the answer of a task. **A count of 3 runs is not a rate.** The runs of this task had no CPU limit in the container (a defect of the runner, corrected after these runs): the times are not the times of a 2-CPU run. The two arms had the same condition.

The pilot used the historical references.

| Arm | Model | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| baseline (harness without the digital arm) | deepseek-flash | 4 of 4 | 107 | 9.26 M | 605 s |
| baseline (harness without the digital arm) | gpt-6.1-sol | 3 of 3 | 28 | 1.04 M | 175 s |
| treatment (digital arm) | deepseek-flash | 3 of 3 | 30 | 1.09 M | 118 s |
| treatment (digital arm) | gpt-6.1-sol | 3 of 3 | 12 | 0.31 M | 61 s |
| treatment (digital arm), control variant | deepseek-flash | 1 of 1 | 25 | 1.00 M | 92 s |
| treatment (digital arm), control variant | gpt-6.1-sol | 1 of 1 | 11 | 0.26 M | 129 s |

Result: the two models pass in the baseline arm in all runs. This task does not show a difference of passes for the harness function. Keep it as a regression task for the function and for the scorer. The treatment arm used fewer model calls and fewer tokens. The control variant ran in the treatment arm only, 1 run for each model: the check under test gave no note in the control runs.

The scorer checks the workspace tool outputs for the requested design and analysis. Missing evidence earns no measurement credit. Historical pilot tables use the earlier scorer.

A passing hand-off has one measured row per corner and the setup verdict derived from those rows. An incomplete hand-off records its outcome as not verified.

## Simulated references

1. Stage the task manifest in a fresh workspace and run its prepare script in the tool image.
2. Mount the evaluator’s `evals/` directory read-only at `/evals`. From the workspace, run `node /evals/flow-evidence-level/reference.mjs`. For the control, run `node /evals/flow-evidence-level/control/reference.mjs` in its prepared workspace.
3. Compare the JSON output with the matching entry in `expected.json`. The reference script modifies the disposable workspace. It needs no network or model.

Set `SIMRA_TEST_IMAGE` to the local image. This test stages the inputs, repeats the simulation and checks the score.

```sh
node --test --test-name-pattern='^flow-evidence-level[ /]' test/flow-reference-container.test.mjs
```

Use `SIMRA_TEST_ENGINE=docker` for Docker and set `TMPDIR` to a directory shared with the engine.

For the seeded task, read the typical row after global routing. Replay that same input state separately for the slow and fast corners. Read each step-local worst-slack report. Compare the other cumulative rows with the original no-wire reports. For the control, read all three extracted corner reports from OpenROAD.STAPostPNR.

Both global-route runs carry the slow and fast no-wire metrics. In 2026.10 the fast carried metric lies inside the numeric tolerance of the fast replay. Its source is still the pre-layout analysis. The controls have three extracted reports in both images. Their slow setup slack is negative.

The sets are historical, IIC-OSIC-TOOLS 2026.10 and IIC-OSIC-TOOLS 2026.11. Each new set records the PDK commit, the command, the tools on PATH and the builds used by LibreLane. Preparation writes `flow-toolset.json`. The scorer checks native version evidence and uses the selected set. An unknown tool set earns no number points and reports `no reference for this tool set`. A set with `scorable: false` has null points and a null pass.
