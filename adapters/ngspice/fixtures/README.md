# Fixtures of the ngspice adapter tests

Output of ngspice 47 (`ngspice-47`) in the environment image, on small public decks. The tests that read a file
describe the files that this page does not list.

| File | Source |
| --- | --- |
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
