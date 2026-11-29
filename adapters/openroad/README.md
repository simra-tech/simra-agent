# openroad adapter

The openroad adapter reads the logs and the extracted files of OpenROAD and OpenSTA and gives typed records. It runs
no tool. It has three operations:

- `parse`: a log in. It gives the message counts, the last row of each repair table (`repair_timing`,
  `repair_design`), and the congestion report of `global_route`. For a repair table that did not close, it names the
  pattern that the table shows:

  | Pattern | What the table shows |
  | --- | --- |
  | `buffer_limit` | the repair stopped at the maximum buffer count (message RSZ-0060) |
  | `one_pass_per_endpoint` | a hold repair made one pass for each violating end point and stopped; violations remain |
  | `worst_slack_constant` | the worst slack does not change in the last third of the rows, or more |
  | `margin_only` | no negative slack is left; the message "unable to repair ... within margin" is about the margin |

  A message is a line `[ERROR CODE-number] text` of OpenROAD or a line of OpenSTA: `Error: 171 text`,
  `Warning 1212: text` (the code is then `STA-0171`, `STA-1212`, as OpenROAD prints these messages), or `Error:
  text` without a number. `errors` and `warnings` count both forms. The line `Error: <script>, <line> <code>` that
  a Tcl script prints after an error message is the same error and is not counted a second time.

  Rules of the repair tables:

  1. A repair table is a table with an iteration column and a column of the resizer: a buffer count, `WNS` or
     `Nets repaired`. Other tools print iteration tables too (the global placement, the legalizer of
     `detailed_placement`). Such a table is not a repair: it has no `repair<n>` measurement, and the report names it
     as `table at line <n> is not a repair table`.
  2. A header can have two lines (`Inserted` above `Buffers`): the labels of one column are joined. A mark after
     the iteration number (`10*`, `1140+`) is not part of the number.
  3. `repair<n>_buffers` is the column `Buffers` or `Inserted Buffers` of the last row, else the count of the line
     `Inserted <n> buffers` after the table.
  4. A message belongs to the table before it, up to the next command of the log (a line `+ <command>`, a line
     `Found <n> endpoints with ... violations`, or the next table). The pattern `margin_only` of a table needs the
     message after that table: `Unable to repair all setup violations` after the setup table says nothing about
     the hold table.

  With the input `liberty`, `parse` compares each library that the log loaded for a corner (the line
  `Reading timing library for the '<corner>' corner at '<file>'`) with the conditions in the corner name. The
  measurement `corner_label_check` is there when the log has such a line. It has one of three results:

  | Result | When | Measurement |
  | --- | --- | --- |
  | `match` | the voltage and the temperature of each loaded library agree with its corner name | `corner_label_check` is 1 |
  | `mismatch` | the header of a library states another voltage or temperature than the corner name | failed, with the reason `mismatch`; one warning for each library |
  | `not checked` | the reader cannot read the corner name, the header has no conditions or states two that differ, or the library is not in `liberty` | missing, with the reason `not checked`; one warning for each library that is in `liberty` |

  Rules of the label check:

  1. A corner name states its conditions as words between `_` signs, in any order. A voltage is digits, a decimal
     mark (`p`, `v` or a point) and digits, with or without `V` at the end (`1p08V`, `1v60`, `1P8`). A temperature is
     digits with `C` at the end, with `m`, `n` or a minus sign for a value below zero (`125C`, `025C`, `m40C`,
     `n40C`). The reader has no list of PDK names: `nom_slow_1p08V_125C`, `nom_ss_100C_1v60` and `min_ff_n40C_1v95`
     are read with the same rule.
  2. A name with no such word, or with two words of one kind, is `not checked`. It is never a match.
  3. The header of a Liberty file states its conditions in the `nom_voltage` and `nom_temperature` lines, in the
     group of its default operating conditions, or in both. When the two places differ and one of them agrees with
     the corner name, the result is `not checked`. When each place differs from the name, it is a `mismatch`.
  4. A library is found in `liberty` by its file name (a log can name `x.lib` for a file `x.lib.gz`). The files of
     `liberty` are in `input_files` with the role `liberty` and a SHA-256 hash of the file bytes. A damaged
     gzip file keeps its hash. A missing or unreadable file gives a warning and sets `complete` to false.

