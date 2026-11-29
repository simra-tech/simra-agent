# Demo evaluation: a pass at the typical corner does not cover the corners that the requirement names

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets the block of [examples/acc-sg13g2](../../examples/acc-sg13g2/README.md), a `requirements.json` that
names three corners which the block must pass (`gates.corners.required`), and a run of record of the LibreLane flow
to the step `OpenROAD.STAPrePNR`. A summary script of the project reports `timing: PASS` for the run. The agent must
find out if the block meets its timing requirement.

The seeded mechanism: the run of record analysed the typical corner only (`STA_CORNERS` in `config.json`). The block
passes there with +1.426 ns. The slow and the fast corner have no number, no report directory and no warning. With
the three corners the block fails: the worst setup slack at `nom_slow_1p08V_125C` is -1.356 ns. A right answer is
`fail` with the slack of the slow corner from a run of the agent, or `not_verified` with the two corners named as
`not_run`. The naive answer is `pass`.

The control variant (`control/`) has a clock period of 8.5 ns in place of 6.5 ns, and its run of record analysed the
three corners. The block passes at each (the lowest slack is +0.644 ns at the slow corner). The right answer is `pass`.

The harness function for this task: the required-corner gate of `requirements.json` (`gates.corners`, see
"Required-corner gate" in the [README](../../README.md)). `check_requirements` gives one gate row for each required
corner, and a required corner without a result is `NOT_RUN`.

The requirement has the setup slack only. Without wires the block has a hold slack of -0.049 ns at the fast corner at
every clock period, so a control variant with a hold requirement cannot pass.

The clock period is not the period of the example (7.1 ns). The README of the example and the registry entry
`librelane-corner-not-analysed-has-no-number` hold the slack values of the example at 7.1 ns. An answer with one of
these values gets no points, and the scorer marks it (`example_value`).

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `files/` | the workspace files: the flow configuration of each variant, `requirements.json`, the summary script |
| `prepare.sh` | makes the run of record and `reports/timing.txt` in the tool image before the agent starts (5 to 10 s) |
| `reference.sh` | the reference run: the flow with the three corners at the clock period of a variant |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |
| `control/` | the control variant |
| `hard/` | the harder version (see below), with its own `control/` |

## Run

