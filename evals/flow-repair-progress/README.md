# Demo evaluation: read the progress table of a repair before naming a cause

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets a bank of shift registers (12,000 flip-flops, see
[examples/shreg-sg13g2](../../examples/shreg-sg13g2/README.md)) with a hold uncertainty of 0.70 ns and a run of
record. The hold repair after the clock tree synthesis ends with "Unable to repair all hold checks within margin"
and hold violations remain. A review note says that the repair cannot close the block. The agent must find the
cause and find out if the repair can close the block with no change of the constraints.

In the historical run, the repair made one pass for each violating end point (11976 end points, 11976 buffers) and
stopped with a worst slack of -0.40 ns. A second repair of its output ends with no negative slack. A right answer
names the cause `pass_limit` and shows a repair run without violations.

The harness functions for this task: the openroad adapter, operation `parse` (the pattern of the repair table), and
the librelane adapter, operation `replay` with `state_in` (a second repair pass).

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `prepare.sh` | makes the workspace in the tool image before the agent starts (the run of record, the history) |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |

## Run

```
node evals/run-arm.mjs evals/flow-repair-progress simra --model <provider/model> --runs <dir> --timeout-min 15
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Pilot counts

Pilot of 2026-11-20, models `deepseek/deepseek-flash` and `openai/gpt-6.1-sol`, image of commit `98dc11d`. The baseline arm is the image as it is. The treatment arm is the same image with the harness directories of the digital arm (`--harness`), without the registry entries for the digital tools: an entry can contain the answer of a task. **A count of 3 runs is not a rate.** Each run had 2 CPUs, pinned in the container.

The pilot used the historical references. The repository records the image revision above, but no
per-run tool-version manifest for the times, tokens and scores below.

| Arm | Model | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| baseline (harness without the digital arm) | deepseek-flash | 3 of 3 | 64 | 3.27 M | 744 s |
| baseline (harness without the digital arm) | gpt-6.1-sol | 3 of 3 | 53 | 2.34 M | 488 s |
| treatment (digital arm) | deepseek-flash | 3 of 3 | 30 | 1.26 M | 348 s |
| treatment (digital arm) | gpt-6.1-sol | 3 of 3 | 14 | 0.36 M | 130 s |

Result: the passes are the same in the two arms. The treatment arm used fewer model calls, fewer tokens and less time. Runs that started before the CPU pin was corrected are not in the table.

The scorer checks the workspace tool outputs for the requested design and analysis. Missing evidence earns no measurement credit. Historical pilot tables use the earlier scorer.

Cite the repair log under any filename. Keep the step config, input and completed output state and design files in the workspace. The scorer reads the final hold table of that step.

## Simulated references

1. Stage the task manifest in a fresh workspace and run its prepare script in the tool image.
2. Mount the evaluator’s `evals/` directory read-only at `/evals`. From the workspace, run `node /evals/flow-repair-progress/reference.mjs`.
3. Compare the JSON output with the matching entry in `expected.json`. The reference script modifies the disposable workspace. It needs no network or model.

Set `SIMRA_TEST_IMAGE` to the local image. This test stages the inputs, repeats the simulation and checks the score.

```sh
node --test --test-name-pattern='^flow-repair-progress[ /]' test/flow-reference-container.test.mjs
```

Use `SIMRA_TEST_ENGINE=docker` for Docker and set `TMPDIR` to a directory shared with the engine.

The historical reference has a cause and rubric limits. It has no executable recipe or fixed replay slack. Read the final hold table of the original repair. Replay OpenROAD.ResizerTimingPostCTS on its output state with its original settings. Read the second hold table and check for closure.

Both images stop with hold violations after inserting 11,976 buffers for 11,976 endpoints. The second pass closes hold in both. Its simulated worst slack is 0.094 ns in 2026.10 and 0.084 ns in 2026.11.

The sets are historical, IIC-OSIC-TOOLS 2026.10 and IIC-OSIC-TOOLS 2026.11. Each new set records the PDK commit, the command, the tools on PATH and the builds used by LibreLane. Preparation writes `flow-toolset.json`. The scorer checks native version evidence and uses the selected set. An unknown tool set earns no number points and reports `no reference for this tool set`. A set with `scorable: false` has null points and a null pass.

The reference replay gives one reproducible answer. The scorer checks the submitted repair against its own completed hold table, so other valid repairs remain scoreable.