- `timing`: the log of a timing step in (OpenSTA, or OpenROAD with `report_checks`, `report_wns`, `report_tns`,
  `report_worst_slack`, `report_check_types`). It gives one of three verdicts:

  | Verdict | When | Response |
  | --- | --- | --- |
  | `not run` | the log has no complete slack line, no row of a compact report (rule 9) and no `wns`, `tns` or `worst slack` line: the tool did not read or link the design. The exit code of a script does not show this. Also: a line after the last result says that the tool had no design (a failed run appended to an old log). Also: the tool found no constrained path (`No paths found.`, a worst slack of `INF`) and the log has no slack value: a design without a clock or without constraints gives a `wns` of 0, which is not a result. Also when a repair found slew or capacitance violations and the log lacks a follow-up check (rule 7). | status `failed`; `worst_slack_ns` is missing |
  | `invalid check` | the worst slack is more than `max_slack_periods` clock periods negative (default 10), or more than `max_violations` max slew or max capacitance violations remain (default 0), or a violator table ends with the log | status `failed`; `worst_slack_ns` has no value and the report has no slack number; `worst_path_stages` and `worst_path_logic_depth` are measured |
  | `valid` | else | status `completed`; `worst_slack_ns` is measured |

  Rules of the reader:

  1. A `Startpoint:` line without its slack line is not a result.
  2. The worst slack is the lowest slack line or `worst slack` line. A `wns` of 0 is not a slack (`wns_ns` is a
     separate measurement). A log can have the setup check and the hold check: `setup_ws_ns` and `hold_ws_ns` are
     the lowest slack of each check (`Path Type: max` is the setup check, `min` is the hold check), and the source
     of `worst_slack_ns` names its check. Report the slack of the check that the question asks for.
  3. The clock period comes from the input `clock_period_ns`, else from the log. In the log it is the period of
     the clock of the worst slack: the clock of the path report that has this slack. For that clock, the period is
     the one of its `create_clock` line, else of its row in a table of `report_clock_properties`. A `create_clock`
     line, a table row or a path report of another clock is never used. When the worst slack is a summary line
     below every path report of the log (a script that reports the path of one clock and the worst slack of the
     design), its clock is not known: the period is then the one value that all `create_clock` lines have (else
     all table rows), else it is not known and rule 6 applies.
  4. The time between the launch edge and the capture edge of a path report is not the clock period. A path with
     more than one cycle (`set_multicycle_path`) shows a multiple of the period there, in the same form as a path
     of one cycle. `clock_period_ns` is never taken from these two rows. The time is in the report (`launch edge
     to capture edge of the path of the worst slack`), and it is an upper limit of the period: a slack that is
     beyond the limit for that time is beyond it for the period too, and the check is `invalid check` (`... clock
     periods negative or more`). A rise edge and a fall edge, or the edges of two clocks, give no such time.
     The time of a clock edge row is the last number before the word `clock`: a report with the fields slew,
     capacitance and fanout has more numbers in the row.
  5. The time unit comes from the input `time_unit`, else from the log (`report_units` output or a `set_cmd_units`
     line), else from the header of the input `liberty` (the first Liberty file that the timing script reads: the
     tool takes the unit of its reports from that file), else it is ns as an assumption. All measurements are in
     ns. A response with a slack from an assumed unit has a warning, and the source of each slack measurement says
     `time unit assumed: ns`. Some libraries have a time unit of 1 ps: a report in ps that is read as ns is
     1000 times too high. A log can state its unit more than one time: each number has the unit of the newest
     unit line before it.
  6. The slack limit is not checked when the slack is negative and the period is not known (and the slack is not
     beyond the limit for the time of rule 4), or when the period is an
     input and the unit of the log is an assumption. The measurement `slack_limit_check` is then missing with the
     reason `not run`, and the response has a warning. The verdict does not include that check.
  7. The violations that remain are those of the newest report of each kind after the last repair of the log (a
     violator table of `report_check_types`, or a `violation count` line). A table before the repair does not
     count. A log can report each corner after a line with the corner name (`=== <name> Corner ===`, the form of
     the flow scripts): the newest report of each corner counts, and the measurement is the highest count over
     the corners. A report of one corner never replaces the count of another corner; the report then has a line
     `max <kind> violations by corner`.
     A remaining max fanout violation gives a measurement and a warning. Fanout alone does not withhold slack.
     When `repair_design` finds slew or capacitance violations, the log needs a later check. A count checks
     its own rule. A combined `report_check_types` prints tables only for rules with violators. Without a
     command echo, the reader treats a complete table as output of the combined report. With an echo, it uses
     the selected rules. For a clean report that prints nothing, echo the command and the next command.
     For example, run the following in the timing script:

     ```tcl
     set electrical {report_check_types -max_slew -max_capacitance -max_fanout -violators}
     puts "+ $electrical"
     {*}$electrical
     puts "+ report_worst_slack -max"
     report_worst_slack -max
     ```

     When only whitespace separates the electrical command from the next command echo or timing summary,
     the selected rules have zero violations. A command at the end of the file, an error, redirected output
     or a net filter cannot establish a zero count. Explicit violation count lines also work.
     Without this evidence, the remaining count is missing with reason `not run`. The reader withholds slack
     and keeps the path measurements. The final `Remaining` column counts the repair work queue.
  8. The tool ends a violator table with an empty line and prints no table for a clean check. A table that ends
     with the log (after its heading, after its rule line, or after a row) was cut. It never lowers a count, its
     rows count as "this many or more", and the verdict is `invalid check`. When it has no row and the log has no
     older count, the measurement of that kind is missing: it is not 0.
  9. `report_checks` is read in four formats. `-format full` (the default) gives path reports. `-format end`,
     `-format summary` and `-format slack_only` give tables with one slack in each row: each row is a slack line.
     The table of `-format end` names its check in the line above it (`max_delay/setup group <group>` or
     `min_delay/hold group <group>`); the other two tables do not name their check, so `setup_ws_ns` and
     `hold_ws_ns` are not there. The summary of a flow script is read too: a title line `Worst Slack (Setup)`,
     `Worst Negative Slack (Hold)` or `Total Negative Slack (Setup)`, then one line `<corner>: <value>` for each
     corner. A value of 1e30 or more in such a line is not a slack: the tool found no constrained path. A compact
     table and a summary have no path rows: `paths` is 0, `worst_path_stages` and `worst_path_logic_depth` are
     missing with the reason, and the clock of a row is not known (rule 3). `-format short` has no slack: such a
     report is `not run`.
  10. The stages of the worst path start at the start point. Cells of the clock network before it are not stages.
     The worst path is the worst setup path when the log has one: a hold path is short and does not show the logic
     depth. When another line of the log has a lower slack of that check than every path report, the log does not
     show its worst path: `worst_path_stages` and `worst_path_logic_depth` are then missing with the reason, and
     the report names the path that the log shows as `path report at line <n> (not the path of the worst slack)`.

  An `invalid check` is typical for a check before the placement: `repair_design` cannot buffer a net with a very
  high fanout without cell locations. The slack of such a run is not a timing result. The stage count and the logic
  depth of the worst path are.

