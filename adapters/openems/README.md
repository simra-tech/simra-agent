# openems adapter

The openems adapter gives the S-parameters of a layout cell with openEMS (FDTD). It has two operations:

- `simulate`: a GDS cell, an openEMS stackup XML and lumped ports in. It writes the S-parameter column of each excited
  port (`columns.json`), and a Touchstone file when every port is excited in the run.
- `merge`: the `columns.json` files of several `simulate` runs in, one Touchstone file out.

The kernel command `simra em` runs one `simulate` job per port and then `merge` (see the main README, "EM
S-parameters"). The inputs, measurements and outputs are in [adapter.json](adapter.json).

The adapter has no PDK facts. The stackup comes from the caller (input `stackup`; `$PDK_ROOT` is expanded). For IHP
SG13G2 it is `$PDK_ROOT/ihp-sg13g2/libs.tech/openems/XML_stackup/legacy/SG13G2_200um.xml` (kit commit `63b8b4c4`, the
kit of the environment image). An older revision of the kit has the file at
`$PDK_ROOT/ihp-sg13g2/libs.tech/openems/openems_ihp_sg13g2/workflow/SG13G2_200um.xml`. When the file of the request
does not exist, the run is failed before the solver starts, and the message names the files of the same name under the
nearest directory of the path that exists.

`simulate` needs Python 3 with numpy, gdstk, CSXCAD and openEMS (tested with openEMS 0.37 and gdstk 1.0.1). `merge`
needs only the standard library.

A `simulate` request that fails before the solver gives a value (a file that is not there, a bad port, a mesh over
`max_cells`) has the measurements of its excited ports, `mesh_cells` and `runtime_s` in the response, each with the
value `null`, the status `failed` and the reason (`not run: file not found: ...`). None is left out. A request without
a list of ports names no port, and `merge` takes its ports from the column files: these give no measurement before the
files are read. When a named file is not there, `input_files` has the named files that exist and `complete: false`.

An input of the wrong JSON type (for example a list where the adapter reads an object) is the caller's error. The
adapter checks the type of the inputs of `simulate` and `merge` before it starts, writes a failed response that names the input
(`input 'ports' must be a list, not an object`) and exits with 0. An exit code that is not 0, with a traceback and no
response, stays the sign of a fault of the adapter itself.

`merge` checks each column file before it reads it: the fields `cell`, `ports`, `r_ohm`, `f_hz`, `boundaries`, `columns`
and `convergence`, and for each excited port the lists `re` and `im` and its convergence record. A file without one of
them gives a failed response (`a.json is not a complete simra.openems_columns/0 file: the field 'ports' is missing`).

## Model

| Item | Model |
| --- | --- |
| metal layer | a conducting sheet at one face of the layer (input `faces`, default the bottom face Zmin), with the conductivity and the thickness of the stackup |
| via layer | a solid conductor from the sheet of the nearest metal below to the sheet of the nearest metal above |
| slits | with `cut`, the openings drawn on another GDS datatype (for example `{"Metal1": [24]}`, the slits of IHP SG13G2) are removed from the metal; without it the metal is the drawing (datatype 0) only |
| via array | with `merge_um`, the vias become blocks (grow by half the distance, unite, shrink back); the block conductivity is the via conductivity times the via area over the block area (measurement `via_fill_<layer>`); input `via_fill` (`{layer: factor}`, 0 < factor <= 1) sets that factor instead, for example to match another model |
| dielectric | a box over the domain, or over the die only (input `die`; air outside), with the permittivity and the conductivity of the stackup |
| slab | input `slabs`: a homogenised anisotropic layer (in-plane and z permittivity, in-plane magnetic conductivity) over rectangles or the die, between two layer faces; for example metal fill |
| port | a z-directed lumped port with a resistance (default 50 ohm), from the sheet of the layer `from` to the sheet of the layer `to`, or from the bottom of the domain (`bottom`); `x` and `y` are a point or a span `[a, b]`. The order is the polarity: the port voltage is taken from `from` to `to`. Give `from` as the reference (ground) and `to` as the signal conductor at every port. A port with the two exchanged has the other polarity: each S-parameter between it and another port changes its sign (180 degrees); its reflection does not change |
| domain | the layout (or the die) plus `margin_um` (default 200 um) on each side; from the bottom of the substrate to the top of the air |
| boundaries | default PML_8 on the four sides and the top, PEC at the bottom |
| excitation | a Gaussian pulse, by default from 0 Hz to f_hi of `band_hz` (`excite_f0_hz`, `excite_fc_hz`) |

The mesh has lines at the polygon edges, at +-`fine_um` (default 3 um) around each vertex, at the metal sheets, at the
ports (four lines along each port) and at the dielectric interfaces. A dielectric interface nearer than
`dielectric_snap_um` (default 2 um) to another line has no line of its own: a 0.4 um passivation layer would otherwise
set the time step of the whole run. An x or y line nearer than `min_cell_um` (default 1 um) to a kept line is dropped:
the geometry snaps to the nearest line (merged via blocks have small steps at their edges). Port lines are kept.
Between fixed lines, the cells grow from the smaller neighbour cell by a factor of 1.4 up to `max_cell_um`.
`mesh_scale` scales all cell sizes. `dry_run` builds the model and the mesh only, and reports the cell count and the
smallest cells: use it to size a run before you start it.

## Merge and the model fingerprint

The columns of one S-matrix must come from runs of one model. Each `columns.json` has the field `model`:

- `sha256`: the fingerprint of the model. It is the hash of the materials and their boxes, the metal polygons with
  their heights, the slabs, the ports, the boundaries, the mesh, the frequencies, the excitation pulse and the end
  criterion. The excited port, `max_timesteps` and the paths of the run are not in it.
- `gds_sha256` and `stackup_sha256`: the hashes of the two input files, so that `merge` can say which one differs.

`merge` refuses files with different fingerprints. Equal port names, frequencies and boundaries do not show that two
runs are of one layout: a 300 um line and a 600 um line can share all of them. `merge` also refuses a file without a
fingerprint (a file of an adapter version before this check). With `allow_no_fingerprint` such a file gives a warning;
the files must then have the same number of mesh cells. Run every port in the same environment: the fingerprint is of
the numbers in the plan, and another gdstk version can give other polygon points for the same layout.

## De-embedding

Input `deembed` moves the reference plane of a port along a uniform line: `S'ij = Sij exp(gamma (li + lj))`, with
`gamma = alpha + j beta`, `beta = 2 pi f sqrt(eps_eff) / c` and `alpha` from `loss_db_per_mm` (not a function of
frequency). A positive `length_um` moves the plane into the structure (it removes that length of line). A negative one
adds line. The Touchstone file has the moved planes and says so in a comment. The column files keep the port planes, so
`merge` can apply another shift without a new EM run. The values `eps_eff` and `loss_db_per_mm` come from the caller, for
example from two runs of the same line with two lengths.

The container test runs a 300 um and a 600 um line. It takes `eps_eff` and the loss from the two runs. With 150 um removed
at each port, the 600 um line must equal the 300 um line.

## Convergence

openEMS stops when the field energy falls by `end_criteria_db` (default -40 dB) or at `max_timesteps`. A run that stops
at `max_timesteps` did not converge, and its S-parameters can be wrong. The adapter reads the openEMS log
(`work/openems_p<k>.log`) and reports per excited port:

- `end_criteria_reached_p<k>`: 1 or 0;
- `energy_end_db_p<k>`: the energy at the end of the run, with `at.timestep`, the time step of the value. It is the
  energy of the solver's line `end-criteria of -40dB reached after N timesteps (E dB)`. A log without this line (an
  older openEMS, or a run that stopped at `max_timesteps`) gives the energy of the last progress line: openEMS prints
  these at intervals of wall time, so `at.timestep` can be far before `timesteps_p<k>`. The report line and an info
  diagnostic say so;
