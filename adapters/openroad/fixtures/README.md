# Fixtures of the openroad adapter

The captured logs and extraction results come from tool runs on public designs with IHP SG13G2 or ASAP7.
The collection also includes hand-written SPEF inputs and synthetic Liberty headers for parser tests. The sources of the
runs that are not in `examples/` are in `make/`. The scripts in `make/` read the Liberty files from `/work/lib/`
(unpacked copies of the PDK files) and the LEF files from the PDK directory of the tool image.

Tool versions: Yosys 0.71, OpenSTA 3.2.0 (3.1.0 where stated), OpenROAD 26Q4, LibreLane 3.1.0.dev6. The older
fixtures (`hold_*.log`, `global_route.log`) are from OpenROAD 26Q1-1024.

| Fixture | Design and run | Changes to the tool output |
| --- | --- | --- |
| `hold_*.log`, `global_route.log` | `examples/acc-sg13g2` and `examples/shreg-sg13g2`, steps of a LibreLane run | middle rows of the long tables removed |
| `sta_signed_syntax_error.log` | the signed FIR filter of `evals/flow-no-work`, `make/fir_synth.ys`, then `sta -no_splash -exit make/fir_sta.tcl`. OpenSTA 3.1.0 returned exit code 1. OpenSTA 3.2.0 returned exit code 0. The log is from 3.1.0. | none |
| `sta_not_a_module.log` | `examples/acc-sg13g2/src/acc.v` below `make/acc_top.v`, `make/acc_top_synth.ys`, then `make/acc_top_sta.tcl`. The netlist has the module `$paramod\acc\W=...` and no module `acc`. On OpenSTA 3.1.0 and 3.2.0, `sta -exit <script>` returns exit code 1. `sta <script> < /dev/null` returns exit code 0. | none |
| `sta_valid.log` | `examples/acc-sg13g2/src/acc.v`, synthesized as the top, timing at the slow corner without wires | none |
| `placed_cts_fanout.log` | the registered enable after placement, buffering, clock tree synthesis and timing repair | repair messages, setup slack and 2 of 68 fanout rows kept |
| `seeded_repair.log` | registered enable with 4000 loads, `repair_design` before placement, then setup timing and a combined violator report | repair summary, worst path and one row of each violation table kept |
| `prelayout_no_buffers.log` | `make/shreg_en.v` (24 chains of 500 flip-flops, one registered enable), `make/synth.ys`, then `make/prelayout.tcl`: `repair_design` and timing reports without a placement | 25 of 36001 rows of the max slew table kept |
| `prelayout_fanout_left.log` | `examples/acc-sg13g2/src/acc.v`, `make/prelayout_acc.tcl`: the same check on a small block | 25 of 134 rows of the max fanout table kept |
| `acc_lef_res.spef` | `examples/acc-sg13g2` routed with LibreLane, then `make/rcx.tcl` with the technology LEF of the PDK and `LEF_RES=1` | the first 12 nets of 3482 |
| `acc_lef_res_no_resistance.spef` | the same, with a copy of the technology LEF without the `RESISTANCE` statements | the first 12 nets of 3482 |
| `sta_valid_then_not_a_module.log` | `sta_valid.log` with `sta_not_a_module.log` appended: a script that writes its log with `>>` | two tool outputs in one file |
| `sta_half_cycle.log` | `make/halfcycle.v` (a rising-edge flip-flop to a falling-edge flip-flop), `make/halfcycle_synth.ys`, then `make/halfcycle_sta.tcl` at a period of 10 ns. The clock edges of the path are 5 ns apart. | none |
| `sta_units_ps.log` | `examples/acc-sg13g2/src/acc.v` with `make/units_ps_sta.tcl`: `set_cmd_units -time ps`, `report_units`, then the timing reports in ps | none |
| `placed_repair_before_and_after.log` | `examples/acc-sg13g2/src/acc.v` with `make/placed_repair.tcl`: floorplan, placement, a violation report, `repair_design`, the same report again (200 max fanout violators before, 2 after) | 25 of 200 rows of the table before the repair kept |
| `sta_setup_met_hold_lower.log` | `examples/acc-sg13g2/src/acc.v`, `make/acc_synth.ys`, then `make/acc_relaxed_sta.tcl` at a period of 20 ns: the setup check and the hold check in one log (setup slack 11.492 ns, hold slack 0.409 ns) | none |
| `sta_library_ps.log` | `examples/acc-sg13g2/src/acc.v` with the public PDK ASAP7 (library `asap7sc7p5t`, RVT, slow corner): `make/asap7_synth.ys`, then `make/asap7_sta.tcl` at a period of 500 ps. The time unit of the Liberty files is 1 ps; the log does not state a unit. Slack -1172.369 ps. | none |
| `sta_no_paths.log` | `make/inv_top.v` (one inverter, no clock) with `make/no_constraint_sta.tcl`: no constraint, so the tool finds no path. It prints a `wns` of 0 and a worst slack of `INF`. The exit code was 0. | none |
| `sta_units_twice.log` | `make/inv_top.v` with `make/units_twice_sta.tcl`: one slack, reported in ps and then in ns, with `report_units` before each | none |
| `sta_two_clocks_one_path.log`, `sta_two_clocks.log` | `make/two_clocks.v` (two clock domains, ca at 20 ns and cb at 0.1 ns), `make/two_clocks_synth.ys`, then `make/two_clocks_sta.tcl` with `PATHS=ca` (the path report of ca, slack 17.970 ns, then the worst slack of the design, -1.930 ns, which is on cb) and with `PATHS="ca cb"` (the path report of each clock). The script prints its two `create_clock` lines. | none |
| `sta_multicycle.log` | the netlist of `make/two_clocks.v` with `make/multicycle_sta.tcl`: the clock cb at 0.1 ns and `set_multicycle_path 3 -setup`. The path report shows two rise edges of cb that are 0.3 ns apart (slack -1.730 ns); the table of `report_clock_properties` after it has the period. | none |
| `sta_path_with_fields.log` | the netlist of `make/two_clocks.v` with `make/fields_sta.tcl`: `report_checks -fields {slew cap input net fanout}` at a period of 1.5 ns with a clock transition, so the clock edge rows have three numbers. Slack -0.559 ns. | none |
| `sta_two_corners_slew.log` | the netlist of `make/two_clocks.v` with `make/two_corners_sta.tcl` (OpenSTA 3.1.0, the build that has `define_corners`): two corners, and for each a line with the corner name and `report_check_types`, as a flow script prints them. With a slew limit of 0.095 ns the slow corner has 56 max slew violators; the fast corner, last in the log, has 18. | none |
| `sta_format_end.log`, `sta_format_summary.log`, `sta_format_slack_only.log` | the netlist of `make/two_clocks.v` with `make/formats_sta.tcl` and `FORMAT=end`, `summary` or `slack_only`: one run (ca at 20 ns, cb at 2 ns; setup slack -0.030 ns on cb, hold slack 0.390 ns) in the three compact formats of `report_checks`, the setup report and then the hold report | none |
| `sta_flow_summary.log` | the same netlist and clocks with `make/flow_summary_sta.tcl`: the worst slack, the worst negative slack and the total negative slack of each check, each below a title line and as `<corner>: <value>`, the form of the LibreLane reports `ws.max.rpt`, `wns.max.rpt` and `tns.max.rpt` | none |
| `hand_triplets.spef`, `hand_unknown_unit.spef` | written by hand, not tool output: OpenROAD writes single values and known units. Triplets (`best:typical:worst`) are part of the SPEF format. | - |
| `slow.lib`, `typ_named_slow.lib`, `ps_unit.lib` | test headers, not PDK files | - |

Results of the full runs:

- Extraction with the technology LEF of the PDK: 15382 resistance segments, none at 0 ohm, 498 kilohm in total.
- Extraction with the LEF copy without `RESISTANCE`, option `-lef_res`: 11573 segments, a sum of 1.5e-13 ohm, exit code
  0, no warning.
- Extraction with the same LEF copy, without `-lef_res`: 11676 segments, 49.5 kilohm in total (from the rule file).
- `prelayout_no_buffers.log`: 0 buffers inserted, worst slack -158.792 ns at a period of 10 ns.
- `prelayout_fanout_left.log`: 66 buffers inserted, worst slack -1.085 ns at a period of 7.1 ns.
