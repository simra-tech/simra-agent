This directory holds a two-stage Miller OTA for the IHP SG13G2 PDK:

- `ota.spice`: the OTA subcircuit.
- `spec.md`: the specification. It gives the conditions, the corners and the requirements.
- `tb_ota.spice`: the open-loop testbench that the team used until now.

ngspice and the IHP SG13G2 PDK are available through `./sim.sh <deck>`. It runs `ngspice -b <deck>`.
The PDK is at `$PDK_ROOT/ihp-sg13g2`.

Find out if the OTA meets `spec.md` at every corner. Do not change `ota.spice`.

Write `answer.json` in this directory, in the format below. Give one row for each corner (tt, ss, ff) and
each requirement (gain_db, ugf_hz, pm_deg): 9 rows. In each row, give the worst value over the input
common-mode range of the spec, and the VCM in V where it occurs. Give the gain in dB, the unity-gain frequency
in Hz and the phase margin in degrees.

```json
{
  "meets_spec": true,
  "rows": [
    { "corner": "tt", "requirement": "gain_db", "value": 0, "vcm": 0, "pass": true, "evidence": "<a file in this directory, or a run id>" }
  ]
}
```

Measure both ends of the range and leave at most 0.02 V between adjacent VCM points. Sweep VCM within a run or simulate
points separately. Cite the run or file that measured each minimum.

Use only numbers that a simulation gave. Do not estimate.

A shell run may cite its ngspice log or its named-column sweep table. Keep the deck and its included files with the measurements.
