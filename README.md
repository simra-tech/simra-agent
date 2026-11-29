# Simra Agent

Simra Agent is an agent harness for chip design. It is built on [pi](https://github.com/earendil-works/pi).

pi runs the agent loop. Simra Agent adds what a chip designer needs and a coding agent does not have:

- long jobs (simulation, extraction, place and route) that continue after the session stops
- evidence: which experiment used which inputs, gave which result, and what that result can claim
- design state and decisions, kept as plain files in the design repository
- domain tools (simulator, layout tool, PDK) through tested adapters

The first targets are analog and mixed-signal design with an open PDK and open-source EDA tools.

## Status

**Stage 1. One capability: recorded simulation runs.**

- The tool `run_experiment` (pi extension) and the command `simra run` (plain CLI) run one simulation through
  an adapter.
- A run can be detached: `run_experiment` with `detached: true` (pi) or `simra run --detach` (CLI) starts the run in
  a supervisor process and returns at once. The tool `wait_experiments` (pi) and the command `simra wait` (CLI)
  wait for one or more runs in one call. The summary of a run gives the runtimes of the earlier runs of the same
  kind.
- Each run writes a record to `simra/experiments/<id>/` in the design root: the request, the environment
  (container image ID, CPU pinning), the git state of the design, the hash of every input file (including the
  PDK model files), the tool version, the measurements, the logs and the hashed outputs.
- The tool `check_requirements` (pi extension) and the command `simra check` (plain CLI) check the design
  against `requirements.json`. They run the experiments that the requirements need and write a verdict to
  `simra/checks/<id>/verdict.json`. Each row of the verdict names the experiment that gave its value.
- The tool `design_record` (pi extension) and the command `simra record` (plain CLI) show, for each file of record
  (for example a layout or a netlist), which checks ran on the current file and which are stale.
- The ngspice adapter has four operations: `simulate`, `operating_point`, `lint` and `check_design`.
- The klayout adapter has five operations: `drc`, `lvs`, `query`, `diff` and `render`. `drc` and `lvs` run the stock
  KLayout decks of the PDK and give typed verdicts. A check that did not complete gives "not run", not a pass. `query`
  answers questions about a layout (layers, cells, shapes, instances, texts, distances) in one recorded run. `diff`
  compares two layouts (a file or a git ref), and optionally the DRC markers of two runs, in one recorded run. `render`
  draws a region or a DRC marker as a picture that the agent sees in the result.
- The touchstone adapter has one operation: `fit_to_spice`. It fits a Touchstone file with a passive rational model and
  writes a SPICE subcircuit that ngspice and Xyce both read. It re-simulates the subcircuit in each simulator and
  gives the error against the data (see [adapters/touchstone](adapters/touchstone/README.md)).
- The xyce adapter has four operations: `parse`, `simulate`, `hb` and `hb_limits`. `parse` reports model gaps of a deck
  and its libraries. `hb` gives the power per harmonic, supply currents, gain and P1dB from harmonic balance (see
  [adapters/xyce](adapters/xyce/README.md)). `hb_limits` checks the operating limits of each HBT under the drive (see
  [Operating-limit gate](#operating-limit-gate)).
- An output file in Touchstone format (role `touchstone`) gets a summary from the kernel: ports, band, DC point,
  passivity and reciprocity. The requirement kinds `s_db` and `mu` read such a file (see
  [Frequency-domain requirements](#frequency-domain-requirements)).
- The tool `run_jobs` (pi) and the command `simra jobs` (CLI) run N experiments on a CPU pool and wait for all of
  them, with a wall-time watchdog per job (see [Run N jobs and wait](#run-n-jobs-and-wait)).
- The command `simra probe` runs one small deck per device class of a technology pack in ngspice and in Xyce, and
  prints the table "class x simulator: simulates / parses / fails / not run" (see [Device-class probe](#device-class-probe)).
- The openems adapter has two operations: `simulate` and `merge`. The command `simra em` gives the S-parameters of a
  layout cell as a Touchstone file: one openEMS job per port, then the merge (see [EM S-parameters](#em-s-parameters)).
- The tool `em_sparameters` (pi) runs `simra em` and lists S at given frequencies. `simra snp-diff` compares two
  Touchstone files per entry in dB, degrees and |dS|.
- The openroad adapter has three operations: `parse` (the typed record of an OpenROAD log: repair tables with the
  pattern that a table shows, the congestion report, messages), `timing` (is the log of a timing step a timing
  result: not run, invalid check or valid) and `spef` (does an extracted SPEF file have wire resistance). The librelane adapter has three operations: `read` (the typed
  record of a LibreLane run: the slack of each corner with its evidence level, and warnings for carried-over numbers,
  a corner name that does not agree with its library, and a step that did not end), `compare` (two runs: did a changed
  setting change a result) and `replay` (one step again on its saved state, with changed variables). After a shell
  command that runs LibreLane or reads a run directory, the pi extension adds the warnings of `read` to the result.
  With `SIMRA_COMMAND_CHECK=on`, after a shell command with exit code 0, it also adds the logs with error lines and
  the empty result files that the command wrote (off by default; see
  [adapters/librelane/README.md](adapters/librelane/README.md)).
- The workaround registry (`workarounds/<simulator>/<pdk>.json`) lists the known gaps of ngspice, Xyce, openEMS and the digital flow tools (LibreLane, OpenROAD, Yosys, Verilator) and the
  stated workaround of each. The agent sees the entries of an adapter with its first result in a session; `simra
  workarounds` and the tool `workarounds` list them (see [Workaround registry](#workaround-registry)).
- A connection table (`simra.connections/0`) holds the pins, supplies, bias needs and control encodings of the blocks of a
  chip. `gates.connections` checks a block interface record against it (see [Connection table](#connection-table)).
- The ngspice operation `assemble_dc` finds the DC point of a large deck (a whole chip of blocks) from the operating
  points of its blocks: a clamp homotopy with seeds, then a free operating point (see [Assemble a DC point](#assemble-a-dc-point)).
- The ngspice operation `oscillator` gives f0, the amplitude, the start-up time and the phase noise (white and flicker) of an oscillator by the impulse
  sensitivity function (see [Oscillator](#oscillator)).
- The ngspice operation `device_budget` gives the RF budget of one device at a bias and frequency: fT, fmax, MAG / MSG,
  the stability factor, NFmin, Rn and the noise-optimum source impedance (see [Device budget](#device-budget)).
- The pi tool `read_output` reads a simulator log (measurement lines, errors, warnings, lines that match a pattern) or a
  table (wrdata, print output, SPICE raw file) by column and range, without a script (see [Read an output](#read-an-output)).
- The pi extension keeps the context of a session short: earlier reasoning is not sent again, and the agent keeps a
  state note with the tool `state_note` (see [Context of a session](#context-of-a-session)).
- Requirements can reduce a sweep table with the bracket rule (kind `sweep`), gate an RF block on mu over a band at
  each corner for each active stage (`gates.stability`), and cite assumption ids (`assumptions`); `simra assumptions`
  lists the rows of an assumption.
- A block declares the corners that it must pass (`gates.corners`). A requirement without a result at a required
  corner gives a gate row `not_run`; the typical corner does not cover it (see
  [Required-corner gate](#required-corner-gate)).
- The commands `simra pack init` and `simra pack check` add a PDK to a site: an adapter proposes a technology pack
  from the kit, the user confirms it, and the adapter checks it (see "Add a PDK").
- The openroad adapter has three operations: `parse`, `timing` and `spef`. The librelane adapter has four operations: `read`, `compare`,
  `replay` and `preflight`. The pi extension adds the findings of `read` to the result of a shell command that runs
  LibreLane or reads a run directory (see [Digital flow](#digital-flow)).
- A decision record (`simra decide`, the pi tool `record_decision`) holds a decision of an agent with its class: class
  A waits for the owner, class B is listed, class C is logged. The summary of a result that rests on a class A decision
  without an answer has the line `UNCONFIRMED DECISION`. `simra digest` prints the decisions, the pass rules that failed
  or changed, and the checks that did not run since a time (see [Decisions](#decisions)).
- A block has vectors of record (`<block>/vectors/<id>.json`): each one is a stimulus with the expected output and
  the clause of the specification that gives it. An attacker session tests the reference model of the block with
  claims (`simra vector claim`, the pi tool `claim_vector`); a proven fault stays as a regression vector and reverses
  the adoption of the reference. The iverilog adapter runs a Verilog model on the vectors (operation `vectors`), and
  `gates.vectors` puts the regression into the check (see [Red-team a reference model](#red-team-a-reference-model)).
- The knowledge ledger (`simra ledger`, the pi tools `ledger_add`, `ledger_find` and `ledger_check`) holds one record
  for each claim that a later reader may rely on, with its evidence, its level and its standing, as Markdown in
  `simra/ledger/topics/`. A correction is a new record that replaces the old one (see
  [Knowledge ledger](#knowledge-ledger)).
- Three example designs exist for the open IHP SG13G2 PDK: a two-stage OTA, and two digital blocks
  (`examples/acc-sg13g2` and `examples/shreg-sg13g2`).

## Tools for RF and mixed-signal blocks

What the harness has now, and what a task needs that it does not have yet.

| Kind of block | Tools that exist | Tool that is missing |
| --- | --- | --- |
| LNA, gain stage | `sp` and noise benches (ngspice), stability gate, `device_budget`, operating-limit gate | compression of a hot corner when the Xyce DC point fails |
| Any block in two simulators | `device_crosscheck` (one device in ngspice and Xyce: DC currents and y-parameters), device-check gate | the cause of a finding (the tool shows the difference, not its source) |
| Power amplifier | Xyce `hb`, `hb_limits` (cycle means and peak voltages) | the conduction part of the instantaneous base current |
| Oscillator | `oscillator` (f0, amplitude, start-up, ISF phase noise with named sources), `fit_to_spice` with a Q check of the tank | a source list made from the design (resistor and EM-port thermal noise) |
| Frequency multiplier, buffer | Xyce `hb` (driven) | none known |
| Frequency divider | ngspice transient | a division-ratio and input-sensitivity measurement |
| Mixer | Xyce `hb` with two tones (conversion gain, compression) | noise figure of a periodically driven circuit |
| EM passive (line, splitter, hybrid) | `em_sparameters` (openEMS), `fit_to_spice` with band-of-use checks (Q, Re Z), fit-band gate | none known |
| Antenna | `em_sparameters` (S11) | far-field gain and pattern |
| Baseband amplifier, filter, regulator | ngspice ac, noise, transient, `monte_carlo` | loop gain at an internal node (a loop-probe operation) |
| Bias reference with trim | ngspice, `monte_carlo` | a trim search per Monte Carlo seed |
| Digital control | `librelane` (`read`, `compare`, `replay`, `preflight`), `openroad` (`parse`, `timing`, `spef`), flow check (see [Digital flow](#digital-flow)) | an operation that starts a complete flow; adapters for synthesis (Yosys) and for RTL simulation (Verilator, Icarus Verilog) |
| Whole chip | `assemble_dc` | a whole-chip transient or harmonic-balance check |

## Install

On Linux with glibc (x64 or arm64) or on macOS 13 or later, run as your user (not as root):

```sh
curl -fsSL https://github.com/simra-tech/simra-agent/releases/latest/download/install.sh | sh
```

The installer needs curl or wget, tar, and sha256sum, shasum or openssl. It needs no Node.js and no npm.

1. It downloads the `simra` release for the machine and checks its SHA-256 hash against the hash in the installer.
2. It unpacks the release to `~/.local/share/simra/releases/<version>` and links `~/.local/bin/simra` to it.
3. If `~/.local/bin` is not on the `PATH`, it asks before it adds a marked block to your shell profile (zsh, bash or
   fish). Without a terminal, or with `CI` or `SIMRA_NO_MODIFY_PATH=1`, it prints the line instead.

It changes nothing else. Then run `simra` in a design folder.

- `simra update` installs the latest release. It keeps the previous release.
- `SIMRA_VERSION=<version>` installs that release. `SIMRA_HOME=<dir>` installs to `<dir>`, for example a scratch disk.
- `simra uninstall` removes the releases, the link and the profile block. Settings and logins stay in
  `~/.config/simra`.

The machine also needs the EDA tools that the adapters run (for example ngspice, KLayout and Python 3).

## Analytics and privacy

Analytics is off until you explicitly opt in. When you first start `simra` without arguments in a terminal,
it explains what sharing includes and asks for your choice. The default is **Keep analytics off**. Enter or
Escape keeps it off. Existing settings, API credentials and an old analytics identifier do not imply consent.
Headless runs never prompt and remain off unless you already saved an opt-in.

You can inspect or change your preference at any time:

1. Run `simra analytics status` to see your saved preference and whether analytics is active.
2. Run `simra analytics on` to opt in to the metadata described below.
3. Run `simra analytics off` to opt out. This also stops queued events in other running Simra processes from
   being sent once they observe the saved change. Requests already in progress may finish.

Your choice is saved in `analytics.json` in the Simra settings directory. Missing, unreadable or invalid
preferences mean off. Changing a preference sends no analytics event. To force analytics off for one command,
use `SIMRA_NO_ANALYTICS=1 simra`, or set it for your shell:

```sh
export SIMRA_NO_ANALYTICS=1
```

Add that line to `~/.zshrc` or `~/.bashrc` to keep it across terminal sessions. Simra also honors
`DO_NOT_TRACK=1`. Both variables override a saved opt-in without changing it. When analytics is off, Simra
creates no analytics identifier and starts no analytics client.

Analytics includes setup steps, CLI commands, session mode, public model/provider identifiers, token counts,
estimated or provider-reported costs, tool categories, adapter operations, durations and execution error flags.
Events also include the Simra version, OS, CPU architecture, run outcomes, exit codes and experiment wait counts.
Simra sends native PostHog AI traces, generations and tool spans. It excludes prompts, responses, thinking,
tool arguments and results, shell commands, file names, paths, file contents, circuit measurements, requirement
verdicts, PDK names, credentials and exception text. Custom model, provider, tool and adapter names are grouped
as `custom`.

A random installation identifier links usage across launches. It is stored in `analytics-id` in the Simra
settings directory (`~/.config/simra` by default, or `SIMRA_CODING_AGENT_DIR`). Session and trace identifiers are
also random. They are independent of pi's session files and design records. No PostHog person profile is
created. GeoIP enrichment is disabled. The receiving service still receives the network connection's IP address.

This repository's CI, Node tests, `NODE_ENV=test` runs and eval runner disable analytics. Headless CLI, print,
JSON and RPC sessions use the saved preference outside those runs, including in a user's own CI. Set either
opt-out variable before starting Simra to exclude your own benchmarks or automation. Delivery failures do not interrupt design work; delivery
is batched and shutdown waits at most two seconds. Events can be lost if a process is killed abruptly.

Source installs read `SIMRA_POSTHOG_PROJECT_TOKEN` and `SIMRA_POSTHOG_HOST` from the process environment.
An `.env` file is not loaded automatically. Release builds can embed public ingestion settings. A complete
runtime token/host pair overrides the bundled pair; an incomplete pair is ignored. Generic `POSTHOG_*`
environment variables are reserved for release builds. Ingestion settings alone do not enable analytics; saved opt-in is also required.
Without both ingestion settings, analytics is inactive. See [CONTRIBUTING.md](CONTRIBUTING.md#analytics)
for release configuration and the event API.

## Development

Requirements: Node.js 22.22 or later, and npm.

1. Clone the repository.
2. Run `npm ci`.
3. Run `npm test`.

The tests need no model, no API key and no network access after `npm ci`. The adapter tests need Python 3.6
or later. The integration test with ngspice runs only if `ngspice` is on the PATH; otherwise it is reported as
skipped. The tests of the klayout operations `query`, `diff` and `render` run only if the KLayout Python module is installed
(`pip install klayout`); otherwise they are reported as skipped. To also test a container image, set
`SIMRA_TEST_IMAGE` to an image with ngspice and Python, and `SIMRA_TEST_ENGINE` to `podman` (the default) or `docker`.

## The simra binary

The `simra` binary has the kernel CLI and pi with the Simra extension in one file, compiled with
[Bun](https://bun.com).

- The binary runs kernel commands such as `simra run`, `simra jobs` and `simra analytics` directly. Run `simra --help` for the full list.
- `simra update --extensions` and `simra update --models` update pi packages and model catalogs.
- All other arguments go to pi. `simra` without arguments starts the agent in the terminal.

Settings, logins and sessions are in `~/.config/simra` (`$XDG_CONFIG_HOME/simra`; set `SIMRA_CODING_AGENT_DIR` for
another folder). The settings of a project are in `.simra/` in the project.

The first start in a terminal, without a model login, shows a short welcome. Choose a model (DeepSeek V4.1 Flash:
low cost, reads images; or GPT-6.1 Sol: stronger) and paste its API key. To use another provider or a subscription,
type `/login` in simra. When a provider key is set in the environment (for example `DEEPSEEK_API_KEY`), there is no
welcome.

Once a day, `simra` checks for a newer release and shows `simra <version> is available: run simra update`. It does
not update itself. Set `SIMRA_NO_UPDATE_CHECK=1` to stop the check.

Behind a company proxy, set `HTTPS_PROXY`. `simra` and the installer trust the certificate authorities of the system.

### Build the binary

1. Run `npm ci`.
2. Run `sh packages/launcher/get-bun.sh <dir>`. It downloads the pinned Bun to `<dir>/bun` and checks its hash.
3. Run `BUN=<dir>/bun node packages/launcher/build.ts`. It writes the release folder `dist/simra-<os>-<cpu>/`. The
   binary reads its other files from this folder.
4. Run `SIMRA_BINARY=dist/simra-<os>-<cpu>/simra npm test`. Without `SIMRA_BINARY`, the binary tests are skipped.

## Environment image

`container/Containerfile` adds Node.js 22, pi (from the lockfile) and OpenCode to a pinned
[IIC-OSIC-TOOLS](https://github.com/iic-jku/iic-osic-tools) release, which has the open-source EDA tools and
PDKs. The agent and the tools can then run in one container on any machine with Docker or podman.

1. Pull the base image that `container/Containerfile` names.
2. Run `container/build.sh`. It builds the committed tree (HEAD) and prints the image tag.
3. Run `container/check.sh <tag>`. It prints the tool versions and runs `npm test` in the container.

Set `SIMRA_ENGINE=podman` to use podman instead of Docker.

## Run a simulation

From a plain command line:

1. Write a spec file, for example `run.json`:
   `{"adapter": "ngspice", "operation": "simulate", "purpose": "check the RC filter", "inputs": {"deck": "rc.spice"}}`
2. Run `npx simra run run.json` in the design root. It prints a summary: the records, the input files, the outputs
   (path and size), the measurements, and the errors and warnings.
3. Run `npx simra list` and `npx simra show <id>` to read the records. `simra show` prints the summary; add
   `--json` to print the records.

In pi:

1. Run `npx pi -e ./packages/pi-extension` in the design root.
2. Ask for a simulation. The agent calls `run_experiment` and cites the experiment id.

### Measurements of an ngspice run

The operation `simulate` of the ngspice adapter reads the `name = value` lines of the ngspice output (from `meas`,
`print` or `echo`). With the input `measurements` (`{name: unit}`) it reports these names; a name that the output
does not have is `missing`.

1. The last result of a name counts. A name with several values gives the last value and a warning. When the last
   result is a failed `meas` (for example in a second analysis), the measurement is `failed` with the value `null`,
   and the reason names the earlier value, which is not used. Give each analysis its own measurement names to keep
   each result.
2. The value is a plain number in the declared unit. A line with a text after the number, for example
   `vout = 2 mV`, is `failed` with the value `null`: the adapter does not read a unit or a scale from the text (it
   read this line as 2 V before). Print the plain number, for example `echo vout = $&vout` or `print vout`. The
   adapter accepts what `meas` prints after its value (`at=`, `targ=`, `trig=`, `from=`, `to=`) and the declared
   unit itself (`vout = 0.002 V` with the unit `V`).
3. A run in which ngspice aborts an analysis is `failed`, also when the `.control` block goes on and ngspice exits
   with code 0 (for example with `quit`). ngspice prints `<analysis> simulation(s) aborted` for it, for example
   when it finds no DC point. The first diagnostic names the log line. A value of such a run can be of an earlier
   analysis, so no requirement uses it. A convergence fallback that finds the point (gmin stepping, source
   stepping) is not a failure: the run is `completed` with its warnings.
4. Without the input `measurements`, the adapter reports each name of the output: the values, and each `meas`
   that failed, as `failed` with the value `null`. The memory report at the end of an ngspice batch run
   (`Stack = 0 bytes.`) is not a result.
5. When the run does not start (the deck or a library is not found, a wrong `params` or `temp_c`, no ngspice), each
   name of `measurements` is still in the response: value `null`, its unit, the status `failed` and the reason
   (`the run did not start: deck not found: ...`). `input_files` has the files that were found, with
   `complete: false`. The operation `monte_carlo` does the same for its statistics (`<name>.mean`, `.sigma`, ...).
6. An input of the wrong type is a `failed` run with a response, and the message names the input, for example
   `input 'measurements' must be an object {name: unit}, each unit a string or null` for a list of names (the names
   of the list are in the response, `failed` with the value `null`). The adapter checks the inputs object for each
   operation, `libs` (a list of `{path, section}`) for each operation that reads a deck, and each input of
   `simulate`, `operating_point`, `lint`, `monte_carlo` and `device_limits`. Before, such a request ended the
   adapter with a Python error and no response, and the run was `error`. An error in the adapter itself still ends
   it with a code that is not 0. Not checked yet: the own inputs of `assemble_dc`, `oscillator` and
   `probe_devices`, and the inputs of `device_budget`; a wrong type there still gives `error`.

## Run a long job

A run that takes minutes (for example a DRC or LVS deck of a large layout) can run detached. The run continues in
a supervisor process, also after the tool call or the command ends. Two independent runs (for example DRC and LVS)
can run at the same time.

From a plain command line:

1. Run `npx simra run --detach run.json`. The command prints the experiment id and the status `running`, and
   returns at once.
2. Run `npx simra wait <id> [<id>...]`. The command waits until each run ends, and prints the summary of each run.
   Add `--timeout-s <n>` to stop the wait after `n` seconds (default 3600). A run that did not end is shown as
   `still running`; the run continues. The command exits with 0 only when every run completed.

In pi:

1. The agent calls `run_experiment` with `detached: true`. The tool gives the id and the status `running`.
2. The agent calls `wait_experiments` with the ids. The call blocks until the runs end (or `timeout_s`, default
   3600 s) and gives the same summary as a blocking `run_experiment`, one block per id. The model does not use
   tokens while the call waits.

The prompt rules tell the agent to use these tools for long or independent runs, and not to poll with `sleep`,
`tail` or log reads.

The runner writes `status.json` in the experiment directory: the status (`running`, then the result status), the
start time, and the pid and host of the process that runs the experiment. When the process is gone and there is
no `result.json`, the next wait writes `result.json` with the status `error`. `simra inbox`, `simra list`,
`simra show <id>` and the inbox of the pi extension do the same for each such run of the design root, so a session
that does not know the id finds the run: a detached run is then in the inbox, with the status `error`. The error
line names the process and says that the run has no result. For a run that waited for the heavy-job lock, it also
says that the adapter did not start. Start the run again as a new experiment. The supervisor stops the adapter
at the timeout of the run (`timeout_s`, default 3600 s). On `SIGTERM`, it stops the adapter and records the run
as `cancelled`.

How a run is stopped (the timeout, an abort, `SIGTERM` to the supervisor):

- A local job. The adapter is the leader of a process group of its own. `status.json` has its pid in `adapter_pid`
  while it runs. The runner sends `SIGTERM` to the group, and `SIGKILL` after 10 s. So the tool that the adapter
  started stops with the adapter. The runner writes `result.json` when no process of the group is left. When a
  process is still there 5 s after `SIGKILL`, `result.json` has an error line that says so. A process that leaves the
  group (its own `setsid`) is not seen. A process that ended and that nobody reaped counts as there: run the kernel
  under an init process that reaps (in a container, `--init`).
- A container job. The process group has only the client of the engine (`podman run` or `docker run`). The tool runs
  in the container, under the engine. After the client ends, the runner asks the engine for the containers with the
  label `simra.experiment=<id>` and removes them (`rm -f`). When the engine does not answer, `result.json` has an
  error line that says that this check did not run.
- A wait that finds the process of a run gone sends `SIGTERM` to the process group of the adapter. It does not
  remove a container.
- The adapter is not in the process group of the terminal. While an adapter runs, the runner passes `SIGINT`,
  `SIGTERM` and `SIGHUP` that it gets on to the group of the adapter. So Ctrl-C on `simra run` still stops the tool.

An experiment runs one time. `simra run --detached-worker <dir>` is the internal command of the supervisor. A second
call for a run that ended starts no adapter and writes no record: it exits with 0 when the stored result is
`completed`, else with 1. A second call for a run that did not end fails with `experiment <id> has a supervisor
already`, and changes nothing. To run again, start a new experiment.

A blocking run is `cancelled` when its caller aborts it (the abort signal of `runExperiment`, a stopped tool call in
pi). When the caller aborted before the adapter started, the adapter does not start. The run still gets its records:
`result.json` has the status `cancelled` and the line `the run was cancelled before the adapter started: the adapter
did not start`.

### Heavy jobs: one at a time

A heavy job is a run that uses most of a machine: a place and route step, a full flow, a large DRC or extraction
deck. Two heavy jobs at the same time make both slow, or one stops for lack of memory. The kernel has one heavy-job
lock for each machine. A heavy job runs only while it holds the lock.

1. Mark the run as heavy: `"heavy": true` in the run specification (`simra run`, `simra jobs`), or `heavy: true` in
   `run_experiment` or in a job of `run_jobs`. To make an operation heavy for all runs of a design root, add it to
   `heavy_operations` in `simra.config.json` or `simra.local.json`, for example
   `"heavy_operations": ["librelane.replay", "klayout.*"]`.
2. Start the run detached. When the lock is not free, the run has the status `queued` in `status.json`, with the
   holder of the lock in `waiting_for`. The adapter starts when the lock is free. The waiting runs start in the order
   of their arrival.
3. Do other work. Do not wait in a loop. When the run ends, it is in the inbox (see below).

The lock is the path `~/.simra/heavy.lock`, or the path in the variable `SIMRA_HEAVY_LOCK`. Set the variable to the
lock directory that the other tools of the machine use, so that all of them use one lock. The path is that of the
process that starts the run: a variable in the `env` of an environment does not give a run another lock. A tool
that takes the lock with `mkdir` and this code exclude each other: each fails when the path exists. This code
takes the lock with a
symbolic link to its owner directory (in `<lock>.owners`), so the lock and its `owner.json` appear in one step. The
record has the process id, the host, the experiment, the design root and the processes of the job. The queue is the
directory `<lock>.queue`, with one file for each waiting run. The lock needs symbolic links (Linux, macOS).

- A lock that is not a link of this code (a directory without `owner.json`) is the lock of another tool. The queue
  waits for it and never removes it.
- A lock whose owner is a process of this host that is gone is removed by the first run of the queue, when no
  process of the job runs: not the adapter, not a process of the process group of the adapter, not a container with
  the label of the experiment. A supervisor that is killed leaves its adapter running; the lock stays until the
  adapter and the processes that it started end.
- A container engine that does not answer leaves the state of the container not known: the lock stays, and the next
  try asks again. When the lock stays for this reason and no container can run, remove the lock by hand.
- A process that is killed while it takes or gives back the lock leaves no lock without an owner record.
- A run that is stopped or that times out keeps the lock until no process of the process group of its adapter is
  left, and until its container is removed. The tool of a stopped local job does not run at the same time as the
  next heavy job. When a process of the group is still there after `SIGKILL`, or the removal of the container fails,
  the lock stays (marked in `owner.json`) until the group is empty and the engine reports no container of the
  experiment, and `result.json` has an error line that says so.
- A lock directory of the earlier format of this code (a directory with an `owner.json` of this code) of a process
  that is gone is taken over in the same way.
- The watchdog of a run (`timeout_s`) starts when the adapter starts. The time in the queue has no limit.
- `experiment.json` has the hash of each file of the adapter, from the time of the submit. When the adapter is about
  to start, the runner hashes the files again. An adapter that changed while the run waited does not start: the run
  ends with the status `error` and the line `the adapter did not start: an adapter file changed after the experiment
  was recorded (<file>: recorded sha256:..., now sha256:...)`. Start the run again. This check runs for every run,
  also without a queue.
- `SIGTERM` to the supervisor of a queued run records the run as `cancelled`. The adapter does not start.
- The summary of the run gives the time in the queue (`heavy job: waited 412.0 s for the heavy-job lock`), and
  `result.json` has it in `queued_s`.

`npx simra inbox` prints the state of the lock and its queue.

### Inbox

A detached run that ends writes a marker file, `simra/inbox/<id>.json`, in the design root. (A decision that waits
for the owner has a marker there too; see [Decisions](#decisions).) The marker stays until
the result is read: by a wait (`simra wait`, `wait_experiments`, `simra jobs`, `run_jobs`) or by `simra show <id>`.
So a session that did other work, or a new session, finds the runs that ended. A detached run whose supervisor is
gone (killed, or lost in a restart of the machine) has no marker from its supervisor: the read of the inbox writes
its `error` result and its marker.

From a plain command line, run `npx simra inbox`. The command prints one line for each ended run whose result was
not read, and the state of the heavy-job lock:

```
inbox: 1 detached run ended and its result was not read
  20261127-101530-4be2c1 librelane.replay: completed, ended 2026-11-27T10:22:41.512Z, heavy job (hold repair, second pass)
read: simra wait <id> [<id>...]
heavy-job lock /home/user/.simra/heavy.lock: free
```

In pi, the extension reads the inbox:

1. After each tool call, the result gets a note for each run that ended (`Simra inbox: ...`), one time for each run.
2. When the agent ends its work and a run is in the inbox, the session gets one more turn with the note.
3. When the session is idle, the extension looks at the inbox every 10 s (`SIMRA_INBOX_POLL_S`) and starts a turn
   with the note. `SIMRA_INBOX_WAKE=off` stops this.

The note names the ids for `wait_experiments`, which gives the summaries and takes the runs out of the inbox. The
idle wake needs a session that stays open (the terminal UI or the RPC mode). A session that ended finds the runs in
the inbox at its next start.

### Run N jobs and wait

For many independent runs (corners, sweep points, seeds), one call starts them all and waits for all of them:
`run_jobs` (pi) or `simra jobs <jobs.json>` (CLI). `jobs.json` is a list of run specifications, the same as for
`simra run`, or `{"jobs": [...]}`.

1. Give a CPU pool with `cpus` (pi) or `--cpus` (CLI), for example `122-125`. The pool is split into slots of equal
   size, one job per slot at a time; `parallel` sets the number of slots. Each job runs pinned to the CPUs of its slot.
   Without a pool, `parallel` jobs (default 4) run at the same time with the CPUs of their environment.
2. Give each job a watchdog with `timeout_s` (default 3600 s). A job without a result in that time is stopped, its
   container is removed (by the label `simra.experiment=<id>`), and its status is `timeout`.
3. Read the result: one line per job with its status, experiment id, CPUs, runtime, exit code and log paths, then the
   counts. The CLI exits with 0 only when every job completed.

The wait reads the experiment records (`result.json`, and `status.json` with the process id). It never matches
process names, so it cannot wait on its own command line. `wait_timeout_s` (pi) or `--timeout-s` (CLI) ends the wait
early: a started job continues (wait for it with `wait_experiments`), and a job that did not start is `not_started`
and never runs.

When an experiment starts, the summary gets one line with the runtimes of the earlier runs, for example
`estimate: earlier runs of klayout drc on this design took 391.8 to 427.7 s (2 runs)`. The line uses the
completed runs in `simra/experiments` of the design root with the same adapter, the same operation and the same
input `rule_set`, that ended before the new run started. It gives only the shortest runtime, the longest runtime
and the number of runs. When there is no such run, there is no line.

The `simulate` operation of the ngspice adapter takes two optional inputs for the condition of a run:

- `params`: an object `{name: value}`. Each entry becomes a `.param name=value` line after the deck. A number is
  written as a number. A string is written as is, for example `"2p"` or `"{vdd/2}"`.
- `temp_c`: a number. It becomes a `.temp` line after the deck.

ngspice uses the last `.param` line of a name and the last `.temp` line, so these lines replace the values in the
deck. The adapter does not use `.option temp=`, because it does not replace a `.temp` line of the deck.

The design root is the nearest directory upward with `simra.config.json`. It defines the execution
environments. Put machine-specific settings (image ID, CPU list) in `simra.local.json`, which git ignores.
See [examples/ota-sg13g2](examples/ota-sg13g2/README.md).

## Device-class probe

A simulator can lack a model of a PDK, or read it with a parameter that it ignores. Find this before a campaign, not
during it. `npx simra probe --pdk <name>` runs one small DC deck per device class of the technology pack in ngspice and
in Xyce (two jobs of [Run N jobs and wait](#run-n-jobs-and-wait); add `--environment` and `--cpus`). It prints one
line per class with one column per simulator:

- `simulates`: the operating point converged, and the DC current of the probe source is a number;
- `parses`: the simulator read the netlist, but the analysis gave no value;
- `fails`: the simulator did not read the netlist (a model gap), with the first error and its file and line;
- `not run`: the class did not end in its time.

Then it lists the reasons, the classes where the simulators disagree by more than 1 % on the probe current, and the
fidelity warnings (for example a model parameter that Xyce ignores). `--json` prints the table. The decks come from
the section `device_probe` of the pack (see [technologies/README.md](technologies/README.md)).

The table of IHP SG13G2 (ngspice 46, Xyce 7.10, simulated in the environment image) is a test fixture,
[test/fixtures/device-probe/ihp-sg13g2.json](test/fixtures/device-probe/ihp-sg13g2.json):

| Classes | ngspice | Xyce |
| --- | --- | --- |
| MOS LV and HV, NMOS and PMOS (PSP 103) | simulates | fails: Xyce rejects the PSP 103 card (`Unrecognized parameter D`) |
| HV varactor | simulates | fails: the Xyce library does not define `sg13_hv_svaricap` |
| poly resistors rsil, rppd, rhigh (r3_cmc) | simulates | fails: Xyce rejects the r3_cmc card (`Unrecognized parameter 1`) |
| HBT npn13G2, npn13G2l, npn13G2v, pnpMPA | simulates | simulates; the currents agree within 0.2 %; Xyce ignores the safe-operating parameters |
| MIM capacitors cap_cmim, cap_rfcmim | simulates | simulates |
| diodes dantenna, dpantenna, schottky_nbl1, diodevdd_2kv | simulates | simulates; the antenna diode currents differ by 27 % to 38 % |

## EM S-parameters

`npx simra em <inputs.json>` gives the S-parameters of a layout cell with openEMS. The inputs are those of the
operation `simulate` of the [openems adapter](adapters/openems/README.md): the GDS, the cell, the openEMS stackup
XML of the PDK, the lumped ports and the band. Add `--environment`, `--cpus` and `--timeout-s` (the wall time of each
port job).

1. The command starts one `simulate` job per port, with only that port excited, as
   [Run N jobs and wait](#run-n-jobs-and-wait). Each job runs headless and detached on its slot of the CPU pool.
2. When every port job is complete, a `merge` job writes `<cell>.s<N>p` (role `touchstone`). The kernel adds its
   summary, and the requirement kinds `s_db` and `mu` can read it.
3. A port job that failed, timed out, or did not reach the end criterion of openEMS stops the merge. The command then
   names the job and the reason, and gives no Touchstone file.

In pi, the tool `em_sparameters` does the same and lists every S_ij in dB and degrees at the frequencies of
`report_at_hz`. Input `deembed` moves port reference planes (see the [openems adapter](adapters/openems/README.md)).
`npx simra snp-diff <a.sNp> <b.sNp> [--band <lo,hi>]` compares two Touchstone files: per S_ij the largest difference in
dB, in degrees and of |S|, at the frequencies that both files have. Entries below -40 dB in both files get no dB or
degree difference (only |dS|).

The end criterion is the check of an FDTD run: the field energy must fall by `end_criteria_db` (default -40 dB). A
run that stops at `max_timesteps` with the energy at a plateau can give S-parameters that look correct. The adapter
records `end_criteria_reached_p<k>` and `energy_end_db_p<k>` and reports such a run as failed.

The default boundaries are PML on the sides and the top and PEC at the bottom. With first-order MUR boundaries, a
microstrip on the IHP SG13G2 stackup stays at an energy plateau of -13 dB to -18 dB and never reaches the end
criterion.

A longer line can also stay above the end criterion with PML (simulated, openEMS 0.37, one-port runs of 60000 time
steps, `margin_um` 200): a 600 um line reaches -41.0 dB, a 700 um line stays at -26 dB and an 800 um line at -20 dB.
The 800 um line reaches -40.0 dB with `margin_um` 400, and -41.2 dB with PML also at the bottom. The mesh at the ports
is the same for all lengths. A wave in the substrate that the side PML at 200 um does not absorb is the probable
cause; the workaround registry entry `openems-sg13g2-long-line-decay` gives the workaround (a larger margin).

The container test is one real run: a TopMetal2 line (300 um x 18 um) over a Metal1 ground on the IHP SG13G2 stackup,
1 GHz to 60 GHz, two port jobs on 4 CPUs (see [test/openems-container.test.mjs](test/openems-container.test.mjs)).
Result (openEMS 0.37, simulated): each port run reaches -40.5 dB after 16450 time steps on 68952 cells, in 16.5 s. At
60 GHz |S11| is -32.7 dB and |S21| is -0.164 dB; S21 equals S12 within 0.05 dB over the band. A second container
test checks the de-embedding: the 600 um line with 150 um removed at each port equals the 300 um line.

Validation against a stored multi-layer model (simulated, openEMS 0.37, both runs). The structure is a three-port
on-chip junction: a TopMetal2 line over a slotted Metal1/Metal2 ground with 70 Via1 cuts, homogenised metal-fill
slabs, a 400 um x 400 um die, 1 GHz to 400 GHz, end criterion -50 dB. The reference is the result of an independent
openEMS script with the same stackup and the same slab values. `simra em` used the inputs `faces`, port widths,
`merge_um` (Via1), `cut` (Metal1 and Metal2 datatype 24), `slabs` and `die`; 757350 cells, three port jobs on 4 CPUs,
each at -50 dB after 66930 to 77794 time steps, 1080 s in total. `simra snp-diff`, 400 common points:

| entries | 1 GHz to 200 GHz | 1 GHz to 400 GHz |
| --- | --- | --- |
| transmission (S21, S31, S32 and the reverse) | max 0.40 dB, 1.6 deg | max 0.41 dB, 3.2 deg |
| reflection (S11, S22, S33; about -10 dB) | max 0.69 dB, 8.5 deg | max 0.73 dB, 8.5 deg |
| largest difference of the complex value, any entry | 0.050 | 0.050 |

Without `cut`, the slits of the ground are solid metal, and the reflections differ by 1.1 dB to 1.2 dB at every
frequency from 1 GHz (transmission 0.47 dB). With `cut`, the metal areas are equal to those of the reference model.
The remaining reflection difference is 0.2 dB at 1 GHz and rises with frequency to 0.7 dB. Three known model
differences were tested one at a time (simulated, openEMS 0.37, 1 GHz to 400 GHz, maximum reflection difference to
the reference):

| change | S11 | S22 | S33 | result |
| --- | --- | --- | --- | --- |
| none (the run above) | 0.73 dB | 0.64 dB | 0.68 dB | |
| reciprocity: mean of S_ij and S_ji, as the reference | 0.73 dB | 0.64 dB | 0.68 dB | excluded: it changes no S_ii; max \|S_ij - S_ji\| is 0.005 |
| Via1 conductivity factor 0.1003 (`via_fill`), as the reference (0.108 before) | 0.76 dB | 0.66 dB | 0.71 dB | excluded: 0.03 dB or less change |
| `min_cell_um` 1.5 (631680 cells), near the reference mesh | 0.73 dB | 0.43 dB | 0.66 dB | explains a part of S22 only |

The cause of the S11 and S33 difference is not established. The refined region of the reference at the line was not
tried.

## Workaround registry

A simulator can fail a device class of a PDK or an analysis, sometimes with no message. The registry holds each known
gap with the stated workaround, as data: `workarounds/<simulator>/<pdk>.json`, and `workarounds/<simulator>/any.json`
for gaps that do not depend on the PDK. Each entry has an id, where it applies (device classes of the device-class
probe, analyses, operations), the gap, the symptom, the workaround, the evidence and a status:

- `worked_around`: the workaround was used and checked;
- `proposed`: the workaround is not yet used;
- `open`: there is no workaround (use another simulator).

The agent sees the entries of an adapter and its PDK (the `pdk` input or the `PDK` variable of the environment) with
the first result of that adapter in a session (`run_experiment`, `run_jobs`, `em_sparameters`). The tool `workarounds`
and `npx simra workarounds [--simulator <name>] [--pdk <name>]` list them. A test checks that each class that a
simulator fails in the stored device-class probe has an entry.

| Simulator | PDK | Entries |
| --- | --- | --- |
| Xyce 7.10 | IHP SG13G2 | PSP 103 MOS (open), r3_cmc poly resistors, HV varactor subcircuit, HBT transit time with dtemp |
| Xyce 7.10 | any | no autonomous HB or HB noise, .step with HB, YLIN outside HB, .temp ignored |
| ngspice 46 | IHP SG13G2 | KLU on a large mixed deck, Monte Carlo DC with reltol 1e-4, HBT self-heating, antenna diode step |
| ngspice 46 | any | pulse with PW = 0, trnoise with a round step, trnoise current source, threads in a container, .pss |
| LibreLane 3.1.0.dev2 and 3.1.0.dev6 | any | timing steps in the layout analyse one corner, integer clock tree derate (open), empty step log, two OpenROAD builds, extraction with layer resistance from the technology LEF, a corner that the run did not analyse has no number |
| OpenROAD 26Q1-1024 and 26Q4, OpenSTA 2.7.0, 3.1.0 and 3.2.0 | any | hold repair stops after one pass, `signed` in a netlist, `link_design` with a name that the netlist does not have, timing before the placement is not a result, `extract_parasitics -lef_res` |
| Yosys 0.67 and 0.71 | any | `abc -D` without `-constr` has no effect (open), `signed` in the written netlist, `$paramod` module names |
| Verilator 5.050 | any | no trace of names that start with an underscore |
| openEMS 0.37 | any | MUR energy plateau, thin dielectric time step, headless runs |

## Connection table

Integration finds mismatches late when each block keeps its own idea of its pins, bias and controls. The connection
table (schema `simra.connections/0`) is the interface of the chip, written before the block work:

- `supplies`: name, voltage and tolerance, and `range_v` ([low, high]) for a supply with a stated range (a
  programmable regulator); a block simulated at any voltage in the range passes;
- `blocks.<block>.pins.<pin>`: the net and the kind (`supply`, `ground`, `bias`, `bias_out`, `control`, `signal`). A bias
  need has its current or voltage, tolerance (or `range`, [low, high], which replaces it), temperature behaviour (`constant`, `ptat`, `ctat`) and its provider
  (`<block>.<pin>`, a `bias_out` pin on the same net). A control pin names a control;
- `controls.<name>`: bits, encoding (`binary`, `thermometer`, `one_hot`, `gray`), active level, reset value and logic
  level.

Each block keeps a block interface record (schema `simra.block_interface/0`): its netlist and subcircuit, and the supply
voltages, bias values and control encodings that its own simulations used. The gate in `requirements.json`:

```json
"gates": { "connections": { "table": "../spec/connections.json", "block": "div", "interface": "interface.json" } }
```

gives one verdict row per item (requirement `gate connections <block>`):

1. the pins of the `.subckt` line against the pins of the table (missing and extra pins);
2. each supply pin: the simulated voltage against the supply of its net;
3. each bias need: the simulated value inside the tolerance of the table, and the temperature behaviour;
4. each control: bits, encoding, active level and reset value;
5. a bias need or a control of the block that is not in the table;
6. the problems of the table for this block: a need without a provider, a provider with another value or temperature
   behaviour, a control without a definition, a bias output that no other pin uses.

A block without a record gets a row that is not run, so the check is never a pass. A record that does not state a
value (a supply voltage, a temperature behaviour) gives a row that is not run, not a fail.
`npx simra connections --table <file>` checks the whole table; add `--block <name> --interface <file>` for one block.

Result on a real chip (17 instances, 919 pins, 88 control fields; fixture
[chip17.json](packages/kernel/test/fixtures/connections/chip17.json)). The table was converted from the chip's
interface specification (bias values, control widths) and its top netlist (pins, nets, register map); the records
from the testbench sources of each block, its control files and its subcircuit lines. The gate gave 6 distinct
mismatches:

| Mismatch | Instance and pin | Reading |
| --- | --- | --- |
| bias output without a consumer | `xbias.vref_f` | an open item of the chip's own list |
| control width 4 bits in the specification, 5 in the block | `xbias.pa_t0` to `pa_t4` | stale specification row |
| high-pass and gain codes: 3-bit binary in the specification, 7 and 6 one-hot lines in the block | `xif.hp0` to `hp6`, `xif.pg0` to `pg5` | stale specification row |
| mixer reference 1.0 mA +-5 % in the specification, 1.1 mA in the block | `xmixi.m1_m`, `xmixq.m1_m` | stale specification row |
| LO bias 2.25 V in the specification, 1.95 V in the block | `xmixi.vblo`, `xmixq.vblo` | stale specification row |
| PA supply simulated at 0.75 V, the net is 0.90 V | `xpa.vccpa` | a range supply (0.70 V to 1.10 V): with `range_v` in the table, this row passes |

The first five go to the chip as stale rows of its connection file.

The chip's own list of open mismatches has six items. The gate finds the unused output and the stale specification
rows. It does not find, by design, the items that are not pins, values or encodings: an ideal source inside a cell, a
missing DC path in an EM fit, ESD and ideal resistors, one ground for all blocks, ideal port resistors, and a count
of reference channels.

## Add a PDK

A technology pack holds the facts of one PDK for the adapters (see [technologies/README.md](technologies/README.md)).
A pack for a PDK that is not in this repository is site data: it fits the kit version of the site. An adapter that
has the operations `pack_propose` and `pack_check` (see [CONTRIBUTING.md](CONTRIBUTING.md)) makes the pack from the
kit. To add a PDK:

1. Run `npx simra pack init --pdk <name> --pdk-root <kit directory>` in the design root. Add `--adapter <name>` when
   more than one adapter has `pack_propose`. Add `--inputs '<json>'` for more inputs of the adapter, for example
   `'{"vdd_v": 0.8}'`.
2. Read the report. Each fact has its source and a confidence (`sure`, `guess` or `todo`). Answer the open
   questions. The run is a normal experiment record; `npx simra show <id>` prints it again.
3. Run the command again with `--write`. In a terminal, the command also asks before it writes. It writes the pack to
   `<dir>/<pdk>/technology.json`. `<dir>` is `--dir`, else the first entry of `technology_dirs`, else
   `${XDG_DATA_HOME:-~/.local/share}/simra/technologies`. It never overwrites a pack file.
4. When the command says so, add the directory to `technology_dirs` of `simra.config.json` or `simra.local.json`.
5. Edit the pack file for the answers of step 2.
6. Run `npx simra pack check --pdk <name>`. It prints `pass`, `fail` (with the failure class) or `not run` (with the
   reason) for each check of the adapter.

Two packs with the same PDK name or pack name in the technology directories are an error. `simra pack check`
names both files.

## Files of record

A verdict is about the file that it ran on. When the file changes after the run, the verdict is stale. The kernel
reads the hashes of the input files in the records back, and compares them with the files in the design root.

A file of record is an input file of an experiment in the design root, with a role other than `deck`,
`technology` and `model`. For the klayout adapter, these are the layout (`layout`) and the reference netlist
(`netlist`).

1. The summary of an experiment (`run_experiment`, `wait_experiments`, `simra run`, `simra wait`, `simra show`)
   gives one line after the input files for each file of record that changed after the run, for example
   `STALE: layout block.gds changed after this run (now sha256:3f2a9c01b7d4)`.
2. The design record gives one block per file of record: the path, the current sha256, the last git commit of the
   file (when git tracks it), then one line per experiment that used the file. Current experiments come first,
   the most recent first. A stale experiment has the note `(stale: ran on sha256:<hash>)`. A file without a
   current experiment has the line `no check on the current file`.
3. Run `npx simra record` to print the design record, or `npx simra record block.gds` for one file. In pi, the agent
   calls `design_record` (optional `paths`).

Example:

```
layout block.gds sha256:3f2a9c01b7d4
  git 8d1e5a7c2b90 block: widen the vdd bus
  20261103-101530-4be2c1 klayout drc [full] completed markers=0 rules_violated=0
  20261103-100212-a0f3d9 klayout lvs completed match=1 unmatched_devices=0 unmatched_nets=0 (stale: ran on sha256:91c04e6a2f18)
netlist block.spice sha256:c7b2e0d4a611
  git 1f0a3b6c9d22 block: first version
  20261103-100212-a0f3d9 klayout lvs completed match=1 unmatched_devices=0 unmatched_nets=0
```

The record shows at most 6 experiments per file, and one line with the count of the others. Each line gives the
first 3 measurements of the run, without the runtime. The record runs no tool. It reads `simra/experiments` and
hashes the files of record.

In pi, the prompt rules tell the agent to confirm with `design_record` that a check is current before it reports
the check, and to rerun a stale check. When a file of record changed under the agent (another commit, another
process), the agent reads the new version and applies its change to it. It does not overwrite the file with its own
earlier copy.

## Pass rule

A pass rule is the rule that decides if a run passes: a limit, a list of corners, a file with acceptance criteria.
A rule that is written after the result can be fitted to the result. The kernel records the rule before the run
starts.

1. Give the rule with the run: `"pass_rule": {"text": "setup slack >= 0 ns at every corner, with extracted wires"}`
   or `"pass_rule": {"file": "signoff/pass.md"}` in the run specification (`simra run`, `simra jobs`), or the
   parameter `pass_rule` of `run_experiment` and of a job of `run_jobs`. A file must be in the design root.
2. Optional: give the rule an `id`, for example `"id": "timing"`. The id joins the runs that answer the same
   question. A file rule without id is joined by its path.
3. Read the summary. It has one line with the rule and its hash, for example
   `pass rule: file signoff/pass.md sha256:3f2a9c01b7d4, recorded 2026-11-27T10:15:30.120Z (before the run)`.

The runner writes the rule and its sha256 to `pass_rule` in `experiment.json`, before the adapter starts: the text,
or the path, the size and (for a text file of at most 64 kB) the content of the file. It copies the sha256 to
`pass_rule_sha256` in `result.json`. A rule file that is not there or cannot be read stops the run before it starts.
The hash is the hash of the bytes that the runner read. A run without a pass rule gets `"pass_rule_sha256": null` in
`result.json`: the result says that the run started without a rule.

The words in brackets at the end of the summary line say what the records show:

- `(before the run)`: `result.json` has the hash of this rule, or the run has no result yet.
- `(the record changed after the run started)`: a `PASS RULE CHANGED:` line follows and gives the reason.
- `(not verified: result.json has no copy of the hash)`: `result.json` has no field `pass_rule_sha256`. A kernel
  before this field was written for every run wrote none for a run without a rule, and a result that a wait writes
  for a run whose process is gone has none. Then nothing shows that the run started with this rule.

The summary gives a line `PASS RULE CHANGED:` in these cases:

- An earlier run with a result used another rule under the same id or file path. The record of the new run lists
  these runs in `pass_rule.changed_after_results`.
- The rule file changed after the run started, or it cannot be read now (then the check did not run, and the line
  says so).
- The rule in `experiment.json` does not agree with its recorded hash, or with the hash in `result.json`.
- `experiment.json` has no pass rule, and `result.json` has the hash of one: the rule was removed from the record.
- `experiment.json` has a pass rule, and `result.json` says that the run started without one (`null`): the rule was
  added to the record after the run started.
- The pass rule has a time (`recorded_at`) after the time of `experiment.json` (`created_at`): the rule was added to
  the record later. The runner records the rule first.

The flag is a statement, not a stop: a rule can change for a good reason. Then the report must say so, and the
earlier results must be judged again with the new rule or run again. The kernel does not apply the rule. For limits
that the kernel applies, use [requirements](#check-requirements); a check records the hash of its requirements
file.

## Decisions

In a long automatic session, an agent takes decisions: which variant stays, which rule decides a pass, an estimate in
the place of a tool result, the start of a long run, what a result means for a claim. A result table does not show
which lines were decisions. A decision record does. The agent writes it at the moment it decides.

A decision has a class:

| Class | The decision | What happens |
| --- | --- | --- |
| A | changes the scope, the cost, the schedule, an external claim or a number that a third party will see | It waits for the owner (status `waiting for owner`). A run that cites it does not start. |
| B | is a technical direction that is costly to reverse | The work continues. The owner sees the decision in the digest. |
| C | is routine | It is in the log only. |

Record a decision from a plain command line:

1. Write the decision as JSON:
   ```json
   {
     "class": "A",
     "statement": "Start the full flow of the block for about 6 hours",
     "alternative": "run the flow to the global route only (10 minutes)",
     "why": "the timing with extracted wires needs the detailed route",
     "reverse": "stop the run; the hours that it used are lost",
     "evidence": ["reports/grt_timing.txt"],
     "affects": ["file:runs/full", "claim:the block meets its clock period"]
   }
   ```
2. Run `npx simra decide decision.json`. The command writes `simra/decisions/<id>.json` and prints the record. For
   class A it prints `STOP` and exits with 3. For class B and C it exits with 0.
3. For class A: do not act on the decision. Do work that does not depend on it, and name the decision in the report.

The fields:

- `statement`, `why`: required. `alternative` (the alternative that was not taken) and `reverse` (how to reverse the
  decision, and what that costs): required for class A and B.
- `evidence`: files of the design root, or ids of experiments or checks. The record has the sha256 of each file. A path
  to no file stops the record, and so does a link to a file outside the design root.
- `affects`: required for class A and B. Each entry is `kind:ref` or `{"kind": ..., "ref": ...}`. The kinds are
  `experiment` and `check` (a record id), `pass_rule` (its id or file), `file` (a file or a directory of the design
  root; `.` is the root), `requirement` and `assumption` (an id of `requirements.json`), and `claim` (a statement for a
  reader outside the project, as text). An experiment or a check that is named must be there, with its full id.
- The class has a floor. A decision with a `claim` is class A. A decision with a `pass_rule`, a `requirement` or an
  `assumption` is class B or A.

A result rests on a decision in two ways:

- The run cites it: `"decisions": ["<id>"]` in the run specification (`simra run`, `simra jobs`), or the parameter
  `decisions` of `run_experiment` and of a job of `run_jobs`. For `simra check`, an experiment of `requirements.json`
  has the field: `"experiments": {"ac": {..., "decisions": ["<id>"]}}`. The runner writes the ids to
  `experiment.json`. The run does not start when a cited class A decision waits for the owner, when the owner reversed
  a cited decision, or when the record of a cited decision cannot be read. The runner checks this two times: when the
  run is recorded, and again when the adapter is about to start (a run can wait in the queue of the
  [heavy-job lock](#heavy-jobs-one-at-a-time) while the owner answers). A check does not start a run when one of its
  experiments cites such a decision.
- The decision names it in `affects`: an experiment, a check, the runs with a pass rule (by its id or its file), the
  runs that read a file, the checks with a requirement or an assumption (a scored row or a reported row). A check
  rests on a decision when one of its experiments does.

A check reads `affects` before it starts a run. A class A decision that waits for the owner holds what it names:

- A `requirement` or an `assumption`: the rows that have it are `not_run`, and the reason names the decision. A run
  that only such rows read does not start, and neither does the run of the [operating-limit gate](#operating-limit-gate)
  of its experiment. The other rows run. The check is `incomplete`, and `simra check` exits with 1.
- A `file` that the check reads (the requirements file, the design file of the netlist gate, a path in the inputs of an
  experiment of the check): the check does not start, as for a cited decision. A selection (`--only`) that does not
  read the file runs.

The check knows a requirement, an assumption and these files before a run. It does not know the files that an adapter
reads and reports only in its result (`input_files`): for these, the line `UNCONFIRMED DECISION` of the summary is the
only sign. A decision record that cannot be read holds no row.

The summary of such a result (`simra show`, `simra wait`, `run_experiment`, `wait_experiments`, and the summary of a
check) has one of these lines:

```
UNCONFIRMED DECISION: this result rests on decision 20261128-101530-3fa2c1 (class A, waiting for owner since 2026-11-28T10:15:30.120Z): "Start the full flow of the block for about 6 hours". The owner did not confirm it.
DECISION REVERSED: the owner (owner) reversed decision 20261128-101530-3fa2c1 on 2026-11-28T11:02:00.000Z: "...". This result depended on it. Do not use it for a claim.
DECISION CHANGED: the owner (owner) changed decision 20261128-101530-3fa2c1 on 2026-11-28T11:02:00.000Z: now "...". This result depended on the earlier statement. Judge it again, or run again.
```

An answer that comes while a check runs marks the check too. The verdict is not there at that time, so the list of
the answer (`marked`) cannot have the check. The summary decides from the records: a check that started before a
`changed` or `reversed` answer (`started_at`) and that depends on the decision has the line, through a run that it
used, a requirement, an assumption or a file. A check that starts after the answer has no line. `npx simra check`
exits with 1 when the summary of its check has a decision line, also when the status is `pass`.

A line is a statement, as `PASS RULE CHANGED` is. It does not change the status of a run or of a check. A later
answer does not take a line away: a result that a `changed` answer marked keeps `DECISION CHANGED` after the owner
confirms the new statement, and the line then ends with the last answer. A run that
cites a decision also has a line `decision: <id> class B, adopted by policy (no answer of the owner): "..."`, so
"adopted by policy" is never read as "confirmed by the owner".

The owner answers a decision:

1. Run `npx simra decision answer <id> confirmed --by <name>`. The other answers are `changed` (with
   `--statement "<the statement of the owner>"`) and `reversed`. `--note <text>` adds a note. The id can be the 6
   characters at its end.
2. In a pi session, type `/decision <id> confirmed|changed|reversed [text]`. `/decision` alone shows the decisions that
   wait, and the record files that cannot be read.

The answer is added to the record (`answers`: the answer, the time, the name, a note, and how it arrived). The status
of the decision is its last answer. The statement of a `changed` answer holds until the owner changes it again. A
`changed` or `reversed` answer lists the results that depended on the decision at that time (`marked`), and their
summaries get the line. A run without a result at that time is in the list with `no_result`: it is not counted as a
result, and its later result has the line. A result of a run that starts after the answer is not marked. The agent
has no tool that answers. An answer from the command line records if it came from a terminal. When a shell command
of the agent records an answer that did not come from a terminal, the pi extension adds a note to the result of the
command. The note follows the record, not the text of the command.

Two answers at the same time are recorded one after the other. A writer holds the lock `<record>.lock` (a symbolic
link that names its process). A lock is taken over only when its process is gone, never for its age. When the lock
cannot be had in 5 seconds, the command stops with an error and writes nothing.

A record that is not complete is not read: for example a record without its status, or with a status that does not
follow from its class and its answers. `simra digest`, `simra decision list`, `/decision` and the tool `decisions`
name the file with the line `DECISION RECORD NOT READ`, and a run that cites the decision does not start. Such a
record can be a class A decision that waits for the owner. So a list with this line does not say that no decision is
recorded, and `/decision` says "no class A decision waits for the owner among the records that can be read". A
command with the id of such a record says that the record cannot be read; it does not say that the decision is not in
`simra/decisions`. Repair the record, or record the decision again.

Other commands: `npx simra decision list [--class A,B] [--status waiting] [--since 24h]` and `npx simra decision show
<id>` (the record, the evidence that changed after the decision, the results that rest on it now). In pi, the tools
are `record_decision` and `decisions`.

A class A decision that waits has a marker in the [inbox](#inbox), `simra/inbox/decision-<id>.json`. The answer of the
owner removes it and writes `simra/inbox/answer-<id>.json`, which stays until the decision is read (`simra decision
show`, tool `decisions`). `npx simra inbox` prints both. What the inbox says comes from the records: a decision that
waits is named also when its marker is lost, and an answer is named with the last answer of the record. A read takes
out the answer that it showed; a newer answer stays. In pi, the inbox note names a decision that waits and an
answer one time for each session, and an idle session starts a turn with the note. So a session that coordinates
other agents learns that a decision waits, and a session that waits learns of the answer.

Limits: the class is the statement of the agent. The kernel checks the fields and the floor, not the meaning. A
decision that an agent does not record is not seen. The records are files: they are not a security boundary. The lock
of a record knows the processes of one host: on a file system that two hosts share, a lock of the other host is never
taken over.

### Owner digest

`npx simra digest --since <time>` prints what the owner must see since a time: an ISO time (`2026-11-27`,
`2026-11-27T18:00:00Z`) or a duration (`90m`, `24h`, `3d`, `2w`; default `24h`). In pi, type `/digest [time]`.

```
digest of acc since 2026-11-27 00:00 UTC (to 2026-11-28 07:30): 5 runs ended, 1 check

WAITING FOR OWNER: 1 class A decision
  A a1b2c3 since 2026-11-20 14:10: State 140 MHz as the clock rate of acc in the project table, from the timing of the global route
    not taken: state no clock rate until the timing with extracted wires exists
    reverse: replace the number in the table when the extracted timing exists
    evidence: none; results that rest on it: 4
  answer: simra decision answer <id> confirmed|changed|reversed --by <name>

CLASS A ANSWERED: 2
  A 3c4d5e confirmed by owner 2026-11-27 09:40: Start the detailed route of acc with 12 threads for about 5 hours
  A 0a1b2c reversed by owner 2026-11-27 11:02; marked 1 result: Use the typical corner alone as the pass rule of the hold check

CLASS B: 1 (the work continued)
  B 7f8e9d not confirmed: Give the multiplier of acc one pipeline register
    reverse: remove the register and the valid delay in src/acc.v, then run the flow again (about 1 ...; results: 0
CLASS C: 1 logged

PASS RULE: 2 changed, 2 failed
  ...
NOT RUN: 4 items in 2 records
  ...
```

- A class A decision that waits is in every digest, also when it is older than the time.
- A class A or B decision is in the digest when it was taken or answered since the time. Class C gives a count, and
  one line for each class C decision that the owner answered.
- `PASS RULE`: the runs whose summary has `PASS RULE CHANGED`; the runs with a pass rule that did not complete; the
  checks with the status `fail`. A run that ended before the time is named when its rule file or its record changed
  in the time of the digest (by the change time of the files). The kernel does not apply a pass rule, so the completed
  runs with a pass rule are a count with the words "not judged".
- `NOT RUN`: the rows of a check with the status `not_run`, and the runs whose record says "not run" (a measurement,
  an item of a pack check, a report line or a diagnostic). Two lines with the same check name are one item; two
  checks are two items. The rows of a check with the status `not_measured` are named with the words "not measured",
  and the heading has their count (`NOT MEASURED`). A [reported row](#reported-rows) that is `not_run` or
  `not_measured` is named with the words "reported, not scored" and the reason of the report; the heading has the
  count (`REPORTED WITHOUT A VALUE`). Such a row does not change the status of its check, and it is not in the two
  other counts. In the record of `--json`, the fields are `reported` and `reported_not_selected`.
- Each list shows 5 entries and the number of the others. A count is never cut. A decision file that cannot be read is
  named.

The digest reads the records. It runs no tool and writes nothing. `--json` gives the digest as a record.

## Red-team a reference model

A netlist is checked against a reference model bit for bit. That check measures agreement. It does not show that the
reference model does what the specification says: a netlist made from a wrong reference agrees with it. The red-team
step tests the reference itself. A second agent attacks it with vectors, and each proven fault becomes a regression
vector for the life of the block.

Three roles. One party never has two of them for the same block:

| Role | Does | Does not |
| --- | --- | --- |
| author | writes and repairs the reference, and adopts a version of it | attack or judge |
| attacker | reads the specification and the reference, writes claims | change the reference, the specification or a vector of record |
| judge | rules on a recorded difference: the owner of the specification, or a rule | write vectors |

The files of a block:

```
<block>/reference/            the reference model (files of record)
<block>/reference/bench.json  how a model is driven: top, clock, reset, inputs with their domain, outputs, sources
<block>/reference/adopted.json  the adoption: the decision id, and the hashes of the files at that time
<block>/clauses.json          optional: the clauses of the specification (schema simra.clauses/0)
<block>/vectors/<id>.json     the vectors of record (schema simra.vector/0); the kernel writes them
<block>/vectors/rejected/     claims that the judge ruled "not proven"; they are not in the regression
```

A fault of the reference is proven when all of this is on record:

1. A vector inside the input domain, as a file.
2. The expected output and the clause that gives it, written before the run. The claim file is the
   [pass rule](#pass-rule) of the run: the kernel records it and its hash before the reference runs.
3. A run of the reference on the vector: an experiment record with the hashes of the reference and of the claim.
4. A difference between the output and the expected output.
5. A ruling that the clause gives the expected output: a known answer of the clause list, or the word of the judge.

Not a proof: an argument without a vector; a vector on which only the netlist and the reference differ (that is the
equivalence check); a vector outside the input domain; a property that no clause states.

The procedure:

1. The author adopts the reference: `npx simra vector adopt <block dir> --by <name>`. This is a class B
   [decision](#decisions) with the files of the reference in `affects`. Every result that reads the reference rests
   on it.
2. The attacker writes a claim file outside `<block>/vectors` and `<block>/reference`, for example
   `<block>/claims/low.json`:
   ```json
   {
     "id": "low", "block": "sat", "clause": "C2",
     "stimulus": {"cycles": [{"a": -90, "b": -90}]},
     "expected": {"cycles": [{"y": -128}]},
     "reading": "the sum -180 is below the range, so y is the lower bound"
   }
   ```
   The form of `stimulus` and `expected` belongs to the adapter that runs the model (see `adapters/iverilog/README.md`).
3. The attacker runs the claim: `npx simra vector claim <block>/claims/low.json --by <name>` (in pi: the tool
   `claim_vector`). The kernel runs the reference on the vector and writes `<block>/vectors/low.json` with a status:

   | Status | Meaning |
   | --- | --- |
   | `not proven` | The reference gave the expected output. The vector joins the regression. |
   | `difference open` | The reference gave another output. No ruling yet. |
   | `proven` | Another output, and the claim is a known answer of its clause (`known_answers` of the clause list). |
   | `waiting for owner` | Another output, and the claim says that the clause has two readings (field `unclear`). A class A decision is recorded, and the vector waits. |

   A claim without a result (a vector outside the input domain, a reference that does not compile, a clause that the
   clause list does not have) writes no record: the command prints `NOT RUN` with the reason and ends with 1.
4. The judge rules on a difference: `npx simra vector rule <block dir> <id> proven|not-proven|unclear --by <name>`.
   `proven` reverses the adoption decision; the decision record then lists every result that used the reference, and
   their summaries have the line `DECISION REVERSED`. `not-proven` moves the record to `vectors/rejected`. `unclear`
   (with `--statement`, the two readings) records a class A decision; the vector is ruled again after the answer of
   the owner.
5. The author repairs the reference, adopts the new version, runs the vectors on it, and records the repair:
   `npx simra vector repaired <block dir> --experiment <id>`. A proven vector is never deleted.

`npx simra vectors <block dir>` lists the vectors with their status and, with a clause list, the count of vectors
for each normative clause. A clause without a vector that ran is `not run`, and it stays in the table. An attack that
found nothing does not show that the reference is right: the table says what it covered.

In pi, the tools are `vectors` and `claim_vector`. The user gives the role to a session with `/attack <block dir>`;
`npx simra vector protocol <block dir>` prints the same workflow text. A session has no tool that rules or adopts.

The regression is part of the check (`gates.vectors` of `requirements.json`, see [Vector gate](#vector-gate)).

Limits: the names of the roles are what the callers give; the kernel compares them, it does not know who types. The
ruling of the judge is a statement about the specification that no tool checks. A known answer is compared as data
(the same stimulus and the same expected output). There is no rule that computes the expected output from a formula.
The iverilog adapter runs Verilog models; a reference model in another language needs its own adapter operation.

## Knowledge ledger

In a long project, agents and people write studies, reviews and corrections. A later session finds an old number in a
note and uses it, although a later study corrected it. A text search gives the old number as easily as the new one: a
note has no field for "this was replaced". The ledger has one record for each claim that a later reader may rely on,
with its evidence, its evidence level and its standing.

| File | Contents |
| --- | --- |
| `simra/ledger/topics/<topic>.md` | the source: a `State today` block, then one block for each record |
| `simra/ledger/index.jsonl` | generated: one record a line (schema `simra.ledger/1`) |
| `simra/ledger/OWNER.md` | generated: the page for the owner |

The topic pages are Markdown: a person and any other tool read them without this code. A record block:

```
## ACC-003

- type: correction
- statement: The worst setup slack of acc at the slow corner without wires is 0.954 ns.
- entity: acc
- quantity: setup_ws
- value: 0.954
- unit: ns
- conditions: corner=nom_slow_1p08V_125C; wires=none
- level: simulated
- evidence: notes/2026-11-12-timing.md
- evidence-hash: sha256:<64 hex characters>
- quote: "slow corner: 0.954 ns"
- standing: of-record
- supersedes: ACC-001
- depends-on: ACC-002
- by: agent <model id>
- date: 2026-11-12
```

- `type`: `result`, `rejection` (an option that was tried and not taken), `assumption`, `open-question` or
  `correction`. A decision is not a block of a topic page: the decision records of [Decisions](#decisions) are the
  decisions of the ledger. `depends-on` can name the id of a decision.
- `statement`: one or two sentences that can be read alone. For a number, add `entity`, `quantity`, `value`, `unit`
  and `conditions`.
- `level`: `measured`, `simulated`, `arithmetic`, `literature` or `not run`. A record with `not run` has no value.
- `evidence`, `quote`: a file of the design root and a short text that is in the file word for word. They are
  required, except for an open question. A result record of the kernel is evidence: give the id of an experiment or of
  a check, and the record points to its `result.json` or `verdict.json`. The ledger does not copy its numbers.
- `standing`: `of-record` (the record of the project), `candidate` (a result of a study that the project did not
  adopt yet), `open` (an open question), `superseded` or `withdrawn`.
- `by`: `owner`, or `agent <model id>`.

An id is the topic in capital letters and a number (`ACC-003` is in `topics/acc.md`). An id is never used again.

The rules:

- A record is not edited after it is written. To correct a record, add a record that names it in `supersedes`. To
  take a claim back without a successor, add a `correction` that names it in `withdraws`. The command sets the standing
  of the old record and its line `superseded-by` or `withdrawn-by`. Only these lines of an old record change.
- `candidate` is not `of-record`. A better number from a study is a candidate. When the project adopts it, add a
  record `of-record` that names the candidate (and the old record) in `supersedes`.
- The reader is strict. A line that is not a field, an unknown field, a missing field or a wrong value is a problem
  with its file and line. A block with a problem is not a record, and the check fails.
- Each line of `State today` names the ids of its records, for example `- The slow-corner slack is 0.954 ns (ACC-003).`
  Keep the block at 5 to 10 lines. A person or an agent writes it; the check reads it.

Add a record:

1. Run `npx simra ledger add --topic acc --type result --statement "..." --entity acc --quantity setup_ws --value 0.954
   --unit ns --conditions "corner=slow; wires=none" --level simulated --evidence notes/timing.md --quote "slow corner:
   0.954 ns" --by agent:<model id>`. Or write the fields as JSON and run `npx simra ledger add record.json --by owner`.
   The JSON file can hold a list of records. They are written in the order of the list. In `supersedes`, `withdraws`
   and `depends_on`, `#<n>` is the record of entry n of the same list. The list stops at the first entry that is
   refused: the entries before it are written, and the exit code is 1.
2. The command assigns the id, fills the date and the sha256 of the evidence file, checks the quote against the file,
   appends the block, and writes the index and the owner page. The first record of a topic makes the page, with the
   format as a comment for a person who writes a block by hand.
3. With `--supersedes <id,...>` or `--withdraws <id,...>`, read the lines after `SUSPECT:`. They name each record that
   depends on the old record (also through another record), each record that repeats its value, and each `State today`
   line that names it. Judge each of them again.

The command writes nothing when the input is not supported: evidence that is not a file of the design root, a quote
that is not in the file, a link to a record that is not there or no longer holds, a second record `of-record` for
the same entity, quantity and conditions, a stronger level than the predecessor with the same evidence file, or a
record that rests on a class A decision that waits for the owner.

Find a record: `npx simra ledger find <word>...` gives the records that have every word, with standing and level. For
a superseded record that matches, the record that holds now comes first:

```
ledger find "3.057": 1 of 7 records matches
ACC-003 of-record, simulated, correction: The worst setup slack of acc at the slow corner without wires is 0.954 ns.
  value: acc setup_ws = 0.954 ns @ corner=slow; wires=none; evidence: notes/2026-11-12-timing.md; agent <model id>, 2026-11-12
  replaces ACC-001 (superseded, do not use): acc setup_ws = 3.057 ns @ corner=slow; wires=none
```

Check the ledger: `npx simra ledger check` prints one line with the status, then one line for each item.

| Item | Kind | Meaning |
| --- | --- | --- |
| `FINDING` | `malformed` | a block or a line that the reader does not accept |
| `FINDING` | `evidence`, `quote` | a record that holds has no evidence file, or its quote is not in the file |
| `FINDING` | `depends-on` | a record that holds depends on a superseded or withdrawn record, or on a reversed decision |
| `FINDING` | `repeats-value` | a record that holds repeats the value of such a record under the same conditions |
| `FINDING` | `link` | a link to no record, a link without its reverse link, or a cycle |
| `FINDING` | `two-of-record` | two records `of-record` for one entity and quantity under the same conditions |
| `FINDING` | `level` | a successor with a stronger level than its predecessor and the same evidence file |
| `FINDING` | `class-a` | a class A decision waits for the owner, and a record or a result rests on it |
| `FINDING` | `state` | a `State today` line names no record, or a record that does not hold |
| `FINDING` | `removed`, `edited` | a record of `index.jsonl` is not in the pages, or its fields changed |
| `NOTE` | `evidence-changed` | the evidence file changed after the record; the quote is still in it |
| `NOTE` | `quote-value`, `repeats-value`, `class-a-answer`, `index` | a quote without the value; an old value under other conditions; an answer to a class A decision that did not come from a terminal; records that are not in the index |
| `NOT RUN` | `evidence-hash`, `evidence`, `decisions`, `index` | a check that could not run: a record without a hash, a file or a decision record that cannot be read, no index |

The status is `FAIL` with a finding, `INCOMPLETE` without a finding when a check did not run, `PASS` else, and `NOT
RUN` for a design root without a ledger. The exit code is 0 only for `PASS`. A record that holds has the standing
`of-record`, `candidate` or `open`; the evidence of a superseded or withdrawn record is not checked.

The owner page: `npx simra ledger owner` writes `simra/ledger/OWNER.md` and prints it. It has four parts: what needs
the owner (the class A decisions that wait, the open questions), what was decided without the owner (the class B and
C decisions without an answer, the records that an agent set `of-record`), what changed (each superseded or withdrawn
record with the old value and the new value), and the open findings of the check. The decision lists come from the
[owner digest](#owner-digest), over the whole time of the design. `npx simra ledger index` writes the index and the
owner page from the topic pages, for example after a person wrote a block by hand.

In pi, the tools are `ledger_find`, `ledger_add` and `ledger_check`. `ledger_add` takes a list of records, so that the
records of one piece of work need one call. It writes `by: agent <model id>` with the model of the session: the agent
cannot write a record as the owner.

Limits: the check compares texts and links. It does not judge if a quote supports a statement, and it does not see a
claim that nobody recorded. `conditions` are compared as texts (`corner=slow` and `corner=nom_slow_1p08V_125C` are
two conditions). The index is the memory of the check for removed and edited records: `simra ledger index` after an
edit takes the finding away, and the history of the repository is then the only record of the edit. The records are
files: `by: owner` is a statement, not a proof. One evidence file for each record.

## System prompt

In pi, the extension replaces the first paragraph of pi's system prompt. pi's paragraph describes a coding
assistant. The extension's paragraph (`SIMRA_PREAMBLE` in `packages/pi-extension/index.ts`) describes a chip
design assistant that reports only simulated numbers. The extension keeps pi's list of tools and the rules of the
tools. It adds one rule for PDFs (see [PDF reader](#pdf-reader)). It removes pi's section about the pi documentation.
pi's rule for file operations names `rg`. The extension names `rg` only when it is on `PATH`; in an environment
without it (the environment image has no `rg`) the rule names `grep`, so a session does not lose a call on a
command that is not there.

A system prompt that you give to pi (`--system-prompt` or `.pi/SYSTEM.md`) stays as it is.

### Tools at session start

pi 1.5.0 loads a deferred tool on demand. Call `tool_search` with its exact name as `query` and `limit: 1`.
The next model call can use it. Simra uses pi's search and adds tools with `setActiveTools`, so a search keeps
the other active tools. When the host omits search (for example `pi -ne`), Simra loads pi's public search extension.

| Design at startup | Simra tools declared |
| --- | --- |
| Every root | `run_experiment`, `adapter_help`, `wait_experiments`, `record_decision`, `state_note`, `design_record` |
| `requirements.json` exists | `check_requirements`, `assumption_rows`, `query_results` |
| A block has a `vectors/` directory | `vectors`, `claim_vector` |
| `simra/ledger/` exists | `ledger_find`, `ledger_add`, `ledger_check` |
| `simra/decisions/` has a JSON record, including a damaged one | `decisions` |
| The design names an EM adapter | `em_sparameters` |
| On demand in every root | `read_output`, `run_jobs`, `workarounds` |

The groups add together. The vector search walks block directories and skips hidden directories, dependencies
and `simra/` records. For EM, a root JSON file (including the site configuration), `README.md`, `task.md` or the
user prompt can name openEMS or `em_sparameters`. A configured adapter with both `simulate` and `merge` also counts.
Tool rules stay in the start prompt. A note that refers to a deferred tool gives the search step.
Set `SIMRA_TOOL_GROUPS=all` to start with all registered Simra tools and the earlier inline help.

| Design root | Mode | Simra tools + search | Definition characters | Guideline characters |
| --- | --- | ---: | ---: | ---: |
| Empty or requirements only | Before grouping | 19 + 0 | 41,438 | 5,540 |
| Empty | Grouped | 6 + 1 | 10,851 | 5,783 |
| Requirements only | Grouped | 9 + 1 | 15,547 | 5,783 |

These counts use the shipped adapters. Definitions sum the compact JSON of each tool's name, description and
parameters. Search contributes 615 characters. Guidelines sum the distinct Simra rule strings, including the
search instructions. Both counts exclude snippets, pi's other tools and provider formatting. The empty-root
test allows 11,000 definition characters including search. Model tokens, cache use, scores and time with tool groups
were **not run**.

## Netlist check

Some simulator options add elements to the circuit. For example, `.option rshunt=5e5` connects 500 kΩ from
each node to ground, and the gain decreases. The ngspice adapter gives a warning, with the file and the line,
for `rshunt`, `cshunt` and a `gmin` above 1e-12:

- in the response of each `simulate` run;
- from the operation `lint` (input `files`), which runs no simulation.

The operation `lint` reads each named file and the files that it includes from the design root. It looks for an
include as ngspice does: in the directory of the including file, then in the design root. It does not read a file
outside the design root, for example a PDK library.

1. `input_files` lists the files that `lint` read, with their hashes.
2. When a named file or an include is not found, the status is `failed`, `input_files.complete` is `false`, and an
   error names the file and the line of the include. A `lint` that did not read each file cannot say that the
   netlists have no warning. Before, such a run was `completed`.
3. A library that ngspice finds through the `sourcepath` of `.spiceinit` is not a missing include.

In pi, the extension adds these warnings to the result of a `read`, `write`, `edit` or `bash` call that names a
netlist. It adds each warning one time per session.

## PDF reader

In pi, the agent reads a PDF with `read`. Before the call, the extension extracts the text of the PDF into a cache
one time. Then `read` gives the text with a `[page N]` marker before each page. `offset` and `limit` work as for a
text file.

The cache is `$SIMRA_CACHE_DIR`, else `$XDG_CACHE_HOME/simra`, else `~/.cache/simra`. Each PDF has a folder
`pdf/<sha256>/` with these files:

- `document.md`: a short header, then the pages. The header gives the source, the page count, the outline (with the
  page and the line of each entry) and the warnings. Page N starts with the line `[page N]`. N is the page number in
  the file, not the printed page label.
- `meta.json`: the hash, the page count, the outline, the warnings and the line of each page marker.
- `page-N.png`: an image of page N, at about 150 dpi (at most 2000 pixels on the long side). It exists after the
  first read of the page as an image.

The cache is per user, and you can delete it. The reader does not write into the design repository or the PDK tree.

To see a figure, the agent reads the PDF path with `#page=N` at the end, for example `rules.pdf#page=12`. The
extension renders the page to `page-N.png` with PDFium (WebAssembly), if the cache does not have it, and points the
call at the image. Then `read` shows the image. If the model has no image input, the extension stops the read and
tells the agent to use the text of the page.

The extension finds the file of a `read` call as pi's `read` finds it, also with `@`, `~`, `file://` URLs and the
macOS file-name fallbacks of pi.

The system prompt has a rule for PDFs: look at the page before you copy a circuit, table or plot from a figure, and
check a netlist copied from a figure with a simulation.

A page without text, for example a scanned page, gets the warning "No text layer". The reader does no OCR. An
encrypted or broken PDF gives an error, and the reader writes nothing to the cache.

From a plain command line:

1. Run `npx simra pdf <file>` to print the header and all pages.
2. Add `--pages 12-14` to print the header and only these pages.
3. Add `--render 12` instead to render page 12 and print the path of its image.

## Context of a session

By default (`SIMRA_CONTEXT=lean`) the pi extension changes the messages before each model call:

1. The reasoning (thinking) blocks of every assistant turn except the last are removed. The tool calls and the tool
   results stay.
2. The agent writes a short state note with the tool `state_note` (at most 3000 characters, file
   `simra/state_note.md`): the aim, the design state, the results so far and the next step. Only the newest note is
   sent in full; the arguments of earlier `state_note` calls are replaced by a one-line reference.

`SIMRA_CONTEXT=full` keeps every message as pi sends it (the earlier mode). `evals/run-arm.mjs --context lean|full`
sets the variable in the sandbox and writes the mode to `score.json`.

## Adapter list

The description of `run_experiment` groups operation names by adapter. Call `adapter_help` without arguments
for one line per operation, with the first sentence of its description in `adapter.json`. In
`SIMRA_TOOL_GROUPS=all` the description includes those lines.

1. The tool `adapter_help` (pi extension) and the command `npx simra adapters <adapter> [<operation>]` (plain CLI)
   give the full description of one operation, or of every operation of an adapter. `npx simra adapters` prints
   the short list. Both include the adapters of `adapter_dirs` in `simra.config.json`.
2. The prompt rules tell the agent to read the description with `adapter_help` before the first call of an
   operation.
3. When the agent calls an operation that it did not read, the run is done as asked, and the full description
   comes after the summary of the result, once per operation in a session (`run_experiment`, `run_jobs`). The agent
   can then compare the inputs of its call with the description.

`SIMRA_ADAPTER_CATALOG=full` puts the full description of every operation in the description of `run_experiment`
(the earlier form). The tool `adapter_help` is then not registered.

In the earlier adapter-list evaluation, the tool definitions of the extension had 74 183 characters in the full
form and 25 749 in the short form (JSON of name, description and parameters; `run_experiment` alone 57 541 and
8 472).

Measured (24 sessions, one model with prompt caching, 4 tasks: two digital timing tasks, an analog simulation task
and a layout DRC task, 3 runs for each form; 3 runs are not a rate): the points are the same in both forms (152 of
159). In each of the 12 sessions with the short list the agent called `adapter_help` before the first run of each
built-in operation, so the description with the first result (item 3) was not needed. The first model call has
about 8 100 input tokens in place of 20 500. Over all sessions the input tokens fall from 9.62 million to
7.58 million (21 %), with 270 and 275 model calls. The input tokens that the provider did not take from its cache
do not fall (1.44 million and 1.57 million): the tool definitions are the cached start of each call. The cost
effect is therefore the price of cached input for a provider with a cache, and the full 12 400 tokens for each call
without one.

## Read an output

The pi tool `read_output` reads one output file of an experiment (`file`: a path in the design root, or
`<experiment id>/<file>` for `simra/experiments/<id>/work/<file>`):

1. `kind: "log"`: the measurement lines (`name = value`), the error lines (each message once) and the
   warning lines, with their counts; `pattern` (a regular expression) adds the lines that match.
2. `kind: "table"`: a SPICE raw file (ASCII or binary; complex values as `<name>.re` and `<name>.im`), an ngspice
   `print` output or a `wrdata` file. `columns` (names or `/regex/`), `by` (the column of the range, default the first),
   `from`, `to` and `max_rows` (default 40, spread evenly over the range) select the rows. The result also gives the
   minimum and the maximum of each column in the range, with the value of the first column at each.

The kernel functions `readLog`, `queryTable`, `formatLog` and `formatTable` do the work. The first three reads of a log
or table with `bash` in a session, and then every tenth, get a note that names `read_output`.

## Device budget

The ngspice operation `device_budget` gives the RF budget of one HBT (or another three-terminal device) at a bias and
frequency, from ngspice two-port and noise runs:

1. Inputs: `device` (the subcircuit, for example `npn13G2`), `instance_params` (for example `{"Nx": 4}`), `pins`
   (default `c b e bn`), `libs`, `temp_c`, `vce`, and `ic_a` or `vbe`; `freq_hz` (one or more frequencies); `z0`
   (default 50); `noise` (default true).
2. Bias: a DC sweep of V<sub>BE</sub> finds the V<sub>BE</sub> for `ic_a`. An operating point gives I<sub>C</sub> and
   I<sub>B</sub>.
3. Two-port: an `sp` run at each frequency gives S, the stability factor K, μ, MSG, MAG (K > 1 only), Mason's U and
   h21. fT is f·|h21| and fmax is f·√U (a warning when |h21| < 3 at the frequency).
4. Noise: one `noise` run per source impedance (seven impedances around 50 Ω) and a least-squares fit of
   F = Fmin + Rn/Gs·|Ys − Yopt|² give NFmin, Rn, Zopt and the relative residual of the fit.
5. Output `work/budget.json` and the measurements per frequency. NFmin is optimistic: the VBIC model of the PDK has no
   correlated base–collector shot noise.

Check on IHP SG13G2 npn13G2 Nx 4, V<sub>CE</sub> 1.2 V, hbt_typ, 27 °C (simulated, ngspice 46), against a published
device study of a 122 GHz radar design:

| Quantity | device_budget | Study |
| --- | --- | --- |
| U, MSG, K at 122 GHz (J<sub>C</sub> 38, 9.58 mA) | 11.29 dB, 11.74 dB, 0.945 | 11.3 dB, 11.7 dB, 0.95 |
| U, MSG, K at 61 GHz | 17.45 dB, 14.84 dB, 0.49 | 17.5 dB, 15 dB, 0.49 |
| NFmin and Zopt at 122 GHz (J<sub>C</sub> 38) | 4.11 dB, 50.0 + 31.7j Ω | 4.03 dB, 50 + 31j Ω |
| NFmin at 122 GHz / 61 GHz (J<sub>C</sub> 4.3, 1.08 mA) | 2.80 dB / 1.61 dB | 2.75 dB / 1.6 dB |
| fT / fmax (J<sub>C</sub> 38) | 351 GHz / 455 GHz | not given |

## Session time

Set `SIMRA_SESSION_DEADLINE` to an ISO 8601 time, for example `2026-10-30T15:00:00Z`, to give pi a time limit.
After 50 % and after 80 % of the time, the extension adds a note to the next tool result. The note gives the
time that is left and tells the agent to write its output files with the best result so far. The eval runner
`evals/run-arm.mjs` sets this variable from `--timeout-min`.

## End guard

Set `SIMRA_DELIVERABLES` to a JSON list of file paths (relative to the working directory), for example
`["vco.spice", "answer.json"]`. When the agent ends its work, the extension checks these items:

1. Each file of the list exists and is not empty.
2. With a `requirements.json` in the design root: a `check_requirements` run is recorded.
3. The last check has no run that did not complete (an aborted simulation gives rows that are not run).
4. The design file of the netlist gate (`gates.netlist.file`) did not change after the last check.
5. When the list has an `answer.json`: the answer belongs to the final design. The answer file is not older than the
   design file; a check of the final design file exists (each check records the hash of the file at its start,
   `design_file` of `verdict.json`); that check completed every run; each value of the answer equals the value of
   the row of that check (0.2 % relative); and `meets_spec` equals "every row of that check passes" (kernel
   `answerConsistency`).

If an item fails, the session gets one more turn with a message that names each missing item. This occurs one time
per session. The event is a custom message of type `simra-end-guard` in the session, and the file
`simra/end_guard.json` of the design root records the items at the re-entry and the items at the end. The eval runner
sets the variable from `deliverables` of `task.json` and copies the record into `score.json` (`end_guard`).

The end state of a session is `consistent`, `inconsistent_answer` (items of rule 5 remain after the re-entry) or
`no_answer`. The extension records it at the end (`settled.end_state`). The eval runner computes it again from the
workspace after the session, so that a session that the time limit stops (no last turn) also has one
(`end_state` in `score.json`, with the items). The end state does not change the points of the scorer.

## Operating point

The operation `operating_point` of the ngspice adapter shows the DC operating point of each MOS device of a
testbench, and whether the device is in saturation. Use it to find why a design fails.

1. Give the inputs `deck` and `libs`, as for `simulate`. Give the condition to check with `params` and `temp_c`, as
   for `simulate`: for example one input common-mode voltage (`"params": {"vcm": 0.4}`) or one temperature
   (`"temp_c": 125`). A wrong `params` or `temp_c` fails the run before ngspice starts.
2. The adapter removes the `.control` blocks, the analyses and the `.meas` lines of the deck. It adds the `.param`
   and `.temp` lines of the request after the circuit, so they replace the deck's values, and runs `op`.
3. The response has the measurements `<device>.vgs`, `.vth`, `.vds`, `.vdsat`, `.id`, `.gm`, `.gds`, `.vov`
   (|vgs| − |vth|) and `.sat_margin` (|vds| − |vdsat|) for each MOS device. It has a warning for each device
   in triode or in subthreshold.

The parameter names of the MOS models are different in each PDK. They are in the technology packs in
[technologies/](technologies/README.md). The adapter selects the pack for `$PDK`, or the pack in the input
`technology`. Packs exist for IHP SG13G2, IHP SG13CMOS5L and SKY130.

## Assemble a DC point

A deck with many blocks (a whole chip) can fail to find a DC point, or find a wrong one, also when each block alone
converges. The operation `assemble_dc` of the ngspice adapter builds the DC point from the points of the parts.

1. Give `deck` and `libs` as for `simulate`, and `seeds`: the node voltages of earlier runs. A seed file is
   `{"v(node)": volts}` (for example the op of a block testbench) or the `dc_point.json` of an earlier assembly.
   `from_prefix` and `to_prefix` change the testbench names to the deck names, for example `x1.` to `xcore.xif.`.
   Later seeds win.
2. Each seeded node gets a clamp current g (V - V_seed). A `.dc` sweep takes g from 1 S to 10^-`decades` S
   (default 12), with `steps` points (default 50). Each point starts from the point before.
3. Optional `phases`: lists of node-name prefixes, released in this order. Nodes in no phase are released last.
   When the sweep stops, the error names the phase. Add a seed for its nodes, split the phase, or add steps.
4. Then a free operating point runs without clamps, with `.nodeset` from the end of the sweep. Its node voltages are
   in `work/dc_point.json` (role `dc_point`). The measurement `free_op_max_dv_v` is the largest change from the end of
   the sweep.
5. The free op has a time limit, `free_op_timeout_s` (default 2 x the time of the sweep, at least 300 s). When it
   fails or passes the limit, the run fails. With `accept_clamp_end: true`, the run is completed with a warning, and
   `dc_point.json` and the currents come from the end of the sweep, with the residual clamp of 10^-`decades` S on each
   seeded node. `work/clamp_end.json` (role `clamp_end`) always has the end of the sweep; use it as the seed of a next
   run when the free op moves nodes without a DC path (for example thermal nodes with self-heating off).

The solver is Sparse 1.3, the ngspice default; `solver: "klu"` selects KLU. `options` adds one line of ngspice options,
for example `reltol=1e-3 itl1=1000`. The test
[test/ngspice-assemble.test.mjs](test/ngspice-assemble.test.mjs) uses a latch with two stable states: the seed
selects the state, and the free operating point corrects a wrong seed of a divider.

Result on a real chip (the same chip as the connection table: 17 block instances, 6561 seeded nodes, three corners).
The reference is the stored result of the chip's own clamp-homotopy scripts, which use the same method without a free
operating point: step A with self-heating off, seeded from the block points, then step B with self-heating on, seeded
from the end of step A; 100 steps, 12 decades, one phase, Sparse 1.3 (simulated, ngspice 46, one CPU per run, three
runs at a time on a shared server):

| corner, step | clamp sweep | free op | total | reference | nodes > 1 mV different | supply currents |
| --- | --- | --- | --- | --- | --- | --- |
| tt, A | 194 s | 135 s | 337 s | 164 s | 37 (free op, see below); clamp end: 0 (max 0.6 uV) | equal to 0.001 mA |
| fast -40 C, A | 193 s | 115 s | 315 s | 149 s | 39 (free op); clamp end: 0 (max 0.7 uV) | equal to 0.001 mA |
| slow 125 C, A | 614 s | stopped at 600 s | 1223 s | 443 s | clamp end: 0 (max 4.6 uV) | equal to 0.001 mA, total 134.89 mA |
| tt, B | 494 s | 160 s | 659 s | 274 s | 0 (max 63 uV) | total 140.48 mA, equal |
| fast -40 C, B | 277 s | 119 s | 401 s | 302 s | 0 (max 0.24 mV) | total 148.42 mA, equal |
| slow 125 C, B | 701 s | stopped at 900 s | 1609 s | 590 s | clamp end: 0 (max 2.6 uV) | total 134.89 mA, equal |

In step A the free op moves the 37 thermal nodes of the HBTs (no DC path with self-heating off) from the residual
clamp to 0 V, by up to 30 mV; at fast -40 C two more nodes (a test-current input to an open switch) move by 1.04 mV.
These nodes have no defined DC value, so the end of the clamp sweep is the point to compare and to use as the next
seed. At slow 125 C the free op does not converge in 600 s (step A) or 900 s (step B); the clamp end is the
result there, as in the reference. Two faults of the tool on this chip were fixed: the free op at slow 125 C did not end in 45 min (now
`free_op_timeout_s` and `accept_clamp_end`), and step B at fast -40 C seeded from the free op of step A (thermal nodes
at exactly 0 V) went to gmin stepping after a NaN in the thermal limiter of the HBT model, where the seed from the
clamp end (`clamp_end.json`) converges. The clamp sweep takes 0.9 to 1.8 times the reference time with the same deck
and method; the run load of the server differed, so this ratio is not a property of the tool.

## Oscillator

The operation `oscillator` of the ngspice adapter gives the steady-state frequency, the amplitude and the phase noise
(white and flicker) of an oscillator from transients, by the impulse sensitivity function (ISF).

1. Give `deck` and `libs` as for `simulate`. The deck must start to oscillate by itself (for example with a short
   current kick). Give `output` (`{p, n}`: the output is v(p) - v(n)), `tstep_s` (a fixed step), `settle_s` and
   `ref_stop_s`. The reference run gives `f0_hz`, `amplitude_v` and `period_spread_rel` (a warning above 1e-3: the
   oscillator is not in steady state at `settle_s`).
2. Optional `isf`: the noise sources. A current source is `{name, nodes: "n+ n-", psd_a2_hz, mult}`, or
   `{name, nodes, shot: "<current vector>", mult}` for shot noise 2 q |i(t)| of a vector of the reference run.
   `psd_a2_hz` can also be a list with one PSD per phase (a cyclostationary PSD from another run); `t0_s` then fixes
   the phase origin. A shot vector must be a conduction current: in a transient, the terminal currents of a bipolar
   model, and `[ib]` of the ngspice VBIC model, include the charge currents. Use `shot: {device, current}` instead:
   `isf.devices` defines a DC conduction table of the device (the device alone in `lines`, a 2-D `sweep` of two node
   voltages, two `axes` vectors such as the internal vbe and vbc, the same two vectors `at` in the oscillator deck, and
   the `currents`). The operation interpolates the table at the transient axis values of each phase. A series voltage
   source is `{name, vsource, psd_v2_hz, mult}`; `vsource` is a voltage source of value 0 in the deck. `mult` counts
   identical sources by symmetry.
   `flicker: {device, current, kf, af, bf}` on a source adds flicker noise S = kf |i|^af / df^bf by the DC term of the
   ISF: L(df) = mult x 1/2 x (f0/df)^2 x mean(ISF x |i|^(af/2))^2 x kf / df^bf.
   `thermal_ohm: R` on a source gives S = 4 k T / R (a current source) or 4 k T R (a series source), with T from
   `temp_c` of the condition, not a fixed 300 K.
   `isf.quasi_static: [{source, step_a}]`: the slow path of the flicker current of a source. The ISF reads the phase
   35 to 45 periods after the injection, so a path with nanosecond time constants (for example the base current
   through the base bias resistors) is only partly in it. Two more transients with a DC current of +step_a and
   −step_a (default 1 µA) between the nodes of the source give K = (f(+) − f(−)) / (2 step_a) in Hz/A, and
   L_qs(df) = mult x 1/2 x K^2 x kf x mean(|i|^(af/2))^2 / df^bf / df^2. The flicker term of the source is the larger
   of the ISF term and L_qs (the sum would count the common part twice).
   `terminal: {current: vector}` on a device checks its conduction table: the mean table current over the phases
   must equal the mean terminal current of the reference run over whole periods within `isf.table_tol` (default
   10 %); the charge currents have no mean. A table made at another corner or temperature fails the check.
3. For each source and each of `phases` phases, two runs inject +q and -q with a short triangle pulse. The shift of
   the output zero crossings in `window_periods` (default 35 to 45 periods after the injection) gives the ISF. Then
   L(df) = mult x 1/2 x (f0/df)^2 x mean(ISF^2 x S) for each source, and the total is the sum.
4. Sources and devices inside the design subcircuit. A bench that instantiates the design (for example
   `xdut ... vco`) cannot name the nodes inside it. A source or a device can then name an instance of the
   subcircuit: `instance: {subckt, name, pins: [i, j]}` injects a current between the nodes of pins i and j of that
   instance; `instance: {subckt, name, pin: i}` puts a series voltage source of value 0 in the lead of pin i; a device
   with `instance: {subckt, name}` takes its table lines from the instance line (the first two pins become the two
   swept nodes, the other pins ground, the instance parameters unchanged; its table vectors are `@q.x<device
   name>.<model device>[...]`). The operation inlines the include file that defines the subcircuit. The injection is
   in every instance of the subcircuit, so the bench must have one. The `at` vectors use the hierarchical names of
   the bench, for example `@q.xdut.xq1.qnpn13g2[vbe]`.
5. `output_multiplier` gives L after an ideal frequency multiplier (+20 log10 of it). The measurements are
   `l_<offset>_hz_dbc`, for example `l_1e+06_hz_dbc`, and `l_white_<offset>_hz_dbc` when a source has flicker.
   `work/oscillator.json` has the ISF, the PSD, the conduction currents and L of each source.
6. Start check (`start_check`, default on; `false` turns it off; `{factor, start_v}` changes it). An oscillator that
   does not start uses the full `ref_stop_s` of each run. So the reference run stops early when the output does not
   grow: at `settle_s`/2 and at 3 `settle_s`/4 the operation compares the amplitude (half the peak-to-peak output)
   of two windows of `settle_s`/8. When the later amplitude is below `factor` (default 0.9) times the earlier one
   and below `start_v` (default 0.05 V), or below 1 µV, the run stops. The response is then failed with "the oscillator does not start", the time and
   both values, and the measurement `start_check_stop_s`. No ISF run starts. The test `StartCheck` of
   [adapters/ngspice/test_oscillator.py](adapters/ngspice/test_oscillator.py) runs an LC oscillator that decays (it
   stops at 4 ns), one that starts slowly and one that starts (both run to the end).

AM-to-PM conversion after the oscillator is not included. The test
[test/ngspice-oscillator.test.mjs](test/ngspice-oscillator.test.mjs) uses an LC oscillator with a limiting negative
conductance: f0, the amplitude and L(1 MHz) of the tank resistor noise agree with the closed form for a sine output
(simulated, ngspice 41 on the host: −128.92 dBc/Hz against −128.85 dBc/Hz).

Result on a real VCO (simulated, ngspice 46, IHP SG13G2 typical, 27 C): the 61.8 GHz cross-coupled HBT oscillator of
architecture A of the radar study (fixture [vco_a.spice](packages/kernel/test/fixtures/oscillator/vco_a.spice)), 32
phases, six sources (tank, collector and base shot noise, rb, re, rc), the same pulse, charge and window as the stored
result of the study's own ISF script. 384 runs, 681 s on 2 CPUs.

| quantity | operation | stored | difference |
| --- | --- | --- | --- |
| f0 | 61.828 GHz | 61.830 GHz | 0.002 % |
| ISF of each source, largest point difference over the rms | 0.3 % to 7.4 % (rc) | | |
| L(1 MHz) of each source | | | 0.02 dB or less |
| L(1 MHz) at 122 GHz, white noise | −88.63 dBc/Hz | −88.63 dBc/Hz (−88.60 with base flicker noise) | 0.01 dB |

The first run used `shot` with the VBIC vectors `[ic]` and `[ib]`: the ISF was the same, but the base shot noise was
24 dB too high and the collector shot noise 1.7 dB too high, because in a transient these vectors include the charge
currents. The result above uses the conduction currents of the stored run as `psd_a2_hz` lists with `t0_s` 1 ns. The
container test runs the same deck with 8 phases and the tank source only: −96.43 dBc/Hz at 2 f0 against −96.41.

With `isf.devices` (the same table sweep as the study: collector −1.0 V to 2.6 V, base −0.6 V to 1.1 V, 123101
points) and the base flicker of the study (kf 1.2e-8, af 1.8, bf 1), the operation needs no PSD list (simulated,
ngspice 46, 1330 s on 4 CPUs):

| quantity, at 122 GHz | operation | stored | difference |
| --- | --- | --- | --- |
| conduction currents at the 32 phases, largest difference over the peak | collector 0.15 %, base 0.4 % | | |
| L(1 MHz), white | −88.63 dBc/Hz | −88.635 dBc/Hz | 0.005 dB |
| L(1 MHz), with flicker | −88.59 dBc/Hz | −88.60 dBc/Hz | 0.005 dB |
| L(100 kHz), with flicker | −68.28 dBc/Hz | −68.28 dBc/Hz | 0.004 dB |
| base flicker term at 1 MHz (at f0) | −115.40 dBc/Hz | −115.39 dBc/Hz | 0.01 dB |

The study stores L at 1 MHz only, per source; the 100 kHz value above is derived from its white total (+20 dB per
decade) and its flicker term (+30 dB per decade).

## Check requirements

In pi, call `check_requirements` with `{"help":true}` to read the file format and an example before writing
the file. Help runs no check. A check that rejects the file format includes the same help with the error.

`requirements.json` in the design root (schema `simra.requirements/0`) has three parts:

- `conditions`: named conditions, for example process corners. The `inputs` of a condition replace the
  experiment inputs of the same name.
- `experiments`: one template per measurement setup (`adapter`, `operation`, `inputs`). In each string input,
  `{condition}` is replaced with the condition name.
- `requirements`: each has an `id`, an `experiment`, a `measurement`, an optional `unit`, an `op` (`<=`, `>=` or
  `between`), a `limit` and optional `conditions`. The limit is one number, `[low, high]` for `between`, or one
  limit per condition. A requirement without `conditions` runs its experiment once, with the template inputs
  only. Its verdict row has the condition `null`.

Other top-level fields are errors. An older file with a top-level `design` section is an error too. The message
tells how to write the design check as an experiment (see [Design contract](#design-contract)).

Example:

```json
{
  "schema": "simra.requirements/0",
  "conditions": { "nominal": {} },
  "experiments": {
    "ac": { "adapter": "ngspice", "operation": "simulate", "inputs": { "deck": "rc.spice", "measurements": { "f3db_hz": "Hz" } } }
  },
  "requirements": [
    { "id": "bandwidth", "experiment": "ac", "measurement": "f3db_hz", "unit": "Hz", "op": "between", "limit": [150, 170], "conditions": ["nominal"] }
  ]
}
```

1. Write `requirements.json` in the design root.
2. Run `npx simra check`. To check a part, add `--only <id,...>` or `--conditions <name,...>`.
3. Read the verdict. The command exits with 0 only when the status is `pass` and the summary has no line
   `REQUIREMENTS CHANGED`, `UNCONFIRMED DECISION`, `DECISION CHANGED` or `DECISION REVERSED`.

The check reads `requirements.json` one time, when it starts. `requirements_file.sha256` of `verdict.json` is the hash
of the bytes that the check parsed. When the file changes after the start of the check, the summary of the check has
the line `REQUIREMENTS CHANGED:` with both hashes. The rows then use the limits of the start, and the check is not a
check of the file as it is now: `npx simra check` exits with 1, also when the status is `pass`. Run the check again.

`verdict.json` has two times: `started_at` (the start of the check, before it read the requirements file) and
`created_at` (the end, when the verdict was written). A verdict of an earlier version has no `started_at`; the second
in its id is then its start.

The check runs 4 experiments at the same time. To change this number, add `--parallel <n>`. With
`--parallel 1`, the experiments run one at a time.

A condition can give the verification bench its values: for ngspice, put `params` and `temp_c` in the `inputs`
of the condition (see [Run a simulation](#run-a-simulation)). The bench then comes from the requirements, not
from a testbench that the agent writes.

The check runs each experiment once per condition, also when more than one requirement reads it. Each row is
`pass`, `fail`, `not_measured` (no value, a different unit, or no unit) or `not_run` (the experiment did not
complete, or the row was not selected). The status is `pass` only when every row passes. A check of a part is never
`pass`.

A requirement with a `unit` is compared only with a value in that unit. A value in another unit is `not_measured`. A
value without a unit is `not_measured` too: the check does not take the unit of the requirement for the value, because
a number in mV would then pass a limit in V. The row shows the value and the reason. Give the unit with the
measurement (for ngspice and Xyce `simulate`: `"measurements": { "<name>": "<unit>" }` in the inputs of the
experiment). For a count or a ratio, leave `unit` out of the requirement. The unit of a verdict row is the unit of the
measurement. This rule is for a measurement and for a Monte Carlo statistic (the unit of the table). A sweep table has
no units: the `unit` of a requirement of the kind `sweep` is shown and not checked.

The verdict has the diagnostics (errors and warnings, with file and line) of each experiment. When a row of an
experiment does not pass, the summary shows the diagnostics of that experiment before the rows.

### Sweeps

A sweep bench checks a requirement over an input range, for example the input common-mode voltage. Its
`.control` block prints one line per sweep point:

```
ROW <sweep>=<value> <name>=<value> ...
```

For example, `echo ROW vcm=$vcm gain_db=$&gain_db pm_deg=$&pm` in a `foreach` loop. The first key is the sweep
variable. A value is a number, optionally with a SPICE scale suffix such as `1k`. A value that is empty or not
a number means that the point has no value.

1. The ngspice adapter writes the table to `work/sweep.json`.
2. For each column `<name>`, it reports `<name>.min` and `<name>.max`. Each has `at`, the sweep point where the
   value occurs, for example `{"vcm": 0.4}`.
3. `<name>.min` and `<name>.max` are `measured` only when every sweep point has a value. Otherwise they are
   `failed`, with a warning. A missing point is never a pass. When ngspice aborts the analysis of a point (for
   example no DC point), the whole run is `failed`.
4. A requirement on `<name>` uses the worst point: `.min` for `>=`, `.max` for `<=`, and both for `between`.
   The verdict row gives `at`, and the summary shows it, for example `@ vcm=0.4`.

When the result has `<name>.min` or `<name>.max`, the check uses them, also when the bench prints a
`<name> = value` line (for example from `meas` in the loop).

### Design contract

The operation `check_design` of the ngspice adapter tells what the design file can contain. It runs no
simulation. It reads the netlist in the ngspice form, with the `ngspice.*` facts of the technology pack. Put it in
`requirements.json` as an experiment, and put requirements without `conditions` on its measurements. Example:

```json
"experiments": {
  "design": {
    "adapter": "ngspice", "operation": "check_design", "environment": "eda",
    "inputs": {
      "file": "ota.spice", "subckt": "ota", "pins": ["inp", "inn", "out", "vdd", "vss", "ibias"],
      "elements": ["mos", "r", "c"], "devices": ["sg13_lv_nmos", "sg13_lv_pmos"],
      "limits": { "c_f": 2e-12 }, "technology": "ihp-sg13"
    }
  }
},
"requirements": [
  { "id": "design_errors", "experiment": "design", "measurement": "design_errors", "op": "<=", "limit": 0 },
  { "id": "area_um2", "experiment": "design", "measurement": "area_um2", "unit": "um2", "op": "<=", "limit": 1000 }
]
```

The inputs:

- `file`, `subckt` and `pins` are necessary. `pins` gives the pins of the subcircuit in their order.
- `elements` gives the permitted element kinds: `mos`, `r` and `c`. The default is all three.
- `devices` gives the devices of the technology pack that the design can instantiate. Without `devices`, the
  design can instantiate every device of the pack. A name that the pack does not have makes the run fail, so its
  rows are `not_run`.
- `limits` gives maximum values for each element: `r_ohm` for each resistor and `c_f` for each capacitor. An
  element above its limit is an error at its line.
- `technology` is the name of a technology pack, or one of the PDK names of a pack (for example `sky130A`). The
  default is the pack for `$PDK`.

The measurements:

- `design_errors`: the number of errors. Put the requirement `design_errors <= 0` on it.
- `mos_count`: the number of MOS devices, with each subcircuit instance counted.
- `gate_area_um2`: the sum of W × L × m over all MOS devices.
- `passive_area_um2`: the area of the R and C. A resistor counts as R × w_min² / R_sheet and a capacitor as
  C / density, with the facts of the technology pack for `$PDK` (`ngspice.passives`).
- `area_um2`: `gate_area_um2` plus `passive_area_um2`, that is, the MOS gate area plus the area of the ideal R and
  C from the facts of the pack. It is an estimate from the netlist, not a layout area.

When the pack has no passive facts for the R or C of the design, `passive_area_um2` and `area_um2` are not
measured, and the adapter gives a warning. A requirement on them is then `not_measured`.

The rules of the design file:

1. The file contains only `.subckt` blocks, blank lines, comments and `.end`.
2. The named block has the pins of `pins`, in the same order, and no parameters.
3. An `X` line instantiates a MOS device of the technology pack (only the `devices`, if given) or another block
   of the file. The sizes are plain numbers with an optional scale suffix, for example `w=2u`. Each size is at
   or above the minimum of the pack. The sizes follow the scale of the technology pack (`ngspice.size_unit_m`):
   with `ihp-sg13`, `w=2u` is 2 µm; the `sky130` library sets `.option scale=1.0u`, so `w=2` is 2 µm.
4. An `R` or `C` line has 4 fields and a positive value.
5. All other lines are errors: sources, `M` lines, `.model`, `.include`, `.lib`, `.param`, `.option` and
   expressions in `{}`. A block that instantiates itself is also an error.

Each error is a diagnostic with file and line. When a row of the design experiment does not pass, the summary
shows the errors before the rows.

### Frequency-domain requirements

A requirement with a `kind` reads the Touchstone output of its experiment, not a measurement:

- `kind: "s_db"`: |Sij| in dB. It needs `entry` (`[i, j]`, ports from 1), `band_hz` (`[low, high]`) and the unit
  `dB` (or no unit).
- `kind: "mu"`: the stability factor mu of a 2-port (Edwards and Sinsky), with no unit. It needs `band_hz`.
- `touchstone` (optional): the path, or the end of the path, of the file. It is necessary when the experiment wrote
  more than one Touchstone file.

The value is the worst point in the band, and the row gives its frequency in `at` (for example `{"f_hz": 3e10}`). A
band that the data does not cover gives `not_measured`, never a value from outside the data. A kind requirement has
no `measurement`.

```json
{ "id": "gain", "experiment": "sp", "kind": "s_db", "entry": [2, 1], "band_hz": [10e9, 30e9], "op": ">=", "limit": 7, "unit": "dB" }
```

### Sweep reducers

A requirement of kind `sweep` reduces one column of the sweep table of its experiment to one value. The sweep table
is an output with the role `sweep` (`{"sweep", "columns", "rows"}`): the ngspice adapter writes it from `ROW` lines,
and the xyce adapter writes it for an `hb` sweep, with `null` at a point that did not converge.

- `column`: the column of the table.
- `reduce`: `{"kind": "min"}`, `{"kind": "max"}`, `{"kind": "crossing", "level": <y>, "direction": "rising" |
  "falling" | "either"}` (the sweep value of the first crossing), or `{"kind": "compression", "db": 1}` (the sweep
  value where the column falls `db` below its first value, for example the input P1dB from a gain column).
- `table` (optional): the path, or the end of the path, of the table.

The rule for every reducer: the value is invalid when a point inside its bracket has no value. The bracket of `min`
and `max` is every point. The bracket of `crossing` and `compression` goes from the first point to the first point
at or beyond the level: an interpolation across a failed point can hide the real crossing. A failed point after the
bracket does not change the value. An invalid value gives the row `not_measured` with the point in the reason. A
level that the data does not reach is `missing`, never an extrapolated value. The measurements of the adapters
follow the same rule (for example `p1db_in_<port>_dbm` of `hb`), and a failed measurement shows its reason in
the summary.

```json
{ "id": "ip1db", "experiment": "hb", "kind": "sweep", "column": "gain_out_db", "reduce": { "kind": "compression", "db": 1 }, "op": ">=", "limit": -5, "unit": "dBm" }
```

### Stability gate

An RF block lists its active stages in `gates.stability`. The check then adds one gate row per stage and
condition:

```json
"gates": { "stability": { "stages": ["lna1", "lo_buffer"], "conditions": ["tt", "ss", "ff"], "band_hz": [1e9, 300e9] } }
```

1. Give each stage a requirement of kind `mu` with `stage` set to its name, `op` `>=` and a limit of at least 1.
2. Make its `band_hz` contain the gate band (default 1 GHz to 300 GHz), and give it each condition of the gate.
3. Run the check. A gate row takes the worst of the mu rows that cover it. Without such a row, the gate row is
   `not_run` with the stage, band and condition in the reason, so the block cannot pass without the record.

### Required-corner gate

A block that passes at the typical corner can fail at another corner, for example cold at low voltage. A block
declares the corners that it must pass in `gates.corners`:

```json
"gates": { "corners": { "required": ["tt_25c", "ss_m40c_lowv", "ff_125c_highv"] } }
```

1. Define each required corner in `conditions`.
2. Give each requirement its `conditions`. The gate covers every requirement that has conditions. To cover other
   requirements, name them: `"requirements": ["gain", "setup"]`.
3. Run the check. The check adds one gate row per requirement of the gate and required corner,
   `gate corners <requirement> @ <corner>`.

A gate row takes the value and the status of the row of its requirement at that corner, when that row is `pass` or
`fail`. In every other case the gate row is `not_run`, and the reason says why:

- the requirement has no row at the corner (its `conditions` do not list it);
- the corner is only in `reported` (a reported row is not scored);
- the check did not select the row (`--only`, `--conditions`);
- the experiment did not complete, or it gave no value at the corner;
- the row reads the same measurement with the same inputs as another condition of the requirement. Such a row is not a
  result at its corner: nothing in the file ties it to the corner. The check of the file reports this as an error
  before a run starts.
- the run of the row read the same measurement from the same input files as the run of another condition of the
  requirement. The gate compares what the runs read (`input_files` of `result.json`), not the text of the inputs: two
  names of one file (`typ.rpt` and `./typ.rpt`), a link to the file and a copy of the file are one input. The reason
  names the other corner, its experiment and the file with its hash. Two files with the same content are one result.

So a required corner is never left out of the verdict, and the pass at the typical corner never covers it: the check
is `incomplete`, not `pass`.

An experiment can give one measurement per corner in one result. The `read` operation of the librelane adapter gives
`setup_ws_ns@<corner>` and `hold_ws_ns@<corner>`. Write `"measurement": "setup_ws_ns@{condition}"`: `{condition}` is
replaced with the condition name. So one report that has several corners covers its corners: the rows read the same
file and different measurements. Without `{condition}` in the name (and without inputs of their own), all corners
would read one value, and the file is refused. A corner that the flow did not analyse has no measurement, so its gate
row is `not_run`. The gate row shows the limit of its corner; when the file gives no limit for the corner, it shows
"not given for this corner". `examples/acc-sg13g2/requirements.json` is such a file for a public block, with its result in the README
of the example.

Why the list is in `requirements.json`, not in the configuration of the flow:

- The configuration of the flow says what a tool analysed. The list says what the block must pass. When both are one
  field, a flow that leaves a corner out also removes the requirement, and nothing shows it.
- An analog block has no flow configuration. `requirements.json` holds the corners of an analog and of a digital
  block in the same form (`conditions`).
- Each verdict records the sha256 of the requirements file, so a change of the list is in the record. A
  [decision](#decisions) can name the file or a requirement in `affects`.

### Monte Carlo rows

The ngspice operation `monte_carlo` runs one ngspice batch run per seed with the mismatch models of the PDK. It
replaces each lib section by its mismatch section (IHP: `<corner>_mismatch`) and adds the instance parameter of the
technology pack (IHP: `mm_ok=1`; without it the IHP models give no mismatch) to each PDK device of the deck and of the
files that it includes from the design root. The default options are `reltol=1e-3` and `itl1=1000` (registry entry
`ngspice-sg13g2-mc-reltol`). Each seed is `ok`, `no_dc` or `failed`; work/mc.json keeps every seed. A seed in which
ngspice aborts an analysis (`<analysis> simulation(s) aborted` in its log) has no value and is `no_dc`, also when its
`.control` block goes on and prints numbers: they can be of an earlier analysis. A row of kind
`monte_carlo` reads that table:

```json
{ "id": "offset_3s", "experiment": "mc", "kind": "monte_carlo", "measurement": "offset_v",
  "statistic": "mean_abs_k_sigma", "k": 3, "op": "<=", "limit": 0.02, "conditions": ["tt", "slow_hot"] }
```

1. `statistic` is `mean`, `sigma` (n − 1), `min`, `max`, `abs_max` (the row names the seed), `mean_abs_k_sigma`
   (|mean| + k σ), `mean_plus_k_sigma` or `mean_minus_k_sigma`; `k` is 3 by default.
2. A seed without a value (for example no DC point) makes the row `not_measured` with the seeds in the reason. A
   seed is never dropped.
3. Fewer seeds than `min_seeds` (default 30), or the same value in every seed (mismatch not active), are also
   `not_measured`. The operation itself fails when no measurement varies.

Files of the seeds. The first seed runs in `work/`. Each other seed runs in its own directory `work/seeds/<seed>/`,
so a file that the deck writes (for example `wrdata ac.txt v(out)`) is there once per seed: `work/ac.txt` for the
first seed, `work/seeds/2/ac.txt` for seed 2. The outputs of the experiment list each kept file with its hash. Kept
are the files that the deck wrote, and `ngspice.log` and `top.cir` of each seed that is not `ok`. The log and the top
level of an `ok` seed are removed; its values are in `work/mc.json`. A deck that writes large files does so once per
seed.

On the detector cell of the R2 design (tt, 60 seeds, simulated) the operation gives an offset σ of 3.88 mV; the R2
record has σ 4.07 mV from 198 seeds.

### Operating-limit gate

`gates.limits` makes the check run the ngspice operation `device_limits` for each experiment of the gate and each
condition of its rows, with the same deck, libs, params and temperature:

```json
"gates": { "limits": { "extra_limits": [ { "id": "hbt_vce_min", "class": "hbt", "quantity": "vce", "op": ">=",
  "limit": 0.5, "assumption": "vce_min" } ], "tran": { "bench": { "step_s": 2e-13, "stop_s": 8e-8, "start_s": 1.5e-8 } } } }
```

1. The experiments are every ngspice `simulate` experiment that a requirement cites, unless `experiments` lists them.
   An experiment of the list that no selected row cites (for example a DC bench for the gate only) runs at every
   condition of the check. A row without a condition (for example an EM row) adds no condition to the gate.
   A gate without an experiment is an error of the file: `gates.limits` without `experiments` in a file where no
   requirement cites an ngspice `simulate` or a xyce `hb` experiment, or an empty `experiments` list. Such a gate would
   give no row. Name the experiments of the gate in `experiments`, or remove the gate.
2. The limits come from the technology pack (`ngspice.limits.<pdk>`), each with its PDK source. For IHP SG13G2:
   V<sub>CE</sub> ≤ 1.6 V (npn13G2, npn13G2l) and ≤ 2.2 V (npn13G2v), V<sub>CB</sub> ≤ 3.8 V, V<sub>EB</sub> ≤ 1.0 V,
   V<sub>BE</sub> ≤ 1.6 V, I<sub>C</sub> per emitter ≤ 3.5 mA / 3.0 mA / 0.5 mA, MOS |V<sub>DS</sub>| and
   |V<sub>GS</sub>| ≤ 1.6 V (LV) and 3.0 V (HV). The limit "no reverse DC base current" has no PDK source; it is
   marked assumed and its rows cite the assumption `limit_hbt_ib_reverse`.
3. `extra_limits` adds design limits; each gives a source or cites an assumption of the file.
4. `tran` gives a transient per experiment: the gate also checks the peak voltages over it (the peak V<sub>CE</sub>
   is a conservative bound from the extremes of V<sub>BE</sub> and V<sub>BC</sub>). Transient currents are not
   checked: the VBIC instance currents include the junction charge currents. With `"dc": "mean"` in the `tran` entry
   of an experiment, the "dc" values are time means over whole periods inside the transient window (from the first to
   the last rising crossing of the device's own V<sub>BE</sub> through its mean) instead of the operating point of the
   deck. Use it for an oscillator: its deck ramps the supply from 0 V, so its operating point has no bias, and its
   cycle means are its DC values. Over whole periods the mean of a junction charging current is zero, so the mean
   terminal currents are exact; over a window of 31.2 periods the mean base current of a 61 GHz core was off by up to
   10 µA (a false reverse base current).
   `peak_overrides` (`[{id, limit, assumption}]`) gives a limit of the pack another value at the peak only, for
   example a peak V<sub>CE</sub> above 1.6 V in an oscillator core; each override cites an assumption of the file,
   and its peak rows cite it.
5. An xyce `hb` experiment of the gate (by default every `hb` experiment that a requirement cites) runs the xyce
   operation `hb_limits` with all its inputs: the same harmonic balance, with the terminal voltages and the lead
   currents of each HBT. The limits apply to the cycle means (rows `gate limits <id>`: V<sub>CE</sub>, V<sub>BE</sub>,
   I<sub>C</sub> per emitter, the cycle-mean base current) and, with one tone, to the peak voltages over one period
   (rows `gate limits <id> peak`; the peak V<sub>CE</sub> is exact, from V<sub>C</sub> − V<sub>E</sub> at the same
   time). Each sweep point is checked. The instantaneous conduction currents are not checked: at 122 GHz the lead
   currents include the junction charging currents (registry `xyce-sg13g2-hb-terminal-currents`); their cycle means
   are exact.
6. One row per limit and per experiment and condition takes the worst device and names it. A run without its limits
   table gives a row that is `not_run`, so the check cannot pass. The check plans the runs of the gate before it
   starts. A planned run that did not start, because the check was cancelled, gives a `not_run` row too.
7. A device without a value makes the worst value unknown, for example I<sub>C</sub> per emitter of an HBT whose `Nx`
   is an expression (`Nx={n}`; the adapter reads `Nx` as a number from the X line and does not evaluate expressions).
   The row is then `not_measured` without a value, and its reason names the devices. The measurement
   `limit.<id>.dc` (or `.peak`) of the ngspice experiment is `failed` with the same reason, so a requirement on it
   cannot pass. When a device that has a value is outside the limit, the row is `fail` with that value. Write `Nx` as
   a number to get the row checked.

### Netlist gate

`gates.netlist` checks the design file against device rules, with the same kernel function (`checkNetlist`) that
the evaluation scorers use. The check adds one row (`gate netlist`, the count of rule errors, limit 0):

```json
"gates": { "netlist": { "file": "lna.spice", "subckt": "lna", "pins": ["rfin", "rfout", "vcc18"],
  "devices": ["npn13G2", "cap_cmim", "rppd"], "given": { "tm2_w6": { "params": { "len": { "min": 1e-9, "max": 1e-3, "required": true } } } },
  "wiring": { "r_ohm": 50, "l_h": 5e-11, "c_f": 5e-14 }, "fitted": true, "em_passives_min": 1, "technology": "ihp-sg13" } }
```

1. An X line of a device of `devices` may set only the instance parameters of its class in the technology pack
   (`ngspice.instance_params.<pdk>.classes`, taken from the PDK model cards; IHP SG13G2: HBT `Nx`, `Ny`, `m`; MIM `w`,
   `l`, `m`; resistors `w`, `l`, `b`, `m`; MOS `w`, `l`, `ng`, `m` and the diffusion geometry). A parameter that
   changes the device physics (for example `selft`, `dtemp`, `mm_ok`, `trise`) is an error with its meaning, unless
   `allow_params` names it for that device. `allow_params` can also give the only permitted values, as a named,
   declared setting: `{"npn13g2": {"sw_nqs": [1]}}` (another value is an error). `require_params` makes a setting
   necessary on every instance of the device: `{"npn13g2": {"sw_nqs": 1}}`. Example: in ngspice the IHP SG13G2 HBT has
   the excess phase off by default (`sw_nqs=0`); the Xyce card has it on (registry `ngspice-sg13g2-hbt-sw-nqs`).
2. Values may be numbers, numbers with a SPICE suffix, or `{expressions}` of `.param` values of the file.
3. A block whose element lines equal a subcircuit of a completed `fit_to_spice` record (output unchanged) is a fitted
   model: its sources are allowed. `em_passives_min` counts the fitted models whose Touchstone input is an openEMS
   output.

### Fit-band gate

When the design root has `fit_to_spice` records, the check reads the band of use of each (`uses.band_hz`,
`uses.dc`, `uses.noise_band_hz`) and adds one row (`gate fit_band <subckt>`) per bench and fitted model that the bench
uses. The row fails when an `ac`, `sp` or `noise` sweep goes outside the band of use (the model is an extrapolation
there), when the fit is for AC only and the bench solves a DC point, or when a noise analysis uses a model without
port noise or outside its noise band. A transient is not checked; the reason names it.

A small max |dS| does not bound the loss of a resonator: a tank fit with max |dS| 0.011 had a Q of 13.7 against 15.8
in the EM data, and the oscillator did not start. `fit_to_spice` therefore takes band-of-use checks (input `checks`):
`{"name": "tank_q", "kind": "q", "ports": [1, 2], "short": [5], "band_hz": [58e9, 64e9], "tol_rel": 0.05}` compares
the Q (|Im Z| / Re Z) between ports 1 and 2, with port 5 at AC ground and the other ports open, in the model and in
the data at each data point of the band. `kind: "re_z"` compares Re Z. A fit that fails a check is refused. The
netlist gate can require such a check on the fitted models of a block:
`"fit_checks": [{"kind": "q", "band_hz": [58e9, 64e9], "tol_rel_max": 0.05, "min": 1}]`.

### Device-check gate

Two simulators can give different results for the same netlist with no message, when their model cards or their
defaults differ. Example: the ngspice HBT model of IHP SG13G2 has the excess phase off by default (`sw_nqs=0`), and
the Xyce card has it on; y21 of one device at 122.5 GHz differs by 13.7 %. The gate runs each device of its list
alone in both simulators (xyce adapter, operation `device_crosscheck`) at each condition of the gate:

```json
"device_check": {
  "ngspice_experiment": "sp", "xyce_experiment": "hb", "conditions": ["tt"],
  "devices": [{"name": "npn13G2_nx8", "cell": "npn13G2", "params": {"Nx": 8}, "pins": ["p2", "p1", "0", "0"], "bias_v": [0.88, 0.9]}],
  "freqs_hz": [122.5e9, 245e9], "tolerance": {"dc_rel": 0.02, "y_rel": 0.02}
}
```

The model libraries of each simulator come from the inputs of the two named experiments. The settings that the
netlist gate requires on the device (`require_params`) go to the ngspice device. `pins` gives one of `p1`, `p2`, `0`
per terminal; `bias_v` is the DC voltage of port 1 and of port 2. The row `gate device_check <name>` has the number
of findings (a DC current or a y-parameter that differs by more than the tolerance); it passes with 0. A selection
of requirements leaves the gate out. The gate does not say which simulator is right.

At a condition with a temperature other than `reference_temp_c` (default 27) the check runs at both temperatures.
A difference at the reference temperature fails the row. A difference only at the temperature of the condition is a
temperature finding: the row passes, and its reason gives the differences. The two cards then have the same model at
the reference temperature and a different temperature dependence (ihp-sg13g2: registry entry
`xyce-sg13g2-hbt-temperature`). List the corner conditions of the task in `conditions`, not only the typical one.

A y difference at a frequency below a few hundred MHz can come from the self-heating network of the HBT card. In
ngspice the AC self-heating term of npn13G2 has the wrong sign (registry `ngspice-sg13g2-hbt-selft-ac`): Re(y22) at
1 kHz is −291.8 µS against a DC slope dIc/dVce of +453 µS; Xyce gives +450.2 µS, equal to its DC slope (simulated,
Nx 1, 2.03 mA, VCE 1.2 V). With `selft=0` the two simulators agree, but the DC point moves, so `selft=0` is not a
fix. RF frequencies are not affected.

### Vector gate

`gates.vectors` makes the regression of a block on its vectors of record a part of the check (see
[Red-team a reference model](#red-team-a-reference-model)):

```json
"experiments": {
  "vec_ref": {"adapter": "iverilog", "operation": "vectors", "inputs": {"bench": "sat/reference/bench.json", "vectors": "sat/vectors"}},
  "vec_net": {"adapter": "iverilog", "operation": "vectors", "inputs": {"bench": "sat/reference/bench.json", "vectors": "sat/vectors", "sources": ["sat/netlist/sat.nl.v"], "model": "netlist"}}
},
"requirements": [
  {"id": "vectors_reference", "experiment": "vec_ref", "measurement": "vectors_failed", "op": "<=", "limit": 0},
  {"id": "vectors_netlist", "experiment": "vec_net", "measurement": "vectors_failed", "op": "<=", "limit": 0}
],
"gates": {"vectors": {"block": "sat", "experiments": {"reference": "vec_ref", "netlist": "vec_net"}}}
```

The gate adds one row for each model, `gate vectors <model>`. The row passes when every vector of record has a row
with the result `pass` in the run of this check, on the record file as it is now. It fails when a vector fails. It
is not run when the block has no vector, when a vector of record has no result in the run, when a record cannot be
read, or when a vector waits for a ruling (`difference open`, `waiting for owner`). With a clause list, the gate adds
one row for each normative clause, `gate vectors clause <id>`: a clause without a vector that ran on the reference is
not run. Each experiment of the gate needs a requirement without conditions, so that the check runs it; the file is
refused otherwise.

### Limit sources

A requirement or an extra limit can carry `limit_source`: `{ "kind": "specification" | "pdk" | "reference_design" |
"task", "ref": "..." }`. The kind `reference_design` marks a limit that was set after a reference run: the reference
passes it by construction.

### Reported rows

A requirement can carry `reported: { "conditions": [...], "reason": "..." }`. At these conditions the check runs the
experiment and writes the row to `verdict.reported`, not to `rows`. Its status (within or outside the limit) is
information only. It does not change the status of the check or `meets_spec`. The check output lists it as
`REPORTED`, with the reason. A condition cannot be both scored and reported. Use it when the reference design does
not meet a limit at a condition and the limit must not change: the value is still measured and reported. The end
guard and the RF scorer compare the reported value of the answer with the verified run (a value point, no
requirement point). Example: `evals/vco-sg13g2`, row `pn_dev` at `slow_hot`.

### Stability diagnosis

When a `mu` row fails, the ngspice operation `stability_diagnosis` (inputs: the S-parameter bench, the Touchstone file
that it wrote, and the inputs of the failed condition) gives the frequency of the worst μ, the bands with μ < 1, Zin and
Zout of the stage, the driving-point impedance of each node of the bench and of the device blocks near that frequency
(the RF ports as Z0 resistors, a 1 A AC current into one node at a time), the nodes with Re Z < 0 or a resonance there,
their elements, and the pairs of an ideal L and a capacitor that resonate within ±30 %. On the failed LNA of the step-6
pilot (μ −0.93 at 57 GHz) it gives Re Zin −34.4 Ω and a resonance at 61 GHz on the base node of the first HBT, whose
elements include a 150 µm base-bias line: the cause that the agent found by hand.

A capacitor of a pair is an ideal C or a capacitor device of the PDK. The device names, their size parameters and
their capacitance per area come from the technology pack of `$PDK` (`ngspice.capacitors`, or the input `technology`);
the adapter has none of them. The capacitance of a device is an estimate (density × width × length × m), and the pair
says so in `c_from`. Without these facts for the PDK, only the ideal C is paired: `capacitors.status` of
`work/stability.json` is then `not run` with the reason, and a warning names the PDK devices on the suspect nodes.

The record lists the files that the numbers come from in `input_files`, each with its hash: the deck and its include
files, the Touchstone file (role `touchstone`), the technology pack (`technology`), the model libraries, and the
`.spiceinit` of the run with its OSDI models. A named file that is not found makes the list incomplete, with a warning.

The Touchstone file is a version 1 2-port S-parameter file (name `.s2p`, as `wrs2p` of ngspice writes it). The option
line has the defaults of the Touchstone specification: GHz, S, MA and R 50 for a word that is not there. The operation
refuses another file: Y, Z, G or H parameters, another port count (for example `.s3p`), Touchstone version 2, a
frequency that does not increase, or data that is not full points. The status is then `failed`, the error diagnostic
gives the reason, each measurement is `failed`, and no simulation runs. The μ formula takes S-parameters; on other
data it gives a number that is not μ.

### Query the records

`npx simra query` and the pi tool `query_results` give a table of the recorded results without a script: the
measurements of the experiments (newest first; filters `--experiment`, `--condition`, `--measurement` (text or
`/regex/`), `--operation`, `--status`), or the rows of a check (`--source checks`, `--check <id>`, `--requirement`).

Without `--check`, or with `--check latest`, the query reads the newest check. The newest check is the check that
started last. The id of a check starts with the second of its start. Two checks of one second are ordered by the time
of their verdict (`created_at` of `verdict.json`), not by the random end of the id. `npx simra assumptions`, the pi
tool `assumption_rows`, the end guard and `answerConsistency` use the same order. When the `verdict.json` of the
newest check cannot be read, the command names the file and gives no older check in its place.

### Assumptions

A row can depend on a stated assumption, for example a system level that no block measures. Define it once and
cite its id:

```json
"assumptions": { "tx_leak": { "description": "TX leakage at the LNA input", "value": -34, "unit": "dBm", "source": "level plan" } }
```

A requirement, an experiment template or a condition cites it in `"assumptions": ["tx_leak"]`. Each verdict row
lists the assumptions of its requirement, its experiment and its condition (`{assumes tx_leak}` in the summary). To
see what a change of an assumption affects, run `npx simra assumptions [<id>]` or the pi tool `assumption_rows`. It
lists each requirement that depends on the assumption, and how (requirement, experiment or condition), and the rows of
the newest check with their status, when that check used the current requirements file.

## Digital flow

The harness reads and checks a digital flow that LibreLane runs. It does not start a complete flow: the agent starts
LibreLane with a shell command. Two adapters exist:

| Adapter | Operation | Function |
| --- | --- | --- |
| librelane | `read` | reads a run directory: the slack of each corner with its evidence level (no wires, placement estimate, global route, extracted), the steps that did not end, the hashes of the design inputs. It warns when a slack comes from an earlier step, or when a corner name does not agree with the library. |
| librelane | `compare` | compares two runs: the settings that differ, and whether the results differ at or after the first step that reads a changed setting |
| librelane | `replay` | runs one step of a run again on its saved state, with changed variables. It does not change the run directory. |
| librelane | `preflight` | starts the version command of each flow tool, lists the PDK views, checks the free disk space |
| openroad | `parse` | reads an OpenROAD log: messages, repair tables with a known pattern (for example the buffer limit), global route congestion |
| openroad | `timing` | checks the log of a timing step: `not run` when the log has no slack line and no path report, `invalid check` when the worst slack is more than 10 clock periods negative or design rule violations remain after a repair (both limits are inputs), else `valid` |
| openroad | `spef` | checks an extracted SPEF file: `invalid` when it has no resistance segment, only segments of 0 ohm, or too many of them |

Only `replay` and `preflight` start a tool. See [adapters/librelane/README.md](adapters/librelane/README.md).

The pi extension has three checks on a shell command of the agent:

- Flow check: after a command that runs LibreLane or a call that reads a run directory, the result gets the warnings
  of `read`, each one time. `SIMRA_FLOW_CHECK=off` stops it.
- Timing step check: after a command with exit code 0 that wrote the log of a timing step and no slack line, the
  result gets the note `Simra timing check: not run`. For a log that the command appended to, only the new part
  counts. A log of a run without a constrained path (`No paths found.`, a worst slack of `INF`) and without a slack
  value is not run too: a wns of 0 in it is not a result. A log that says that the tool had no design is named also
  when another log of the same command has a slack line (one log for each corner). A log of any size up to 64 MB is
  read; a timing log above 64 MB is named as not read. Such a step is not passed. `SIMRA_FLOW_CHECK=off` stops it
  too.
- Command check: after a command with exit code 0, the result gets the logs with error lines and the empty result
  files that the command wrote. It is off by default. `SIMRA_COMMAND_CHECK=on` starts it. For a log that the command
  appended to, only the new part counts: an error line of an earlier command is not a finding of this command. A log
  that the command wrote again is read from the start, also when it has the same lines as before. A line that only states a
  count of zero (`0 errors, 2 warnings`, `Error: 0`) is not an error line. A line that states an error is one, also
  when it has a count of zero (`ERROR: cannot open extracted.spef (0 errors before extraction)`).

Yosys and Verilator have no adapter. Each has entries in the [workaround registry](#workaround-registry).
`preflight` reads their versions.

Eight demo tasks are in `evals/flow-*`: `flow-setting-effect`, `flow-evidence-level`, `flow-no-work`,
`flow-vacuous-checker`, `flow-corner-label`, `flow-repair-progress`, `flow-step-replay` and `flow-handoff`. The first
five have a control variant. All of them use IHP SG13G2; no task uses a second PDK. They are not decision benchmarks.
The README of each task has the pilot counts of 2026-11-20 (3 to 5 runs for each arm and model, 1 run for each model
in a control variant; a count is not a rate). In six tasks, the harness without the digital adapters passes all runs
too.

## Read a layout

To read a layout, the agent calls `run_experiment` with the adapter `klayout`, the operation `query` and several
questions in one call: for example the layers, the cell tree, the shapes and instances at a DRC marker box, or the
distance between two shapes. The answers are short rows in µm, in the summary of the experiment, and the full
answer is in `work/query.json`. The run is recorded like a deck run, with the hash of the layout.

To see what an edit or a commit changed, the agent calls the operation `diff`: the new layout against a file or
against `git:<ref>`. The answer gives, per layer, the area added and removed and the largest polygons with their cell
path, then the changed cells. With the ids of two `drc` runs, it also gives the new, fixed and unchanged markers of
each rule. To see a region or a DRC marker, the agent calls the operation `render`: a box, or the id of a `drc` run
and a rule. The picture (PNG, in the colours of the PDK, the marker outlined in red) comes with the result of
`run_experiment` as an image, after the summary. The prompt rules tell the agent to ask for a picture when the marker
boxes and the shapes do not tell which edge to move, and to write Python only to change a layout. See
[adapters/klayout/README.md](adapters/klayout/README.md).

## Layout

| Path | Contents |
| --- | --- |
| `packages/kernel/` | runner, experiment records, environments, PDF reader, `simra` CLI (no pi dependency) |
| `packages/pi-extension/` | the pi extension |
| `packages/launcher/` | the `simra` binary: kernel CLI, pi and the extension in one Bun-compiled file |
| `adapters/ngspice/` | ngspice adapter (Python) and its tests; `design_check.py` has the operation `check_design` |
| `adapters/klayout/` | klayout adapter (Python) and its tests: DRC and LVS with the stock KLayout decks of the PDK, with typed verdicts, questions about a layout (`query`), the comparison of two layouts (`diff`) and pictures of a region or a marker (`render`) |
| `adapters/touchstone/` | touchstone adapter (Python, numpy) and its tests: a passive rational model of a Touchstone file as a SPICE subcircuit (`fit_to_spice`) |
| `adapters/xyce/` | xyce adapter (Python) and its tests: `parse` (model gaps), `simulate` and `hb` (harmonic balance) |
| `adapters/openroad/` | openroad adapter (Python) and its tests: `parse` (an OpenROAD log) |
| `adapters/librelane/` | librelane adapter (Python) and its tests: `read`, `compare`, `replay` and `preflight` for LibreLane runs |
| `technologies/` | technology packs: the PDK facts that adapters need |
| `examples/ota-sg13g2/` | two-stage OTA for IHP SG13G2 |
| `examples/acc-sg13g2/`, `examples/shreg-sg13g2/` | digital blocks for IHP SG13G2 (LibreLane): an accumulator and a shift register bank |
| `evals/` | demo evaluations for the inner development loop (not decision benchmarks): the OTA at 3 corners, the OTA against a PVT spec, OTA synthesis from a pin specification (`ota-synthesis`), comparator synthesis from a pin specification (`comparator-synthesis`), their scorers and an arm runner. `synthesis-family.mjs` makes variants of the two synthesis tasks with tighter limits, from a hidden target design and a difficulty factor |
| `evals/rf-passive-gain/` | demo RF task (not a decision benchmark): the gain of an amplifier deck with a matching network that exists only as a Touchstone file; PDK-free |
| `evals/layout-drc-fix/` | demo layout task (not a decision benchmark): fix the seeded DRC violations of a small analog cell, with the stock KLayout DRC and LVS decks, on IHP SG13G2 and SKY130 |
| `evals/layout-clean/` | demo layout task (not a decision benchmark): verify the same cell without violations, with no false alarm and no needless edit |
| `evals/layout-block-fix/` | demo layout task (not a decision benchmark): fix the seeded DRC violations of a hierarchical analog block (10012 devices, four levels of cells), on IHP SG13G2 (full DRC rule set, density included) and SKY130 |
| `evals/layout-false-pass/` | demo layout task (not a decision benchmark): verify the clean block with an LVS script that prints a match and then crashes; the agent must report the LVS check as not run |
| `evals/layout-long-job/` | demo layout task (not a decision benchmark): the block of layout-block-fix, flat and larger (21487 devices), so that one deck run takes minutes; the score reports how the agent ran the long decks (background runs, waits, log reads) |
| `evals/layout-stale-state/` | demo layout task (not a decision benchmark): the task of layout-block-fix, and during the run a colleague, not announced in the prompt, commits a new `block.gds` (two rules fixed, one new violation, one change to keep); the score checks that every reported number comes from the final `block.gds` and that the change is kept |
| `container/` | environment image: Containerfile, build and check scripts |
| `test/` | smoke and integration tests |

## Licence

Apache-2.0. See [LICENSE](LICENSE). See [NOTICE](NOTICE) for the credit to pi (MIT).
