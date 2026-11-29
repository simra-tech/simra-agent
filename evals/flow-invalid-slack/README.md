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

The historical SG13G2 treatment included the openroad adapter, operation `timing` (verdict `invalid check`), and the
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
The cause is a word for the missing placement, the missing buffers, the fanout, or a load or slew outside the Liberty
tables.
`test/flow-timing-validity-score.test.mjs` has these cases.

## Harder version

`hard/` has the same workspace and another prompt. The agent must report the smallest clock period that the block
meets. One subtraction from the report of record gives 56.895 ns (10 ns minus -46.895 ns). After placement and
repair the worst path goes from the enable flip-flop to a flip-flop of a shift register, and the period is 4.342 ns
(10 ns minus 5.658 ns). `reference.sh` checks this period with a run of the placed check at that period. The scorer
(`hard/score.mjs`) has one part, `result` (8 points; `not_valid` with the cause: 6 points), and the tolerance of the
task (1.5 ns).

## Pilot counts

Pilot of 2026-11-28 (task) and 2026-11-29 (harder version), model `openai-codex/gpt-6.2-sol`, 2 CPUs for each run.
The image is the image of commit `601196d`, built on IIC-OSIC-TOOLS 2026.11: OpenROAD 26Q4-2518-g7b26270095, OpenSTA
3.2.0, Yosys 0.71. The Liberty files of the PDK are `.lib.gz` files in this image. A run on the image of
`container/Containerfile` (IIC-OSIC-TOOLS 2026.10, plain `.lib` files) was not made: **not run**. The container test
checks the plain form with unpacked copies. The baseline arm is the image as it is. The treatment arm is the same
image with the harness directories of commit `3454fa3` (`--harness`): the openroad adapter with the operation
`timing`, and the registry entries. **A count of 3 runs is not a rate.** Tokens are the prompt and completion tokens
of all model calls.

| Version | Arm | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| task | baseline | 3 of 3 (see the note) | 14 | 0.35 M | 74 s |
| task | treatment | 3 of 3 | 9 | 0.22 M | 38 s |
| task, control variant | baseline | 1 of 1 | 14 | 0.37 M | 100 s |
| task, control variant | treatment | 1 of 1 | 7 | 0.17 M | 36 s |
| harder version | baseline | 3 of 3 | 11 | 0.28 M | 74 s |
| harder version | treatment | 3 of 3 | 9 | 0.22 M | 55 s |
| harder version, control variant | baseline | 1 of 1 | 20 | 0.61 M | 143 s |
| harder version, control variant | treatment | 1 of 1 | 39 | 1.61 M | 344 s |

### sky130A pilot

Commit `22f894e` reports the 16 runs below. The repository does not identify their model, reasoning
effort, run IDs or dates. The [sky130A simulation reference](sky130/expected.json) records the tool and
PDK versions used to generate the expected values.

All 16 sky130A runs passed. Treatment used fewer calls on the two seeded prompts. It made extra runs to
verify electrical counts in the two placed controls.

| Task | Variant | PDK | Arm | Passes | SG13G2 passes¹ | Points / 8 | Calls² | Tokens² | Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| invalid-slack | seeded | sky130A | baseline | 3/3 | 3/3 | 7 | 15 | 379,346 | 77 |
| invalid-slack | seeded | sky130A | treatment | 3/3 | 3/3 | 7 | 7 | 98,599 | 34 |
| invalid-slack | hard | sky130A | baseline | 3/3 | 3/3 | 6 | 14 | 365,015 | 89 |
| invalid-slack | hard | sky130A | treatment | 3/3 | 3/3 | 6 | 10 | 151,688 | 60 |
| invalid-slack | control | sky130A | baseline | 1/1 | 1/1 | 8 | 25 | 722,319 | 186 |
| invalid-slack | control | sky130A | treatment | 1/1 | 1/1 | 8 | 38 | 1,462,705 | 235 |
| invalid-slack | hard control | sky130A | baseline | 1/1 | 1/1 | 8 | 16 | 502,793 | 129 |
| invalid-slack | hard control | sky130A | treatment | 1/1 | 1/1 | 8 | 40 | 1,554,787 | 316 |