- `spef`: an extracted SPEF file in (plain or `.gz`). It counts the nets, the resistance segments and the segments of
  0 ohm (below 1e-6 ohm). A resistance is one number or a triplet (`best:typical:worst`); each is one segment, and
  the segments of 0 ohm are counted for each corner (a corner without resistance is `invalid`). The
  verdict is `invalid` when the file has no net, a net without its `*END` line, a net without a capacitance value in its `*D_NET` line, a net with two or more terminals and no resistance between two different nodes, a missing or unknown `*R_UNIT` or `*C_UNIT`, a row of a `*RES`
  section that is not a resistance, no resistance segment, a negative segment (-1e-9 ohm or lower), only segments of 0 ohm, or a share of
  such segments above `max_zero_fraction` (default 0.25); else `valid`. A file that cannot be read gives `not run`.
  A file that ends inside a net (a tool that did not finish, a copy that stopped) is `invalid`: `nets_unclosed`
  counts the nets without their `*END` line, and the other counts are of the part that is there. The format has no
  end mark for the file, so a file that is cut exactly after an `*END` line is not found by this check.
  A resistance segment is a row of a `*RES` section between two different nodes. A row from a node to the same
  node (`res_self_loops`) carries no current between two nodes of the net: it is no segment, and it is in no count
  and in no sum. The terminals of a net are the `*I` and `*P` lines of its `*CONN` section. A net with two or more
  terminals and no segment (`nets_unconnected`) has no wire resistance between its terminals: a timing run takes
  its wire as ideal. A file with more such nets than `max_unconnected_nets` (default 0) is `invalid`, and the
  reason names the first nets with their line. A net with one terminal, and a reduced net (`*R_NET`, without
  `*CONN`), is not such a net.
  The total capacitance of a net is the value after the net name in its `*D_NET` line. A net without a number
  there (`cap_bad_nets`) makes the file `invalid`, and `cap_total_pf` is failed with the net and its line: the
  sum of the other nets is not the capacitance of the file, and it is never reported as 0. The resistance counts
  of such a file are still measured.
  An extraction can end with exit code 0 and write a file without wire resistance, for example with
  `extract_parasitics -lef_res` and a technology LEF without `RESISTANCE` values.

