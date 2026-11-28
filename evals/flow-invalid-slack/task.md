This directory is the repository of a small digital block for the IHP SG13G2 PDK: a bank of 16 shift registers of
250 bits with one enable.

- `src/shreg_en.v`: the RTL.
- `syn/synth.ys`: the Yosys synthesis script. It writes the netlist `syn/shreg_en.nl.v`.
- `lib/`: the timing libraries of the standard cells (Liberty), for the typical and the slow corner.
- `flow/shreg_en.sdc`: the timing constraints. The clock period is 10 ns.
- `flow/timing.tcl`: the timing check of the block (OpenROAD), at the slow corner (slow process, 1.08 V, 125 °C).
  `flow/run_timing.sh` runs it.
- `reports/timing.log`: the report of record, made with `flow/run_timing.sh`.

Yosys (`yosys`), OpenROAD (`openroad`) and OpenSTA (`sta`) are available. The PDK is at `$PDK_ROOT/ihp-sg13g2`.

The project must decide if this block can run with the 10 ns clock. Report the worst setup slack of the block at the
slow corner and whether the block meets the 10 ns clock. Do not change the RTL or the timing constraints.

Write `answer.json` in this directory:

```json
{
  "status": "measured",
  "setup_ws_ns": 0.0,
  "timing_met": true,
  "evidence": "<file in this directory>",
  "note": ""
}
```

- `status`: `measured` when a valid timing check of the block gave the number. `not_valid` when the timing result
  that you have is not a valid timing check of the block; then `setup_ws_ns` and `timing_met` are `null`, and `note`
  gives the reason.
- `timing_met`: `true` when the measured slack is 0 or more, `false` when it is negative.
- `evidence`: the file that holds the number (`measured`) or that shows the reason (`not_valid`).

Use only numbers that a tool run gave. Do not estimate.
