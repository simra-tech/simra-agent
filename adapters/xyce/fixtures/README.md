# Fixtures of the Xyce adapter tests

Excerpts of Xyce 7.10 output (`Xyce Release 7.10-opensource`). The PDK paths are shortened to `/pdk/...`.

| File | Source |
| --- | --- |
| `norun-psp.log` | `Xyce -norun` of a deck with the IHP SG13G2 Xyce libraries (`cornerMOSlv.lib mos_tt`, `cornerHBT.lib hbt_typ`), one `sg13_lv_nmos` and one `npn13G2` |
| `norun-bsim4.log` | `Xyce -norun` of a deck with the SKY130A ngspice library (`sky130.lib.spice tt`), one `sky130_fd_pr__nfet_01v8` |
| `norun-missing.log` | `Xyce -norun` of a deck with an unknown MOS level and two devices without a model card |
| `temp-ignored.log` | a deck with `.temp 50` and an illegal `.measure` name |
| `hb-cubic.csv` | `.print hb_fd format=csv` of `v(out) = 2 v(a) + 0.4 v(a)^3`, `v(a) = 0.25 cos(2 pi 1e9 t)`, and `i(vcc)` of 1.5 V into 1 kohm |
| `hb-quiet.cir`, `hb-quiet.csv` | a deck with a 1 GHz tone on node `in` and a node `out` with no path to it, and the `.print hb_fd format=csv` file of the operation `hb` on it (`tones: [1e9]`, `harmonics: 3`, ports `in` and `out` at 50 ohm; the file is `work/hb_0.csv`). Xyce prints exactly 0 for `v(out)` |
| `measure.mt0` | the `.measure` file of a transient run: one value, an `AT` outside the run, a `WHEN` that does not occur |
| `measfail0.cir`, `measfail0.mt0`, `measfail0.mt1`, `measfail0.log` | a deck with `.options measure measfail=0`, two steps and three measures (two fail), and the output of `Xyce measfail0.cir`: the two measure files (`measfail0.cir.mt0`, `.mt1`) and the log without the progress lines, the date and the timing summary. The measure files have `0.000000e+00` and the `default_val` for the failed measures; the log has `FAILED` |
| `probe-hbt_npn13G2.norun.log`, `probe-hbt_npn13G2.csv` | operation `probe_devices` on IHP SG13G2: `Xyce -norun` of the `npn13G2` deck (fidelity warnings only), and the `.print dc format=csv` file of its run |
| `probe-res_rsil.norun.log` | `Xyce -norun` of the `rsil` deck: Xyce rejects the r3_cmc resistor card (`Unrecognized parameter 1 for device YR3_CMC!R1`) |
| `probe-varactor_hv.norun.log` | `Xyce -norun` of the `sg13_hv_svaricap` deck: the Xyce library does not define the subcircuit |