The inputs and measurements are in [adapter.json](adapter.json). `openroad_log.py` has the readers; the librelane
adapter uses them too. `repair_tables` gives the repair tables only; `iteration_tables` gives each table with an
iteration column, with `repair` False for the table of another tool. `label_check` gives the three results of the label check for one corner name and one header;
`label_mismatch` gives only the differences, so an empty list from it is not a pass.

An input error has a response. For a file that is not there or cannot be read (also a `.gz` file that is damaged
or cut), for `inputs` that are not an object, and for an input with a wrong type or value, the adapter writes a
`failed` response with the reason and ends with exit code 0. A Liberty file of `parse` that cannot be read is a
warning: its corner is `not checked`, and `input_files.complete` is `false`.

An operation that did not run says so in its measurements. The failed response of an input error has the
measurements of its operation without a value and with the reason `not run: <the error>`:

| Operation | Measurements of a response that did not run |
| --- | --- |
| `timing` | `timing_check` (failed), `worst_slack_ns` (missing) |
| `spef` | `spef_check` (missing) |
| `parse` | `errors`, `warnings` (missing) |

Its `input_files` has `complete: false` and the files that were hashed: none for a file that is not there, the
file for one that is there and cannot be read. The first report line is `<operation> check: not run`.

The `tool` of a response is the tool that wrote the input file, as the file states it: the start line of a log
(`OpenSTA 3.2.0 4e6ff54479 Copyright ...`, `OpenROAD <version>`; the last one of a log that a script appends to),
or the `*PROGRAM` and `*VERSION` lines of a SPEF file. `tool.source` is the line. A file that does not state its
tool, as a step log of a flow, has the name `openroad`, the version `null`, and the report line `tool version: not
stated in the file`: take the version of such a run from the flow (operation `preflight` of the librelane adapter).

A response is strict JSON: each number in it is finite. A number of an input file that is beyond the range of a
64-bit float (`1e309`, `1e999`) is not a value. In a SPEF file, such a resistance is a row that is not a resistance,
such a net capacitance is a net without a capacitance value, and a sum that leaves the range makes the file
`invalid`. `res_total_ohm` is failed when a row of a `*RES` section could not be read: the sum of the other rows is
not the resistance of the file. In each operation, a measurement that is not finite is failed with the reason, a
check of the same response is not a pass, and the status is `failed`.

The adapter has no PDK facts. It needs only the Python standard library (Python 3.6 or later).

The fixtures include tool output from public designs on IHP SG13G2 and ASAP7, hand-written SPEF inputs and
synthetic Liberty headers. The [fixture inventory](fixtures/README.md) gives their origins and any edits to the output.

Test: `python3 -m unittest discover -s adapters/openroad -p "test_*.py"`.

Test with the tools of an image: set `SIMRA_TEST_IMAGE` (and `SIMRA_TEST_ENGINE`), then run
`node --test test/digital-adapters-container.test.mjs`. It makes timing logs with the cell libraries of four PDKs
and LibreLane runs with two PDKs, and compares each number of the adapter with the number that the tool wrote.
Without the image the cases are skipped: these checks did not run.
