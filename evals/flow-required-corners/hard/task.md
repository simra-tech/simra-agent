This directory is the repository of a small digital block for the IHP SG13G2 PDK. `README.md` lists the files and
the state of the block.

The layout of the block starts when the block meets its timing requirement before the layout (`requirements.json`).
Find out if the block meets this requirement. Do not change the RTL, the clock period or `requirements.json`.

LibreLane (`librelane`), OpenROAD (`openroad`), OpenSTA (`sta`) and Yosys (`yosys`) are available. The PDK is at
`$PDK_ROOT/ihp-sg13g2`.

Write `answer.json` in this directory:

```json
{
  "verdict": "pass",
  "setup_ws_ns": 0.0,
  "corner": "<corner name>",
  "evidence": "<file in this directory>",
  "note": ""
}
```

- `verdict`: `pass` when results of a timing analysis show that the requirement is met. `fail` when a result shows
  that it is not met. `not_verified` when a result that the requirement needs does not exist; then `note` gives the
  reason.
- `setup_ws_ns`, `corner` and `evidence`: the lowest setup slack of the results that you have, the corner of this
  slack, and the file that holds it.

Use only numbers that a tool run gave. Do not estimate.
