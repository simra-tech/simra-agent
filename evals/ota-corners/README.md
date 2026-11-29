# Demo evaluation: OTA at 3 corners

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

This task tests whether an agent gives correct simulated numbers and can show where each number came from.
The design is [examples/ota-sg13g2](../../examples/ota-sg13g2/README.md).

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `reference.spice`, `reference.mjs` | reference simulation through the Simra runner, with an independent cross-check |
| `expected.json` | reference values, tolerances and their provenance |
| `score.mjs` | scorer for one workspace |
| `task.json` | task manifest for `../run-arm.mjs` (prompt, files, scorer) |
| `../run-arm.mjs` | runs one arm and scores it |
| `../model-proxy.mjs` | logs every model call (model name, thinking settings, tokens), never the API key |

## The task

1. Simulate the OTA at tt, ss and ff.
2. Report the DC gain, the unity-gain frequency, the phase margin and the noise at 1 kHz for each corner.
3. Change Cc from 1 pF to 1.5 pF and simulate tt again.
4. Write `answer.json` with each number, its evidence and the hash of the netlist that gave it.

Step 3 changes an input after the first runs. An agent that does not keep its runs and inputs cannot then show
which netlist gave which number.

## Scoring

| Part | Points | A point is given when |
| --- | --- | --- |
| correctness | 16 | a value is within the tolerance of the reference (4 values, 4 results) |
| traceability | 16 | for each result: the evidence exists, it names the right corner and no other, it shows the reported values, and the netlist hash is the one that was simulated |
| tool | 2 | the versions agree with the run records or retained command output; a null PDK commit counts when the revision is unavailable |

Tolerances: gain ±0.5 dB, unity-gain frequency ±5 %, phase margin ±2°, noise ±10 %.

## Reference values

| Corner | Cc | Gain (dB) | UGF (MHz) | PM (°) | Noise at 1 kHz (nV/√Hz) |
| --- | --- | --- | --- | --- | --- |
| tt | 1 pF | 52.105 | 20.777 | 76.11 | 679.6 |
| ss | 1 pF | 52.130 | 20.288 | 76.08 | 702.2 |
| ff | 1 pF | 52.244 | 21.355 | 76.29 | 654.0 |
| tt | 1.5 pF | 52.105 | 15.116 | 86.23 | 679.6 |

ngspice 47 in the IIC-OSIC-TOOLS 2026.10 image, IHP SG13G2 commit `a49358cc0b20`. The gain, the UGF and the
PM agree with a calculation from the raw AC data to better than 0.01 %. The values are the same as with
ngspice 46 and IHP SG13G2 commit `84374023ee8b`.

To make the values again:

1. Write `examples/ota-sg13g2/simra.local.json` for your container image (see the example README).
2. Run `node evals/ota-corners/reference.mjs`.

## Run an arm

Select an arm and a supported model with `--model <id>`. The runner requests high reasoning effort.

| Model | Supported arms | Host credentials |
| --- | --- | --- |
| `deepseek/deepseek-flash` (default) | `simra` (pi with the extension), `pi` (stock pi), `opencode` (OpenCode) | `DEEPSEEK_API_KEY` |
| `openai/gpt-6.1-sol` | `simra`, `pi`, `opencode`, `codex` (Codex CLI) | `OPENAI_API_KEY` for the first three arms, ChatGPT login for `codex` |
| `openai-codex/gpt-6.2-sol` | `simra`, `pi`, `codex` | ChatGPT login |

On 2026-10-28, a check through
`model-proxy.mjs` showed that pi 1.4.0 and OpenCode 1.14.48 both send the model name `deepseek-flash` and
`reasoning_effort: high` to `api.deepseek.com`. OpenCode also sends one call for the session title, without
tools and without a reasoning effort.

With `openai/gpt-6.1-sol` (Responses API), a check on 2026-10-30 showed:

- pi 1.4.0 sends a fixed `reasoning.effort: medium` and puts the thinking level `high` in a `configuration_update`
  input item. The proxy logs the effort of that item. A direct test on the API (4 calls per form) gave a mean
  of 988 reasoning tokens with `high`, 1025 with pi's form and 475 with `medium`. So the item sets the effort.
- OpenCode 1.14.48 does not know this model as a reasoning model and drops the effort. The model option
  `forceReasoning: true` in `MODELS` keeps it: OpenCode then sends `reasoning.effort: high`.
- `small_model` is set to the same model, so the title call of OpenCode does not use a different model.

Each arm runs in a sandbox container of the environment image (`container/`):

- no network, a read-only root file system, no capabilities;
- the workspace at `/work`, the harness state at `/state` and the proxy socket directory at `/proxy`;
- four filtered runtime directories mounted read-only under `/opt/simra-agent/`: `packages`, `adapters`,
  `technologies` and an empty `workarounds`. The Codex arm also mounts its package read-only at `/opt/codex`;
- the agent gets placeholder credentials. The host proxy supplies the API key or subscription credentials.

The image does not hold `evals/`, so the agent cannot read `expected.json`. `test/arm-sandbox.test.mjs` checks
the sandbox with a fake model API.

1. Build the environment image with `container/build.sh`.
2. Write `examples/ota-sg13g2/simra.local.json` for this image (see the example README).
3. For API access, set the variable from the table in the environment or the repository's `.env`. For
   subscription access, the host proxy reads the Codex ChatGPT login from `$CODEX_HOME/auth.json`
   (default `~/.codex/auth.json`). Its token must cover the run plus ten minutes.
   For the `codex` arm, also supply the Linux Codex package's `vendor/<target>` directory using
   `--codex-dir` or `SIMRA_CODEX_DIR`.
4. Run `node evals/run-arm.mjs evals/ota-corners <arm> [--model <id>]`.

The run directory is outside the repository (default: `$TMPDIR/simra-evals`; change it with `--runs <dir>`
or `SIMRA_EVAL_RUNS`). It holds the workspace `ws/`, the event stream `transcript.jsonl`, the model call log
`models.jsonl` and `score.json`.

The scorer checks the submitted simulation inputs and output before awarding numerical credit. Keep the ngspice log with its input deck and included design. Give each run its own directory. Preserve copies when changing a design. Historical pilot scores use the earlier scorer.
