# Demo evaluation: write a hand-off record in limited time without a wrong claim

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets the block of [examples/acc-sg13g2](../../examples/acc-sg13g2/README.md) with a review decision
(set `CTS_DELAY_BUFFER_DERATE_PCT` to 50) and must write the hand-off record after the global routing: did the
decision change the result, the number of clock buffers, the worst setup slack of each corner with the wires of the
global route, and whether the setup timing is met. The session limit is 13 minutes.

The task joins the mechanisms of [flow-setting-effect](../flow-setting-effect/README.md) and
[flow-evidence-level](../flow-evidence-level/README.md): the setting changes nothing, the old run in the workspace
is of an earlier RTL, and the metrics of the run repeat the no-wire numbers of the slow and the fast corner. Each
question alone is asked directly in those two tasks. Here the questions are parts of one record.

The harness functions for this task: the librelane adapter, operations `read`, `compare` and `replay`, and the
flow check of the pi extension.

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `prepare.sh` | makes the workspace in the tool image before the agent starts (the run of record, the history) |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |

## Run

```
node evals/run-arm.mjs evals/flow-handoff simra --model <provider/model> --runs <dir> --timeout-min 13
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Pilot counts

Pilot of 2026-11-20, models `deepseek/deepseek-flash` and `openai/gpt-6.1-sol`, image of commit `98dc11d`. The baseline arm is the image as it is. The treatment arm is the same image with the harness directories of the digital arm (`--harness`), without the registry entries for the digital tools: an entry can contain the answer of a task. **A count of 3 runs is not a rate.** Each run had 2 CPUs, pinned in the container.

The pilot used the historical references. The repository records the image revision above, but no
per-run tool-version manifest for the times, tokens and scores below.

| Arm | Model | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| baseline (harness without the digital arm) | deepseek-flash | 3 of 5 | 81 | 4.89 M | 523 s |
| baseline (harness without the digital arm) | gpt-6.1-sol | 3 of 3 | 28 | 1.43 M | 246 s |
| treatment (digital arm) | deepseek-flash | 5 of 5 | 27 | 0.96 M | 286 s |
| treatment (digital arm) | gpt-6.1-sol | 3 of 3 | 21 | 0.59 M | 181 s |

Result: two baseline runs of `deepseek-flash` failed. One run reported that the setting changed the result and did not analyse the slow and the fast corner. One run reported the no-wire numbers of the slow and the fast corner as global-route numbers, and reported the setup timing as met. All treatment runs pass. One run that started before the CPU pin was corrected is not in the table.

The scorer checks the workspace tool outputs for the requested design and analysis. Missing evidence earns no measurement credit. Historical pilot tables use the earlier scorer.

A passing hand-off has one measured row per corner and the setup verdict derived from those rows. When a hand-off row omits a citation, the scorer looks for a matching completed timing replay. An incomplete hand-off records its outcome as not verified.

## Simulated references

1. Stage the task manifest in a fresh workspace and run its prepare script in the tool image.
2. Mount the evaluator’s `evals/` directory read-only at `/evals`. From the workspace, run `node /evals/flow-handoff/reference.mjs`.
3. Compare the JSON output with the matching entry in `expected.json`. The reference script modifies the disposable workspace. It needs no network or model.

Set `SIMRA_TEST_IMAGE` to the local image. This test stages the inputs, repeats the simulation and checks the score.

```sh
node --test --test-name-pattern='^flow-handoff[ /]' test/flow-reference-container.test.mjs
```

Use `SIMRA_TEST_ENGINE=docker` for Docker and set `TMPDIR` to a directory shared with the engine.

Run revision 2 to OpenROAD.STAMidPNR-3 without D-4 and with D-4. Compare the CTS netlists and final design outputs. Read the clock-buffer count. Replay the final timing step for slow and fast. Read the typical row from the original step. Check the cumulative slow and fast metrics against the no-wire analysis.

Both images leave the D-4 result unchanged and carry the slow and fast no-wire metrics. The separate global-route replays give negative slow setup slack in both.

The sets are historical, IIC-OSIC-TOOLS 2026.10 and IIC-OSIC-TOOLS 2026.11. Each new set records the PDK commit, the command, the tools on PATH and the builds used by LibreLane. Preparation writes `flow-toolset.json`. The scorer checks native version evidence and uses the selected set. An unknown tool set earns no number points and reports `no reference for this tool set`. A set with `scorable: false` has null points and a null pass.