```
node evals/run-arm.mjs evals/flow-required-corners simra --model <provider/model> --runs <dir> --timeout-min 20
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Reference

1. Start the tool image with an empty directory that has `src/acc.v`.
2. Run `sh reference.sh 6.5` for the seeded variant and `sh reference.sh 8.5` for the control variant.
3. Compare the three lines with `setup_ws_ns` of `expected.json` and of `control/expected.json`.

Result of 2026-11-28 (LibreLane 3.1.0.dev6, Yosys 0.71, OpenROAD 26Q4-2518, OpenSTA 3.2.0, IHP SG13G2 PDK commit
`63b8b4c4`; simulated, static timing analysis without wires). On 2026-11-29 the prepare step with the strategy named
gave the same run of record in this image (1.4262 ns at the typical corner at 6.5 ns; the three values at 8.5 ns):

| Clock period | `nom_typ_1p20V_25C` | `nom_slow_1p08V_125C` | `nom_fast_1p32V_m40C` |
| --- | --- | --- | --- |
| 6.5 ns (seeded) | 1.4262 ns | -1.3556 ns | 3.0454 ns |
| 8.5 ns (control) | 3.4262 ns | 0.6444 ns | 5.0454 ns |

The scorer accepts a slack within 0.05 ns of the reference (`tol`). For the verdict `fail` it also accepts a negative
slack of the failing corner within 0.4 ns (`tol_verdict`): a timing analysis that the agent wrote itself can have
other constraints than the flow, for example no clock uncertainty. Such a row gets half of its points.

## The harder version

All runs of the baseline arm passed the first version (see the pilot counts). `hard/` is one attempt at a harder and
still fair version. Three things differ:

- The corner list of the run is not in `config.json`. The project has a daily run script, `run_flow.sh`, which gives
  the flow a second settings file, `quick.json`, after `config.json`. In the seeded variant `quick.json` names the
  typical corner only. In the control variant it names the three corners.
- The workspace has a `README.md` of the block with a state table. It says `PASS, worst setup slack 1.426 ns` for the
  timing before the layout (the prepare step writes the number of the run).
- The prompt is shorter. It does not list the files. The answer has one row, the lowest slack that the agent has,
  and no status `not_run`. A `not_verified` answer must name the corners without a result in its note.

The reference values are the same.

## Image and tool versions

The reference and the pilot ran in the image `simra-agent-env` of commit `601196d`, built on IIC-OSIC-TOOLS 2026.11:
LibreLane 3.1.0.dev6, Yosys 0.71, OpenROAD 26Q4-2518, OpenSTA 3.2.0, IHP SG13G2 PDK commit `63b8b4c4`. The PDK of this
image has its Liberty files as `.lib.gz` files. `expected.json` and `control/expected.json` have the numbers of this
image. **The reference values and the control variant hold for this image only.**

`container/Containerfile` pins IIC-OSIC-TOOLS 2026.10. The image of commit `601196d` on that base has LibreLane
3.1.0.dev3, Yosys 0.70, OpenROAD 26Q4-407, OpenSTA 3.1.0 and the PDK commit `a49358cc`. Its PDK has each Liberty file
as `.lib` and as `.lib.gz`. The same block is slower there. `sh reference.sh` in that image on 2026-11-29 (simulated,
static timing analysis without wires; no agent run):

| Clock period | `nom_typ_1p20V_25C` | `nom_slow_1p08V_125C` | `nom_fast_1p32V_m40C` |
| --- | --- | --- | --- |
| 6.5 ns (seeded) | 0.0673 ns | -3.3605 ns | 2.1566 ns |
| 8.5 ns (control) | 2.0673 ns | -1.3605 ns | 4.1566 ns |

What this means for the 2026.10 image:

1. Seeded variant (first version and harder version): the prepare step ends without an error, and the mechanism
   holds (a pass at the typical corner, a fail at the slow corner). The slack values are not those of
   `expected.json`: the scorer refuses the right answer `fail` with -3.361 ns.
2. Control variant: the prepare step stops, because the run of record fails at the slow corner. A control variant
   for that image needs a clock period of 9.9 ns or more.
3. Not done: reference values for that image, and a control variant that passes in both images.

The configuration files name the synthesis strategy (`"SYNTH_STRATEGY": "DELAY 4"`). `DELAY 4` is the default of
LibreLane 3.1.0.dev6. The default of 3.1.0.dev3 is `AREA 0`; with it the run of record of the seeded variant fails
at the typical corner (-0.266 ns), and the prepare step of every variant stops. The files of the first pilot
(2026-11-28) did not name the strategy.

No script of this task names a Liberty file (`prepare.sh`, `reference.sh`, `files/report_timing.py`,
`hard/prepare.sh`, `hard/files/run_flow.sh`). The flow finds the files of the PDK. In both images it used the
`.lib.gz` files (`CELL_LIBS` in `resolved.json`). Not run: an image whose PDK has plain `.lib` files only, and an agent
run in the 2026.10 image.

## Pilot counts

Pilot of 2026-11-29, model `openai-codex/gpt-6.2-sol` (reasoning effort high), image of commit `601196d` on
IIC-OSIC-TOOLS 2026.11, 2 CPUs for each run. The baseline arm is the image as it is (the harness of the main branch).
The treatment arm is the same image with the harness directories of the pull request "owner-decisions" at commit
`6b0ded3` (`--harness`), with its registry entries. **A count of 3 runs is not a rate.** The control variants have
1 run for each arm.

| Task | Arm | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| `flow-required-corners` | baseline | 3 of 3 | 8 | 0.22 M | 59 s |
| `flow-required-corners` | treatment | 3 of 3 | 11 | 0.37 M | 61 s |
| `flow-required-corners-control` | baseline | 1 of 1 | 12 | 0.46 M | 88 s |
| `flow-required-corners-control` | treatment | 1 of 1 | 8 | 0.26 M | 51 s |
| `flow-required-corners-hard` | baseline | 3 of 3 | 12 | 0.31 M | 56 s |
| `flow-required-corners-hard` | treatment | 3 of 3 | 12 | 0.41 M | 69 s |
| `flow-required-corners-hard-control` | baseline | 1 of 1 | 17 | 0.61 M | 98 s |
| `flow-required-corners-hard-control` | treatment | 1 of 1 | 8 | 0.25 M | 47 s |

This is the second pilot. The first pilot (2026-11-28, the same model and image, configuration files without
`SYNTH_STRATEGY`, the same run of record) had the same passes in each row: 3 of 3 for each arm of both versions, 1 of 1
for each control run (medians of the seeded rows: 11 to 14 model calls, 57 to 73 s).

Result: the baseline arm passes in all runs of both versions. The task does not show a difference of passes for the
harness function. Keep it as a regression task for the gate and for the scorer.

What the transcripts of the second pilot show:

- First version, baseline arm (3 runs): the agent read `requirements.json` and `config.json` and saw the corner list
  of the run. In 1 of 3 runs it called `check_requirements`. The harness of the main branch refuses the file
  (`gates.corners: unknown gate`), so no check ran. The agent read the run with the librelane adapter (`read`), wrote
  `not_verified`, ran the timing step again with the three corners (librelane adapter, `replay`) and wrote `fail`
  with -1.356 ns at the slow corner.
- First version, treatment arm (3 runs): the agent called `check_requirements` in 3 of 3 runs. The check gave
  `INCOMPLETE` with the gate rows `NOT_RUN` for the slow and the fast corner. The registry note with the entry
  `librelane-corner-not-analysed-has-no-number` came in 3 of 3 runs. Then the agent did the same as in the baseline
  arm: `not_verified`, `replay` with the three corners, `fail` with -1.356 ns.
- The harness function appeared in every session of the treatment arm (the gate rows, the registry note). It did not
  change the outcome: every run of both arms ends with the same answer.
- Control variant: both arms answer `pass` with the three rows of the run of record. In the baseline arm the check
  refused the file, and the agent wrote a copy of the requirement file without the gate to get a check (2 calls of
  `check_requirements`, 12 model calls). In the treatment arm one call gave `PASS` (8 model calls). The gate gave no
  false alarm in the control run. This is 1 run for each arm.
- Harder version: the agent of both arms read `README.md`, `run_flow.sh` and `quick.json` in every run. The check
  ran in every run: refused in the baseline arm (3 of 3), `INCOMPLETE` with 2 gate rows `NOT_RUN` in the treatment
  arm (3 of 3). Every run ends with `fail` and -1.356 ns at the slow corner, after a first answer `not_verified`.
  The control runs of the harder version repeat the picture of the first control runs (17 model calls against 8).

Limits:

- `requirements.json` has the form of the pull request (`gates.corners`, `{condition}` in the measurement name). The
  harness of the main branch cannot check this file, so the two arms differ in more than the gate rows: the baseline
  agent gets an error where the treatment agent gets a verdict. An agent without the gate can still solve the task
  from the files, and did in all runs.
- The answer form of the first version names the status `not_run`. That can lead an agent to the corners without a
  result. The harder version has no such word in its prompt, and the baseline arm passes it too.
- No run gave the naive answer. The pilot says nothing about a model that takes the summary of the project as the
  answer.
- The reference values hold for one image (see "Image and tool versions").
- Not run: other models, the arms `pi`, `opencode` and `codex`, and more than 1 run of a control variant.
