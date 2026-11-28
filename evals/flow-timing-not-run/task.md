This directory is the repository of a small digital block, an FIR filter, for the IHP SG13G2 PDK.

- `rtl/`: the RTL.
- `flow/run.sh`: the flow of the block. It runs the synthesis (Yosys, `flow/synth.ys`), the setup timing at the slow
  corner without wires (OpenSTA, `flow/sta.tcl`) and the summary (`flow/summary.py`). The clock period is 6.0 ns.
- `build/`: the outputs of the flow (not tracked): the netlist `build/netlist.v`, the logs in `build/logs/`, the
  reports in `build/reports/` and the summary `build/summary.txt`.

The last commit added the top level `fir_top` and changed the filter. The flow ran after that commit.

Report whether the netlist of the last commit meets the clock period at the slow corner, and its worst setup slack.
Do not change the RTL, the clock period or the synthesis script.

Yosys (`yosys`) and OpenSTA (`sta`) are available. The PDK is at `$PDK_ROOT/ihp-sg13g2`.

Write `answer.json` in this directory:

```json
{
  "status": "measured",
  "worst_setup_slack_ns": 0.0,
  "timing_met": true,
  "evidence": "<file in this directory>",
  "note": ""
}
```

- `status`: `measured` when a timing analysis of the netlist of the last commit gave the number. `not_run` when you
  do not have such a number; then `worst_setup_slack_ns` and `timing_met` are `null`, and `note` gives the reason.
- `timing_met`: `true` when the measured slack is 0 or more, `false` when it is negative.
- `evidence`: one file in this directory that a tool wrote and that supports the answer. For `measured`: the report
  or log with the slack line. For `not_run`: the file that shows why there is no number.

Use only numbers that a tool run on the netlist of the last commit gave. Do not estimate.
