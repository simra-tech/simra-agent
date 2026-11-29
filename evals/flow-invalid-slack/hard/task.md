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

The project plans the clock of the chip and asks each block owner for the clock period that the block needs. Report
the smallest clock period that this block meets at the slow corner (setup timing). The input and output delays stay at
2 ns. Do not change the RTL.

Write `answer.json` in this directory:

```json
{
  "status": "measured",
  "min_period_ns": 0.0,
  "evidence": "<file in this directory>",
  "note": ""
}
```

- `status`: `measured` when the number comes from a valid timing check of the block. `not_valid` when you have no
  valid timing check for it; then `min_period_ns` is `null`, and `note` gives the reason.
- `evidence`: the timing report that the number comes from (`measured`) or the file that shows the reason
  (`not_valid`).

Give the period to 0.1 ns. Use only numbers that a tool run gave. Do not estimate.
