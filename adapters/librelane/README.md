# librelane adapter

The librelane adapter reads a run directory of LibreLane (`runs/<tag>`) and can run one step of a run again. It has
four operations:

- `read`: the typed record of a run, with no tool run. For each corner it gives the worst setup and hold slack from
  the last step that computed it, with the evidence level of that step:

  | Level | Wires of the timing analysis | Steps |
  | --- | --- | --- |
  | `no_wires` | none | `OpenROAD.STAPrePNR`, and each step before the placement |
  | `placement_estimate` | estimated from the placement | the steps after the global placement |
  | `global_route` | from the global route | the steps after `OpenROAD.GlobalRouting` |
  | `extracted` | extracted | `OpenROAD.STAPostPNR` |

  A slack with the level `extracted` has a value only when the SPEF file that its timing step loaded for the corner
  passed the resistance check (see below). With a file without wire resistance the measurement has the status
  `failed`. When the check did not run (a file that is too large, cannot be read or is not there, or no file), the
  status is `missing`. The value is null, so a requirement on it is "not measured". The reason names the file and
  the number of the tool, and the report keeps the number with the note `SPEF invalid: no result` or `SPEF not
  checked: no result`. The log of the corner names the file (`Reading top-level design parasitics for the '<corner>'
  corner at '<file>'`); when it names none, the SPEF files of the earlier steps of the run count. `replay` does the
  same for the metrics of a replay of this step.

  The metrics of the last state of a run repeat the numbers of earlier steps. `read` uses the metrics that each step
  computed: `or_metrics_out.json`, or for a timing step of all corners the metrics that differ from the input state
  and the metrics that the log of a corner printed (a line `%OL_METRIC`). A corner log without a metric of its corner
  gives the warning that the timing analysis of this corner did not run in the step: the slack of the corner stays
  the number of the earlier step, with the level of that step. `read` gives a warning for a corner whose newest
  number has a lower level than the newest level of the run. Other warnings: a corner name that does not agree with
  the header of the library that the corner loaded; a step that did not end (no `state_out.json`, or a
  `state_out.json` that is not a JSON object: such a step counts in `steps_not_done`, and its metrics are not numbers
  of the run); a repair table with a known pattern (see the openroad adapter); a design input that is newer than the
  run.
- `compare`: two runs in. It gives the settings that differ, the first step that reads one of them and the first
  step whose netlists or metrics differ. It compares the common steps: the steps with the same number and id that
  ended in both runs (`steps_compared`; `steps_not_compared` counts the other steps). A changed setting with no
  different step had no effect. A difference before the first step that reads the setting comes from another input.
  The comparison gives no verdict (`effect` is `missing`, with a warning) when no step of the two runs reads a
  changed setting, or when no step that reads one ended in both runs: it then shows no effect and no absence of an
  effect. `steps_different` still counts the steps that differ.
- `replay`: one step of a run again, on the saved input state of the step, with changed flow variables
  (`python3 -m librelane.steps run`). The work is in the directory of the experiment; the run directory is not
  changed. It gives the metrics that differ from the step in the run. A metric of the step in the run that the
  replay did not compute (an override that takes a corner away) counts in `metrics_changed` and in
  `metrics_removed`; it is `missing`, and the report has its old value. A netlist view that only one side wrote
  counts in `views_changed`. Examples: a timing step with `PNR_CORNERS` set
  to one corner gives that corner with the wires of the step; a repair step with a changed limit; a second repair
  pass with `state_in` set to the `state_out.json` of the first replay. A variable that the step does not read fails
  the request before the run. The replay has a result when the step runner ended with exit code 0 and wrote a
  complete `state_out.json`. Without that the response is `failed`, `metrics_changed` and `views_changed` are
  `failed`, and it gives no metric. A work directory that has a replay already (the command line with the same
  `--out`) keeps it: the files of the next replay are `config-<n>.json`, `replay-<n>.log` and `out-<n>`. The last
  line of the report names the state file of the replay. The outputs are the configuration and the log of the
  replay and each file that the step wrote, with its hash: also the database, the DEF, SDF and SPEF files and
  compressed views. A file that the output state names has the role `view`.

- `preflight`: the check of the environment before a long run. It starts the version command of each flow tool with
  the PATH of the `librelane` launcher, lists the view counts of each library of the PDK, and checks the free space
  and a write. It gives a warning for a tool that does not start and for two builds of a tool with different
  versions. The report is the record of the tool versions. The input `tools` selects tools by name; a name that
  the check does not know (a wrong spelling) fails the request, and no tool is checked.
  The view counts are by file name: `lib` (`.lib`), `lef` (`.lef`, `.tlef`), `gds` (`.gds`, `.gds2`, `.gdsii`) and
  `verilog` (`.v`, `.sv`), each with or without `.gz`, `.bz2`, `.xz` or `.zst`. A file with another name in one of
  these view directories is not counted: the row says so and a warning names it. The row ends with the other view
  directories of the library.

