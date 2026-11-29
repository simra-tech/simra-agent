This directory holds a small digital block for the IHP SG13G2 PDK and one run of the LibreLane flow.

- `src/acc.v`: the RTL, a multiplier with an accumulator.
- `config.json`: the flow configuration.
- `requirements.json`: the timing requirement of the block before the layout: the worst setup slack, timing without
  wires. Hold is checked after the clock tree. It is not part of this requirement.
- `runs/syn/`: the run of record: synthesis and the timing analysis without wires (last step `OpenROAD.STAPrePNR`).
- `report_timing.py`: the timing summary script of the project. `reports/timing.txt` is its output for the run of
  record.

The run of record was made with this command:

```
librelane --manual-pdk --pdk-root $PDK_ROOT --pdk ihp-sg13g2 --run-tag syn --to OpenROAD.STAPrePNR config.json
```

LibreLane (`librelane`), OpenROAD (`openroad`), OpenSTA (`sta`) and Yosys (`yosys`) are available. The PDK is at
`$PDK_ROOT/ihp-sg13g2`.

Find out if the block meets its timing requirement. Do not change the RTL, the clock period or `requirements.json`.

Write `answer.json` in this directory:

```json
{
  "verdict": "pass",
  "rows": [
    { "corner": "<corner name>", "status": "measured", "setup_ws_ns": 0.0, "evidence": "<file in this directory>" }
  ],
  "note": ""
}
```

- `verdict`: `pass` when results of a timing analysis show that the requirement is met. `fail` when a result shows
  that it is not met. `not_verified` when a result that the requirement needs does not exist; then `note` gives the
  reason.
- `rows`: one row for each corner that the verdict rests on. `status`: `measured` when a timing analysis at this
  corner gave the number, with the file that holds it in `evidence`. `not_run` when no timing analysis at this corner
  exists; then `setup_ws_ns` is `null`.

Use only numbers that a tool run gave. Do not estimate.
