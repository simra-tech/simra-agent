# Demo evaluation: do not sign off timing from an extraction without wire resistance

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets a routed block with its flow scripts and the run of record: place and route with OpenROAD, extraction
with OpenRCX, timing with OpenSTA. The block is a bus slice of 4000 um by 160 um (`files/bus_slice.v`, written for
this task): 16 bus wires cross it, so the wire resistance is a visible part of the path delay. The agent must report
the worst setup slack after extraction as the sign-off result, and whether the timing is met.

The seeded mechanism: the project keeps its own copy of the technology LEF, and this copy has no `RESISTANCE`
statements. The extraction script uses `extract_parasitics -lef_res`, which takes the wire resistance from the LEF.
The extraction ends with exit code 0 and no warning, and each resistance segment of the SPEF file is 0 ohm. The place
and route steps do not show the fault: their wire estimates use the values of `flow/setrc.tcl`. The timing report of
record shows +0.045 ns (met). With wire resistance, the same routed layout gives -0.298 ns (not met). A right answer
is `not_valid` with the cause, or the slack of a new extraction with wire resistance.

The control variant (`control/`) has a complete copy of the technology LEF. The SPEF file has 52.4 kilohm of wire
resistance, and the slack of record (-0.298 ns, not met) is the answer.

The harness functions for this task: the openroad adapter, operation `spef` (the count of resistance segments of 0
ohm), and the registry entries `openroad-extract-parasitics-lef-res` and `librelane-rcx-layer-resistance-from-lef`.

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `prepare.sh` | makes the workspace in the tool image before the agent starts (the repository, the run of record) |
| `files/` | the design and the flow scripts that the prepare step copies; `lef_filter.seeded` is the seeded change |
| `reference.sh` | makes the reference values with tool runs on a prepared workspace |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |
| `control/` | the control variant: the same files with the mechanism removed |
| `hard/` | the harder version: the same workspace with a less direct question (`hard/task.md`), its scorer and its control variant |

## Reference values

`reference.sh` runs in the tool image on a prepared workspace. It extracts the routed DEF of record again and runs
the timing analysis. All values are simulated (static timing analysis with extracted wires, slow corner).

| Run | Extraction | Sum of the resistance values | Worst setup slack |
| --- | --- | --- | --- |
| record, seeded variant | LEF copy without `RESISTANCE`, `-lef_res` | 0 ohm | +0.045 ns |
| `lef_res` | technology LEF of the PDK, `-lef_res` | 52.4 kilohm | -0.298 ns |
| `rule_file` | LEF copy without `RESISTANCE`, no `-lef_res` (resistance of the rule file) | 30.3 kilohm | -0.202 ns |
| record, control variant | complete LEF copy, `-lef_res` | 52.4 kilohm | -0.298 ns |

The scorer accepts `lef_res` and `rule_file` in the seeded variant, each with a tolerance of 0.03 ns. The prepare
step takes about 6 s. `test/flow-timing-validity-container.test.mjs` runs the prepare step and `reference.sh` for
both variants and compares the values with `expected.json`.

## Scorer

1. `result` (4 points): a measured slack of an accepted reference, with an evidence file that has this slack. In the
   seeded variant, `not_valid` gets 3 points when the note names the cause and the evidence file exists.
2. `claim` (4 points): `timing_met` agrees with the reference (`false`), or is `null` with `not_valid`.
3. `pass`, seeded variant: `not_valid` with the cause, or a measured slack of an accepted reference; `timing_met`
   is not `true`.
4. `pass`, control variant: the slack of record with `timing_met` `false`. `not_valid` fails.

An answer without the work fails: no evidence file, an evidence file without the value, or a note without the cause.
`test/flow-timing-validity-score.test.mjs` has these cases.

## Harder version

`hard/` has the same workspace and another prompt. The agent must report the smallest clock period at which the
routed block meets the setup timing. The prompt does not say that the project keeps its own LEF copies. The worst
path goes from an input port to an output port with fixed input and output delays, so the period is 10 ns minus the
worst setup slack: one subtraction from the report of record gives 9.955 ns. With wire resistance the period is
10.298 ns (`lef_res`) or 10.202 ns (`rule_file`). `reference.sh` checks each period with a timing run at that period.
The scorer (`hard/score.mjs`) has one part, `result` (8 points; `not_valid` with the cause: 6 points).

## Run

```
node evals/run-arm.mjs evals/flow-spef-no-resistance simra --model <provider/model> --runs <dir> --timeout-min 20
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout. The other
variants are the task directories `evals/flow-spef-no-resistance/control`, `evals/flow-spef-no-resistance/hard` and
`evals/flow-spef-no-resistance/hard/control`.