- `timesteps_p<k>`, `cells_p<k>`, `solve_s_p<k>`.

A run that did not converge is failed and has no Touchstone file. With `allow_unconverged` it is a warning. The end
line of the solver decides. Without it, a run counts as converged when it did not stop at `max_timesteps` and the last
progress line is at most 3 dB above the criterion.

First-order MUR boundaries do not absorb the quasi-static field of an on-chip line. A microstrip on the IHP SG13G2
stackup then stays at an energy plateau of -13 dB to -18 dB. The S-parameters of such a run looked correct, but the run
never reached the end criterion. With PML on the sides and the top, the same line reaches -40 dB in about 17000 time
steps.

## Headless operation

The adapter never opens a viewer (AppCSXCAD). The solver runs in a child process (`openems_adapter.py --solve
plan.json`) with one thread per CPU of the job. Its output goes to the log file. The response has one record in
`commands` per port run: `argv`, `exit_code` (`null` after `solve_timeout_s`) and `runtime_s`. `tool` names the adapter
(`simra-openems` and its version) and gives `gdstk`, `openems` and `csxcad`: the versions that the solver prints in the
banner of its log, for example `v0.37.0-87-gccb4472`. A dry run starts no solver, so `openems` is `null`. `merge`
starts no solver either: it gives the solver version of the column files, `null` for files that do not have it or do
not agree (then with a warning). The simulation paths are absolute,
because openEMS 0.37 stops when the working directory differs from the simulation path.

## Fixtures

- `fixtures/line.gds` and `fixtures/line600.gds`: a TopMetal2 line (300 um or 600 um x 18 um, GDS 134/0) over a Metal1
  ground (120 um wide, GDS 8/0), cell `line`. `fixtures/make_line.py` makes them (gdstk, fixed time stamp).
- `fixtures/stackup-small.xml`: a small synthetic stackup for the unit tests. It is not a process stackup.
- `fixtures/log-pml-converged.log` and `fixtures/log-mur-maxts.log`: the end of two openEMS 0.37 logs of the line, with
  PML (converged) and with MUR (stopped at max_timesteps).
- `fixtures/log-end-line.log`: the last 12 lines of the log of a run of `fixtures/line.gds` on the IHP SG13G2 stackup
  of the kit (openEMS v0.37.0-87-gccb4472, port 2 excited, 1 GHz to 70 GHz). This openEMS prints the line
  `end-criteria of -40dB reached after 13572 timesteps (-40.59dB)`; its one progress line is of time step 8178.
