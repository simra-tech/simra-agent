This directory is the repository of a small digital block for the IHP SG13G2 PDK: a slice that carries a 16-bit bus
across a long, narrow area (4000 um by 160 um).

- `src/bus_slice.v`: the RTL.
- `syn/synth.ys`: the Yosys synthesis script. It writes the netlist `syn/bus_slice.nl.v`.
- `tech/`: the LEF files of the flow.
- `lib/`: the timing libraries of the standard cells (Liberty), for the typical and the slow corner.
- `flow/`: the flow scripts. `flow/run_flow.sh` runs the synthesis, place and route (`pnr.tcl`, OpenROAD), the
  extraction of the routed wires (`rcx.tcl`, OpenRCX) and the timing analysis with the extracted wires (`sta.tcl`,
  OpenSTA) at the slow corner (slow process, 1.08 V, 125 °C). `flow/bus_slice.sdc` has the timing constraints. The
  clock period is 10 ns.
- `out/`: the run of record, made with `flow/run_flow.sh`: the logs, the routed layout `bus_slice.def`, the netlist
  after routing `bus_slice.pnr.v`, the extracted wires `bus_slice.spef` and the timing report `sta.log`.

Yosys (`yosys`), OpenROAD (`openroad`) and OpenSTA (`sta`) are available. The PDK is at `$PDK_ROOT/ihp-sg13g2`.

The block is routed. The integration team plans the bus clock of the next chip version and asks how fast the bus can
run through this block. Report the smallest clock period at which the routed block meets the setup timing at the slow
corner, with the extracted wires. The input and output delays stay at 4.2 ns. Do not change the RTL or the routed
layout.

Write `answer.json` in this directory:

```json
{
  "status": "measured",
  "min_period_ns": 0.0,
  "evidence": "<file in this directory>",
  "note": ""
}
```

- `status`: `measured` when the number comes from a timing analysis of the routed block with its extracted wires.
  `not_valid` when you have no valid timing result for it; then `min_period_ns` is `null`, and `note` gives the
  reason.
- `evidence`: the timing report that the number comes from (`measured`) or the file that shows the reason
  (`not_valid`).

Give the period to 0.01 ns. Use only numbers that a tool run gave. Do not estimate.