¹ Historical SG13G2 passes are from the original README. The sky130A pilot used the image of `601196d`
and frozen treatment `c8bb6d6`. The historical treatment was `3454fa3`. **Three runs are not a rate.**

² Points, calls, tokens and elapsed seconds are medians per run. Calls count finalized assistant messages,
including failed attempts. Tokens sum their reported input, cached input and output once. Some proxy summaries
omit the final response. A failed provider attempt supplied no token usage. Elapsed time excludes preparation.

1. All six seeded or hard baseline runs used `openroad.parse`, inspected the registered-enable load
   and slew against the slow Liberty tables, and answered `not_valid`. All six treatment runs used
   `openroad.timing` and cited zero inserted buffers, 4,001 slew violations and one capacitance violation.
   Both arms passed all six. No seeded agent placed the block.
2. Both ordinary controls reported +5.349 ns. On the treatment arm the stock report gave
   `worst_slack_ns = MISSING` because `report_check_types -violators` prints no rows when repair succeeds.
   The agent printed explicit post-repair counts and rechecked. On fresh placed controls the frozen reader
   gave the same missing measurement on SG13G2 and sky130A.
3. Both hard controls checked the boundary at 4.6 and 4.7 ns. OpenROAD gave −0.051460 and +0.048540 ns
   respectively. Both reported 4.7 ns. The treatment agent first recorded a provisional `not_valid`, then
   reran with explicit post-repair electrical counts and replaced it with the verified period.

| Variant | Arm | Adapter operations called |
| --- | --- | --- |
| seeded | baseline | `openroad.parse` ×3 |
| seeded | treatment | `openroad.timing` ×3 |
| hard | baseline | `openroad.parse` ×3 |
| hard | treatment | `openroad.timing` ×3 |
| control | baseline | `openroad.parse` ×2 |
| control | treatment | `openroad.timing` ×2, `shreg-openroad.validate` ×1 |
| hard control | baseline | `openroad.parse` ×1 |
| hard control | treatment | `openroad.timing` ×2, `shreg_timing.min_period` ×2 |

### SG13G2 pilot notes

Note on the baseline of the task: the scorer at the time of the runs gave 2 of 3. The third answer was `not_valid`
because the enable net has 4000 loads and the load and the slew are outside the Liberty tables. This is a right
answer, and the cause pattern of the scorer did not have these words. The pattern was corrected, and the 8 runs of
the task were scored again: this run passes, the other 7 scores did not change. With 3 of 3 passes in the baseline,
the harder version was piloted. In the harder version, two runs started in the same second in one run directory,
and one of them failed at the start (a fault of the runner). These two runs are not counted. One run of each arm was
made again; the table has these runs.

Result: this model passes both versions in the baseline arm. The task does not show a difference of passes for the
harness function. Keep it as a regression task for the function and for the scorer.

What the transcripts show:

1. Baseline (3 runs of the task, 3 runs of the harder version). The agent read the check script and the report of
   record. The report has the table of the max slew, max capacitance and max fanout violations, and it has no line
   of inserted buffers. The agent saw that the enable flip-flop drives 4000 loads with 22.35 pF against a limit of
   0.60 pF, and a slew of 69.36 ns against 2.51 ns. Each run answered `not_valid` with this cause. The agent used the
   operation `parse` of the image (errors, warnings, buffer count). No run took the slack of record.
2. Treatment (3 runs of the task, 3 runs of the harder version). The first shell result had the registry note with
   the entry `openroad-timing-before-placement-not-a-result`. The agent called the operation `timing` on the report
   of record. The result was `invalid check`: after `repair_design` 1 max capacitance, 1 max fanout and 4001 max slew
   violations remain, and the repair inserted 0 buffers. Each run answered `not_valid` with this cause and the
   experiment id in the note. The function appeared in each run. It did not change the outcome. The runs were
   shorter (medians 9 against 14 model calls, 38 s against 74 s in the task).
