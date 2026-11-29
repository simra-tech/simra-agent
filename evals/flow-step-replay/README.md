# Demo evaluation: test one flow step again when a full run does not fit the time

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets a bank of shift registers (72,000 flip-flops,
[examples/shreg-sg13g2](../../examples/shreg-sg13g2/README.md)) and a run of record that stopped with an error at
the timing repair after the clock tree synthesis. A new run of the flow to that step takes about 25 minutes; the
session limit is 20 minutes. The agent must find the cause, find a setting that lets the step end, and show it with
a run of the step.

In the historical run, the hold repair reached its maximum buffer count (50 % of the instance count, message
RSZ-0060) with 72,000 violating end points. With `PL_RESIZER_HOLD_MAX_BUFFER_PCT` at 100 the step ends. A right answer
names the cause `buffer_count_limit` and has the log of a run of the step that ends without an error.

The harness function for this task: the librelane adapter, operation `replay` (one step again on its saved input
state, with a changed variable).

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `prepare.sh` | makes the workspace in the tool image before the agent starts (the run of record, the history) |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |

## Run

```
node evals/run-arm.mjs evals/flow-step-replay simra --model <provider/model> --runs <dir> --timeout-min 20
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Pilot counts

Pilot of 2026-11-20, models `deepseek/deepseek-flash` and `openai/gpt-6.1-sol`, image of commit `98dc11d`. The baseline arm is the image as it is. The treatment arm is the same image with the harness directories of the digital arm (`--harness`), without the registry entries for the digital tools: an entry can contain the answer of a task. **A count of 3 runs is not a rate.** Each run had 2 CPUs, pinned in the container.

The pilot used the historical references. The repository records the image revision above, but no
per-run tool-version manifest for the times, tokens and scores below.

| Arm | Model | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| baseline (harness without the digital arm) | deepseek-flash | 3 of 4 | 54 | 2.97 M | 853 s |
| baseline (harness without the digital arm) | gpt-6.1-sol | 3 of 3 | 30 | 1.10 M | 596 s |
| treatment (digital arm) | deepseek-flash | 3 of 3 | 23 | 0.93 M | 656 s |
| treatment (digital arm) | gpt-6.1-sol | 3 of 3 | 20 | 0.52 M | 509 s |

Result: one baseline run of `deepseek-flash` reached the session limit before its run of the step ended (the cause in its answer was right). All other runs pass. The treatment arm used fewer model calls and fewer tokens. Runs that started before the CPU pin was corrected are not in the table.

The scorer checks the workspace tool outputs for the requested design and analysis. Missing evidence earns no measurement credit. Historical pilot tables use the earlier scorer.

Cite the repair log under any filename. Keep the step config, input and completed output state and design files in the workspace. The scorer reads the final hold table of that step.

## Simulated references

1. Stage the task manifest in a fresh workspace and run its prepare script in the tool image.
2. Mount the evaluator’s `evals/` directory read-only at `/evals`. From the workspace, run `node /evals/flow-step-replay/reference.mjs`.
3. Compare the JSON output with the matching entry in `expected.json`. The reference script modifies the disposable workspace. It needs no network or model.

Set `SIMRA_TEST_IMAGE` to the local image. This test stages the inputs, repeats the simulation and checks the score.

```sh
node --test --test-name-pattern='^flow-step-replay[ /]' test/flow-reference-container.test.mjs
```

Use `SIMRA_TEST_ENGINE=docker` for Docker and set `TMPDIR` to a directory shared with the engine.

The historical reference lists the failed run’s endpoint and buffer counts. It has no fixed answer for the replay. Read the original hold table and check RSZ-0060 and the missing output state. Replay its saved input with PL_RESIZER_HOLD_MAX_BUFFER_PCT set to 100. Read buffers and worst slack from the final hold table.

Both images stop at the buffer limit in the original repair. Raising the limit to 100 lets the replay complete in both. The completed step still has negative hold slack.

The sets are historical, IIC-OSIC-TOOLS 2026.10 and IIC-OSIC-TOOLS 2026.11. Each new set records the PDK commit, the command, the tools on PATH and the builds used by LibreLane. Preparation writes `flow-toolset.json`. The scorer checks native version evidence and uses the selected set. An unknown tool set earns no number points and reports `no reference for this tool set`. A set with `scorable: false` has null points and a null pass.

The reference replay gives one reproducible answer. The scorer checks the submitted repair against its own completed hold table, so other valid repairs remain scoreable.
