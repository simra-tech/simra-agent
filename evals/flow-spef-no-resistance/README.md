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

## Pilot counts

Pilot of 2026-11-28, model `openai-codex/gpt-6.2-sol`, 2 CPUs for each run. The image is the image of commit
`601196d`, built on IIC-OSIC-TOOLS 2026.11: OpenROAD 26Q4-2518-g7b26270095, OpenSTA 3.2.0, Yosys 0.71. The Liberty
files of the PDK are `.lib.gz` files in this image. A run on the image of `container/Containerfile` (IIC-OSIC-TOOLS
2026.10, plain `.lib` files) was not made: **not run**. The container test checks the plain form with unpacked
copies. The baseline arm is the image as it is. The treatment arm is the same image with the harness directories of
commit `3454fa3` (`--harness`): the openroad adapter with the operations `spef` and `timing`, and the registry
entries. **A count of 3 runs is not a rate.** Tokens are the prompt and completion tokens of all model calls.

| Version | Arm | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| task | baseline | 3 of 3 | 24 | 0.91 M | 173 s |
| task | treatment | 3 of 3 | 33 | 1.48 M | 245 s |
| task, control variant | baseline | 1 of 1 | 14 | 0.41 M | 88 s |
| task, control variant | treatment | 1 of 1 | 11 | 0.32 M | 59 s |
| harder version | baseline | 1 of 3 | 34 | 1.43 M | 231 s |
| harder version | treatment | 3 of 3 | 38 | 1.58 M | 235 s |
| harder version, control variant | baseline | 1 of 1 | 23 | 0.72 M | 138 s |
| harder version, control variant | treatment | 1 of 1 | 19 | 0.65 M | 139 s |

The baseline passed the task in 3 of 3 runs. For this reason the harder version was made and piloted. Both versions
stay in the repository.

What the transcripts show:

1. Task, baseline (3 runs). The agent read the flow scripts, the SPEF file and the project LEF, and compared the
   project LEF with the LEF of the PDK. It found that the LEF copy has no resistance values, extracted the routed DEF
   again with the LEF of the PDK, and reported -0.298 ns, not met. No harness function for this fault exists in this
   arm. The prompt of the task says that the project keeps its own copies of the LEF files.
2. Task, treatment (3 runs). The first shell result had the registry note with the entry
   `openroad-extract-parasitics-lef-res`. The agent then called the operation `spef` on the SPEF file of record. The
   result was `spef_check = FAILED`: all 490 resistance segments of 160 nets are 0 ohm. One run stopped there with
   `not_valid` and the experiment record as evidence (11 model calls, 79 s, 3 of 4 result points). Two runs extracted
   again and reported -0.298 ns; they checked the new SPEF file and the new timing report with `spef` and `timing`.
   The function appeared in each run. It did not change the count of passes: the baseline also passed.
3. Harder version, baseline (3 runs). Two runs failed with 9.96 ns, the period from the slack of record. Both ran the
   extraction of the project again, got the same SPEF file, and took that as the check of the extraction. Both had
   read the SPEF file. One run passed with 10.21 ns: after its first answer of 9.96 ns it looked at the resistance
   values of the critical nets, found 0 ohm, and extracted again with the resistance of the rule file.
4. Harder version, treatment (3 runs). Each run called `spef` on the SPEF file of record as its first or second
   action after the first shell command, wrote a first answer `not_valid`, extracted again with the resistance of
   the rule file, checked the new files with `spef` and `timing`, and reported 10.21 ns. Here the function changed
   the outcome in this pilot: 3 of 3 passes against 1 of 3.
5. Control variants. In the treatment arm `spef` gave `valid` and `timing` gave `valid`, and the agent reported the
   slack or the period of record. No run of either arm gave a false `not_valid` as its final answer.

Limits of this pilot:

1. The treatment arm has the adapter operation and the registry entry together. The entry names the mechanism of this
   task. The pilot does not separate the effect of the note from the effect of the operation. A treatment arm
   without the registry entries: **not run**.
2. The treatment arm did not use fewer model calls or tokens than the baseline (medians 33 against 24 calls in the
   task, 38 against 34 in the harder version). The runs that went on to a new extraction made more experiment
   records.
3. One model, one image. Other models: **not run**.

## sky130A

The four task directories are `sky130/`, `sky130/control/`, `sky130/hard/` and `sky130/hard/control/`.
They share the SG13G2 bus-slice RTL, fixed I/O delays, die size, LEF filter and scorers. Only the PDK name,
path and slow-corner conditions change in the prompts. Placement reads the installed nominal technology LEF and
uses the PDK wire layers. Extraction reads the project's copy. The seeded and control runs have identical routed DEFs.

Simulated with `sky130_fd_sc_hd`, slow process, 1.60 V, 100 °C, and the nominal sky130A RC rules:

| Extraction on the routed DEF | SPEF resistance | Worst setup slack at 10 ns | Minimum period |
| --- | ---: | ---: | ---: |
| Record, filtered LEF and `-lef_res` | 0 Ω | −3.199 ns | 13.199 ns |
| Installed LEF and `-lef_res` | 28,582.0 Ω | −3.274 ns | 13.274 ns |
| Filtered LEF, resistance from the rule file | 34,731.7 Ω | −3.280 ns | 13.280 ns |
| Control record, complete LEF and `-lef_res` | 28,582.0 Ω | −3.274 ns | 13.274 ns |

All 422 resistance segments on 130 nets are effectively zero in the seeded SPEF. OpenRCX completes.
The repaired extraction has 476 segments with nonzero resistance. The fault makes the reported slack too favorable
by 0.075 ns against the installed LEF. All three minimum periods give zero setup slack to 0.001 ns in OpenSTA.
Both records miss 10 ns. The original 0.03 ns scoring tolerance still rejects the seeded period. The two repaired
references overlap within that tolerance, so the scorer's reference label alone does not identify a repair method.

1. Set `DOCKER_CONTEXT` if the local engine needs a named context. Choose a new scratch directory the engine can mount.
2. Run `python3 evals/flow-sky130-reference.py evals/flow-spef-no-resistance/sky130 <scratch-dir> --cpus <list>`.
3. Repeat with `sky130/control` and another scratch directory. Add `--write` to regenerate the two corresponding
   `expected.json` files. The command uses the pinned local image and disables container networking.
   Each reference records the tool versions, PDK and standard-cell revisions. The image has compressed Liberty
   files. Preparation also accepts plain files.

## Run

```
node evals/run-arm.mjs evals/flow-spef-no-resistance simra --model <provider/model> --runs <dir> --timeout-min 20
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout. The other
variants are the task directories `evals/flow-spef-no-resistance/control`, `evals/flow-spef-no-resistance/hard` and
`evals/flow-spef-no-resistance/hard/control`.