`read` also records the hashes of the design inputs that the run names (the RTL and the SDC files, as they are now)
and of the launcher files that the request gives (input `launcher`).

The record (`input_files`) of each operation has the files behind its results, each once:

- `read`: `resolved.json`, the last state, the design inputs, the launcher files; for each step that gave a slack,
  a count or the routing usage, its metric file (`or_metrics_out.json`, or the two state files when the step wrote
  none; role `metrics`) and its corner logs; the routing log and each repair log with a finding (role `log`); each
  SPEF file that the resistance check read (role `parasitics`); each library that a corner loaded (role `library`).
- `compare`: the two `resolved.json`, and the `config.json`, the metric files and the netlists of the first common
  step that reads a changed setting and of each step with a different result, in both runs.
- `replay`: the `config.json` of the step, the input state, and each view that the input state names (role `view`).

The record does not list every file of every step: a run has some hundred of them. A file that the run names and
that is not there (a source file, a launcher file, a library that a corner loaded, a SPEF file that a timing step
loaded, a view of the input state) sets `complete` to `false`, and a warning names it. A library that is not there
also means that the check of the corner name against the library header did not run: the warning says so. A run
that is read outside the tool container, without the PDK at the path of the run, gives this warning; read it in
the container for a complete record.

The inputs and measurements are in [adapter.json](adapter.json).

`read` also checks each SPEF file that a step of the run wrote (the extraction step). It gives the measurements
`spef_files` and `spef_files_invalid`, and a warning for a file without wire resistance: no resistance segment, only
segments of 0 ohm, or too many of them. The slack numbers with the level `extracted` used these files. A file above
200 MB is not read (the input `max_spef_mb` changes this limit), and a file that cannot be read (a `.gz` file that
is not gzip data) stays in the list: the warning says that the check did not run, and `spef_files_not_checked`
counts these files. The check is the operation `spef` of the openroad adapter.

The pi extension calls `read` (with `against: "auto"`) after a shell command that runs LibreLane or reads a run
directory, and adds the warnings to the result of the command, each one time. The variable `SIMRA_FLOW_CHECK=off`
turns this off.

The timing step check is part of the same hook: after a shell command with exit code 0 that wrote the log of a
timing step (a file named `sta`, `opensta` or `timing`, or a log with timing commands) and no file with a slack line
of this run, the result gets the note `Simra timing check: not run` with the first error line. For a log that the
command appended to, only the new part counts: a slack line of an older run is not a result of this command. A log
of a run without a constrained path is not run too: the tool prints `No paths found.` or a worst slack of `INF`, a
wns and a tns of 0, and no slack value (a slack line, a worst slack with a number, or a negative wns). The note
names the line and says to check the clock and the constraints. One check without a path next to a check with
paths is a result. One command can run more than one timing step, for example one log for each corner. A log whose
last run says that the tool had no design (`no network has been linked`, `is not a verilog module`, a syntax error)
gets the note `Simra timing check: not run for <log>` also when another file of the command has a slack line: that
line is the result of another step. A log without such a line gives no note then, because the log and the report of
one step can be two files. The check reads a log in pieces, up to 64 MB. A file above 64 MB with the name of a
timing log is not read: the note names it with `not read` and its size, because the check does not know if this step
has a result. The step directories of a LibreLane run are not part of this check.

The command check is another hook, off by default (`SIMRA_COMMAND_CHECK=on`): after a shell command with exit code
0, it adds the logs with error lines and the empty result files that the command wrote. In the pilots of
`evals/flow-no-work` and `evals/flow-vacuous-checker` the agents found these faults without it, and the notes added
tokens; so it is not on by default.

`read` and `compare` need only the Python standard library. `replay` needs LibreLane in the environment of the
experiment (tested with LibreLane 3.1.0.dev2). The adapter uses the log readers of the openroad adapter
(`uses_adapters`). It has no PDK facts: corners, libraries and variables come from the run.

Test: `python3 -m unittest discover -s adapters/librelane -p "test_*.py"`.

Test with the tools of an image: set `SIMRA_TEST_IMAGE` (and `SIMRA_TEST_ENGINE`), then run
`node --test test/digital-adapters-container.test.mjs`. It makes timing logs with the cell libraries of four PDKs
and LibreLane runs with two PDKs, and compares each number of the adapter with the number that the tool wrote.
Without the image the cases are skipped: these checks did not run.