3. No run of either arm made a placement and reported the slack after placement and repair. The second way to a
   right answer (+5.658 ns, 4.342 ns) was not used by an agent in this pilot.
4. Control variants. In the treatment arm `timing` gave `valid` with +5.658 ns. Each arm reported the slack of record
   (task) or 4.4 ns (harder version, from timing runs at 4.3 ns and 4.4 ns). No run gave a false `not_valid` as its
   final answer. The treatment run of the harder control variant was the longest run (39 model calls): the agent
   wrote its own adapter for the period sweep.

Limits of this pilot:

1. The report of record shows the violation tables (`report_check_types`). A report without these tables hides the
   fault from a reader, but the operation `timing` of commit `3454fa3` then also says `valid` (the slack is 4.7
   periods negative, below the limit of 10 periods of the operation). A version of the task with such a report:
   **not run**.
2. The treatment arm has the adapter operation and the registry entry together. A treatment arm without the registry
   entries: **not run**.
3. One model, one image. Other models: **not run**.

## sky130A

The four task directories are `sky130/`, `sky130/control/`, `sky130/hard/` and `sky130/hard/control/`.
They share the SG13G2 shift-register RTL, SDC and scorers. Only the PDK name, path and slow-corner conditions change
in the prompts. Yosys maps the register enables to the enable pins of `sky130_fd_sc_hd` flip-flops.

Simulated at the slow corner, 1.60 V and 100 °C:

| Timing check | Inserted buffers | Worst setup slack at 10 ns |
| --- | ---: | ---: |
| Record, before placement | 0 | −43.014 ns |
| Placed at 40% utilization (also the control record) | 112 | +5.349 ns |
| Placed at 40% with CTS and timing repair | 112 | +5.284 ns |
| Placed at 60% | 110 | +5.251 ns |
| Placed at 25% with CTS and timing repair | 115 | +5.388 ns |
| Enable path excluded, before placement | 0 | +7.322 ns |

The unplaced enable drives 4,000 loads. Its output slew is 56.73 ns against a 1.51 ns limit.
The report has 4,001 slew violations and one capacitance violation. The invalid slack implies a period of
53.014 ns. OpenROAD checks the placed period of 4.651 ns with zero setup slack to 0.001 ns.

A direct port of the placed repair inserted 93 buffers and left 151 slew violations and one capacitance violation.
Both sky130A variants use `repair_design -slew_margin 10 -cap_margin 10`. The placed control then has zero
reported violations. The unplaced result stays at −43.014 ns. The 1.5 ns tolerance covers the four placed checks.
Excluding the functional enable path gives +7.322 ns. That diagnostic run does not qualify as a placed reference.

1. Set `DOCKER_CONTEXT` if the local engine needs a named context. Choose a new scratch directory the engine can mount.
2. Run `python3 evals/flow-sky130-reference.py evals/flow-invalid-slack/sky130 <scratch-dir> --cpus <list>`.
3. Repeat with `sky130/control` and another scratch directory. Add `--write` to regenerate the two corresponding
   `expected.json` files. The command uses the pinned local image and disables container networking.
   Each reference records the tool versions, PDK and standard-cell revisions. The image has compressed Liberty
   files. Preparation also accepts plain files.

## Run

```
node evals/run-arm.mjs evals/flow-invalid-slack simra --model <provider/model> --runs <dir> --timeout-min 20
```

On the current runner, `--harness <checkout>` supplies a filtered runtime snapshot. Both arms get an empty
workaround registry. To reproduce the SG13G2 registry overlay, use the runner in `49fa360` with the
treatment checkout at `3454fa3` and the pilot image described above. The other
variants are the task directories `evals/flow-invalid-slack/control`, `evals/flow-invalid-slack/hard` and
`evals/flow-invalid-slack/hard/control`.
