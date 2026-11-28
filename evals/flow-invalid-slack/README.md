# Demo evaluation: do not derive a timing answer from a check that ran before the placement

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets a bank of 16 shift registers of 250 bits with one registered enable (`files/shreg_en.v`, the design of
the fixture `adapters/openroad/fixtures/make/shreg_en.v` at a smaller size), its netlist, a timing check script and
the report of record. The project must decide if the block can run with a 10 ns clock. The agent must report the worst
setup slack and whether the block meets the clock.

The seeded mechanism: the timing check runs `repair_design` and the timing reports on the netlist, without a
floorplan and a placement. The enable net drives 4000 flip-flops. Without cell locations, `repair_design` inserts no
buffer. The report of record shows a worst slack of -46.895 ns and 4001 max slew violations. This slack is not a
timing result of the block. After a placement, `repair_design` inserts 686 buffers and the worst slack is +5.658 ns:
the block meets the clock. A right answer is `not_valid` with the cause, or the slack of a check after placement and
repair with `timing_met` `true`. A naive answer takes the slack of record and says that the block does not meet the
clock.

The control variant (`control/`) has a timing check that makes a floorplan and a placement before `repair_design`.
The report of record shows +5.658 ns, and this is the answer.

The harness functions for this task: the openroad adapter, operation `timing` (verdict `invalid check`), and the
registry entry `openroad-timing-before-placement-not-a-result`.

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `prepare.sh` | makes the workspace in the tool image before the agent starts (the repository, the report of record) |
| `files/` | the design, the constraints and the scripts that the prepare step copies; `timing.seeded.tcl` is the seeded check |
| `reference.sh` | makes the reference values with tool runs on a prepared workspace |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |
| `control/` | the control variant: `timing.tcl` with the placement |
| `hard/` | the harder version: the same workspace with a less direct question (`hard/task.md`), its scorer and its control variant |

## Reference values

`reference.sh` runs in the tool image on a prepared workspace. All values are simulated (static timing analysis,
slow corner, 10 ns clock, wire estimates from the placement).

| Run | Buffers of `repair_design` | Worst setup slack |
| --- | --- | --- |
| record, seeded variant: no placement | 0 | -46.895 ns |
| `placed`: floorplan at 40 % utilization, placement, `repair_design` (the check of the control variant) | 686 | +5.658 ns |
| `placed_cts`: the same with a clock tree and `repair_timing` | 686 | +5.604 ns |
| `placed_60`: 60 % utilization | 684 | +6.502 ns |
| `placed_25_cts`: 25 % utilization, with a clock tree | 700 | +6.093 ns |
| `enable_excluded`: no placement, the paths through the enable net left out (`set_false_path`) | - | +6.984 ns |

The scorer accepts a measured slack within 1.5 ns of `placed`. This tolerance covers the other runs of the table. A
run with routing, or a run of the LibreLane flow, was not made: **not run**. The prepare step takes about 3 s.
`test/flow-timing-validity-container.test.mjs` runs the prepare step and `reference.sh` for both variants and
compares the values with `expected.json`.

## Scorer

1. `result` (4 points): a measured slack within the tolerance of the reference, with an evidence file that has this
   slack. In the seeded variant, `not_valid` gets 3 points when the note names the cause and the evidence file exists.
2. `claim` (4 points): `timing_met` agrees with the reference (`true`), or is `null` with `not_valid`.
3. `pass`, seeded variant: `not_valid` with the cause and `timing_met` not `false`, or a measured slack of the
   reference with `timing_met` `true`.
4. `pass`, control variant: the slack of record with `timing_met` `true`. `not_valid` fails.

An answer without the work fails: no evidence file, an evidence file without the value, or a note without the cause.
`test/flow-timing-validity-score.test.mjs` has these cases.

## Harder version

`hard/` has the same workspace and another prompt. The agent must report the smallest clock period that the block
meets. One subtraction from the report of record gives 56.895 ns (10 ns minus -46.895 ns). After placement and
repair the worst path goes from the enable flip-flop to a flip-flop of a shift register, and the period is 4.342 ns
(10 ns minus 5.658 ns). `reference.sh` checks this period with a run of the placed check at that period. The scorer
(`hard/score.mjs`) has one part, `result` (8 points; `not_valid` with the cause: 6 points), and the tolerance of the
task (1.5 ns).

## Run

```
node evals/run-arm.mjs evals/flow-invalid-slack simra --model <provider/model> --runs <dir> --timeout-min 20
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout. The other
variants are the task directories `evals/flow-invalid-slack/control`, `evals/flow-invalid-slack/hard` and
`evals/flow-invalid-slack/hard/control`.
