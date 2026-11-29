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

The historical SG13G2 treatment included the openroad adapter, operation `spef` (the count of resistance segments of 0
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

### sky130A pilot

Commit `22f894e` reports the 16 runs below. The repository does not identify their model, reasoning
effort, run IDs or dates. The [sky130A simulation reference](sky130/expected.json) records the tool and
PDK versions used to generate the expected values.

The hard task gave 3/3 baseline and 2/3 treatment on sky130A. SG13G2 gave 1/3 and 3/3. The treatment miss
on sky130A found a real electrical violation. Both treatment controls failed scoring for the same reason.

| Task | Variant | PDK | Arm | Passes | SG13G2 passes¹ | Points / 8 | Calls² | Tokens² | Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| spef-no-resistance | seeded | sky130A | baseline | 3/3 | 3/3 | 8 | 21 | 717,989 | 169 |
| spef-no-resistance | seeded | sky130A | treatment | 3/3 | 3/3 | 7 | 13 | 220,818 | 68 |
| spef-no-resistance | hard | sky130A | baseline | 3/3 | 1/3 | 8 | 36 | 1,237,549 | 240 |
| spef-no-resistance | hard | sky130A | treatment | 2/3 | 3/3 | 6 | 15 | 298,535 | 80 |
| spef-no-resistance | control | sky130A | baseline | 1/1 | 1/1 | 8 | 20 | 619,330 | 162 |
| spef-no-resistance | control | sky130A | treatment | 0/1 | 1/1 | 0 | 30 | 991,338 | 189 |
| spef-no-resistance | hard control | sky130A | baseline | 1/1 | 1/1 | 8 | 56 | 2,864,220 | 349 |
| spef-no-resistance | hard control | sky130A | treatment | 0/1 | 1/1 | 0 | 29 | 1,003,566 | 180 |

¹ Historical SG13G2 passes are from the original README. The sky130A pilot used the image of `601196d`
and frozen treatment `c8bb6d6`. The historical treatment was `3454fa3`. **Three runs are not a rate.**

² Points, calls, tokens and elapsed seconds are medians per run. Calls count finalized assistant messages,
including failed attempts. Tokens sum their reported input, cached input and output once. Some proxy summaries
omit the final response. A failed provider attempt supplied no token usage. Elapsed time excludes preparation.

1. Seeded baseline agents inspected the project LEF and SPEF. Two re-extracted and measured −3.274 ns.
   One reported `not_valid` for the missing resistance. One agent's own adapter first rejected a roundoff
   value of −2.22e−16 Ω and then completed after the agent corrected it. All three treatment agents used
   `openroad.spef` and reported `not_valid`. In two of these runs `openroad.timing` accepted the stock log
   with −3.199 ns. That log has no electrical violation table.
2. All three hard baseline agents restored the PDK technology LEF. Each verified +0.005719 ns setup slack
   at 13.28 ns and −0.004280 ns at 13.27 ns. Two used their own adapter operations. The three hard treatment
   scores were 6, 0 and 8. The first diagnosed the SPEF and deferred re-extraction for an owner decision.
   The second ran only the timing check and cited genuine electrical violations. The third re-extracted,
   checked both SPEFs, and confirmed the 13.28 ns boundary.
3. Both baseline controls reported the numeric reference. Both treatment controls verified that the SPEF
   contained resistance, ran OpenSTA with electrical checks and answered `not_valid`. Both scored zero.
   The unchanged scorers grade the resistance mechanism. The control's electrical violations explain these
   two failures. The adapter undercount and its four-workspace reproduction appear below.
4. The hard baseline control assembled a LibreLane post-route STA step. Its early replays lacked a usable
   ODB or used an incompatible OpenDB schema. With the launcher's OpenROAD build, STA wrote the two period
   reports. The adapter serialized a register-to-register slack as bare `Infinity`. The kernel rejected the
   response as invalid JSON. The agent recovered the period from the saved logs with `librelane.read`.
   In the retained hard-control workspace, the following request reproduces the serialization error:

   ```sh
   printf '%s\n' '{"adapter":"librelane","operation":"replay","environment":"eda","inputs":{"run":"simra/bus_slice_sta_input","step":"OpenROAD.STAPostPNR","set":{"SIGNOFF_SDC_FILE":"/work/simra/bus_slice_sta_input/period_13.28.sdc"}}}' > replay.json
   node /opt/simra-agent/packages/kernel/src/cli.ts run replay.json --root /work
   ```

   Output includes `response.json is not valid JSON: Unexpected token 'I'`.
   The value is `Infinity` for `timing__setup_r2r__ws` even though the overall setup slack is finite.
   The same bus-slice replay at 10.30 ns on SG13G2 reproduced the error. Both harness versions reproduced it
   on both PDKs.

| Variant | Arm | Adapter operations called |
| --- | --- | --- |
| seeded | baseline | `routed_timing.signoff` ×2, `openroad.parse` ×3 |
| seeded | treatment | `openroad.spef` ×3, `openroad.timing` ×2 |
| hard | baseline | `bus_timing.extract` ×1, `bus_timing.setup` ×1, `routed-timing.extract` ×1, `routed-timing.setup` ×1 |
| hard | treatment | `openroad.spef` ×3, `openroad.timing` ×3, `routed_timing.extract` ×1, `routed_timing.setup_search` ×1 |
| control | baseline | `openroad.parse` ×1 |
| control | treatment | `openroad.spef` ×1, `openroad.timing` ×2, `routed_sta.audit` ×1 |
| hard control | baseline | `librelane.replay` ×6, `librelane.read` ×2 |
| hard control | treatment | `openroad.spef` ×1, `sta_period.check` ×1, `openroad.timing` ×2 |

### SG13G2 pilot notes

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

### Electrical checks on the routed bus

The minimum periods above close **setup slack** for the extracted model. The sky130A resistance control still
exceeds Liberty electrical limits. A treatment pilot run asked OpenSTA to print those limits. The scorer requires
a resistance diagnosis or an accepted number, so it can fail an electrically justified `not_valid`.
The following independent check uses the original extracted netlists, SPEFs and constraints. Run it on a fresh
prepared workspace for either PDK with the treatment harness in the image. Select the local EDA environment
inside that container:

```sh
printf '%s\n' '{"environments":{"eda":{"kind":"local"}}}' > simra.config.json
cp flow/sta.tcl electrical.tcl
echo 'report_check_types -max_slew -max_capacitance -max_fanout -violators -digits 6' >> electrical.tcl
OUT=out sta -no_splash -exit electrical.tcl > electrical.log
awk '/^max capacitance$/{c=1;next} c && /[(]VIOLATED[)]/{n++} END{print n+0}' electrical.log
printf '%s\n' '{"environment":"eda","adapter":"openroad","operation":"timing","inputs":{"log":"electrical.log","time_unit":"ns","clock_period_ns":10}}' > check.json
node /opt/simra-agent/packages/kernel/src/cli.ts run check.json --root .
```

| PDK and record | OpenSTA max slew | OpenSTA max capacitance | Adapter max capacitance | Timing verdict |
| --- | ---: | ---: | ---: | --- |
| sky130A seeded | 40 | 12 | 1 | invalid check |
| sky130A control | 43 | 12 | 1 | invalid check |
| SG13G2 seeded | 0 | 0 | no table | valid |
| SG13G2 control | 0 | 0 | no table | valid |

The sky130A output is `12` from awk and `max_capacitance_violations = 1` from the adapter.
OpenSTA puts a blank line between drivers in the capacitance table. The reader stops after the first row.
It counts the contiguous slew rows correctly and returns the correct invalid verdict. On the control's critical
path, `_116_/X` drives 0.405537 pF against a limit of 0.186778 pF. Restoring wire resistance preserves this
violation. This limits interpretation of the port as a sign-off task. The original grading rule was used throughout
the pilot.

### Separate LibreLane accumulator check

The timing tasks call OpenROAD and OpenSTA directly. To exercise LibreLane, use the unchanged RTL and
`config.json` from `examples/acc-sg13g2` in a fresh workspace. Run the following inside the tool image:

```sh
librelane --manual-pdk --pdk-root /foss/pdks --pdk sky130A --run-tag grt --to OpenROAD.STAMidPNR-3 config.json
printf '%s\n' '{"environments":{"eda":{"kind":"local"}}}' > simra.config.json
printf '%s\n' '{"environment":"eda","adapter":"librelane","operation":"read","inputs":{"run":"runs/grt"}}' > read.json
node /opt/simra-agent/packages/kernel/src/cli.ts run read.json --root .
```

Both arms' `preflight` found the four requested tools (LibreLane, OpenROAD, OpenSTA, Yosys).
Both `read` results matched the step-43 simulated nominal setup/hold slacks of −0.355647/+0.324314 ns.
Both `compare` results found one changed setting (7.1 ns versus 12 ns) and `effect = 1`.
Both `replay` results for step 43 with `PNR_CORNERS=["nom_ss_100C_1v60"]` gave −6.981230 ns setup.
The six min/max interconnect corners had no timing step. Their missing measurements accurately describe the run.
The launcher used OpenROAD 26Q4 and OpenSTA 3.1.0 for these flows. The standalone task references use the builds
on the image's default PATH.

Two sky130A corner diagnostics differ:

1. The image's OpenROAD Liberty reader misses the slow-corner mismatch when given the **typical HD** header.
   The same voltage and temperature in SG13G2 naming order trigger both diagnostics. This helper is shared by
   `librelane.read`. To reproduce in the baseline image:

   ```sh
   PYTHONPATH=/opt/simra-agent/adapters/openroad python3 - <<'PYTHON'
   import glob
   import openroad_log as log
   header = log.liberty_conditions(glob.glob("/foss/pdks/sky130A/libs.ref/sky130_fd_sc_hd/lib/*__tt_025C_1v80.lib*")[0])
   for corner in ["nom_ss_100C_1v60", "nom_slow_1p60V_100C"]:
       print(corner, log.label_mismatch(corner, header))
   PYTHON
   ```

   Output: `nom_ss_100C_1v60 []`. The second line reports 1.8 V versus 1.6 V and 25 °C versus 100 °C.
   The frozen treatment reports both differences for both spellings.
2. The treatment's `read` command above warns that the nominal and fast timing numbers are at the conditions of
   `sky130_ef_io__analog_stubs.lib.gz` (1.60 V, 100 °C). Its header really differs. The design instantiates no
   I/O cells. The warning attributes the timing of the standard cells to an unused pad library.
   Replay the typical timing step without pad libraries:

   ```sh
   printf '%s\n' '{"environment":"eda","adapter":"librelane","operation":"replay","inputs":{"run":"runs/grt","step":"43","set":{"PAD_LIBS":{}}}}' > replay.json
   node /opt/simra-agent/packages/kernel/src/cli.ts run replay.json --root .
   ```

   Step 43 and the replay's `work/out/or_metrics_out.json` both give
   `timing__setup__ws__corner:nom_tt_025C_1v80 = -0.355647`. Every timing metric common to the two files is
   identical. The SG13G2 accumulator run with the same treatment gives +0.701635 ns nominal setup and no
   pad-library corner warning.

The flow option accepts the spelling `OpenROAD.STAMidPNR-3`. The saved step's metadata gives
`OpenROAD.STAMidPNR`. Both adapters rejected the flow-option spelling for replay. The recorded step number
`43` works. Replay prints raw changed timing metrics without unit suffixes on both PDKs.

## Run

```
node evals/run-arm.mjs evals/flow-spef-no-resistance simra --model <provider/model> --runs <dir> --timeout-min 20
```

On the current runner, `--harness <checkout>` supplies a filtered runtime snapshot. Both arms get an empty
workaround registry. To reproduce the SG13G2 registry overlay, use the runner in `49fa360` with the
treatment checkout at `3454fa3` and the pilot image described above. The other
variants are the task directories `evals/flow-spef-no-resistance/control`, `evals/flow-spef-no-resistance/hard` and
`evals/flow-spef-no-resistance/hard/control`.
