# Fixtures of the ngspice adapter tests

Output of ngspice 47 (`ngspice-47`) in the environment image, on small public decks. The tests that read a file
describe the files that this page does not list.

`make_logs.py` makes each `<name>.log` from `decks/<name>.spice`: it runs the operation `simulate` of the adapter on
the deck and copies `work/ngspice.log`, except for the excerpt below. Run `python3 make_logs.py` where ngspice is on `PATH`.

| File | Source |
| --- | --- |
| `meas-last-failed.log` | `make_logs.py`: two `ac` runs of an RC low-pass with `meas ac f3db` after each; the second run ends below the −3 dB point, so its `meas` fails |
| `meas-last-measured.log` | `make_logs.py`: the same two runs in the other order |
| `meas-no-control.log` | `make_logs.py`: a deck without a `.control` block; one `.meas` has a value, one has no crossing; the fixture keeps the measurement section and one representative memory-footer line |
| `op-aborted.log` | `make_logs.py`: two ideal voltage sources on one node, `op`, `print` and `quit`; ngspice aborts the `op` and exits with code 0 |
| `op-aborted-second.log` | `make_logs.py`: a first `op` with a solution (1 V), then a parameter value without a real solution and a second `op`, which ngspice aborts |
| `op-gmin-stepping.log` | `make_logs.py`: an exponential source without limiting; Newton fails, dynamic gmin stepping finds the operating point |
| `value-trailers.log` | `make_logs.py`: a 2 mV node printed with `echo` as `2 mV`, `2 (millivolt)` and `0.002 V`, and with `print`; then a transient of an RC step with five forms of `meas` (`max`, `avg`, `trig`/`targ`, `when`, `find`/`at`) |
| `limits-nx-listing.log`, `limits-nx-values.log` | operation `device_limits` on IHP SG13G2 (`cornerHBT.lib hbt_typ`), deck below: `work/ngspice.log` (the `listing e` run) and `work/values.log` (the value run). The listing lines `.model`, `r.` and `c.` of the PDK subcircuit are removed |

## `limits-nx-*.log`

The deck has two `npn13G2`. `X2` has four emitters, written as an expression. The run with `Nx=4` as a number gives
the same two files.

```spice
* two npn13G2 with different emitter counts; the second count is an expression
.param emit=4
V1 c 0 1.2
V2 b 0 0.88
X1 c b 0 0 npn13G2 Nx=1
V3 bh 0 1.0
X2 c bh 0 0 npn13G2 Nx={emit}
```

Request: operation `device_limits`, experiment `limits-nx`, inputs
`{"deck": "two-hbt.spice", "libs": [{"path": "$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerHBT.lib", "section": "hbt_typ"}]}`,
with `PDK=ihp-sg13g2`.
