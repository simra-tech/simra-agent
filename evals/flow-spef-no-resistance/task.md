This directory is the repository of a small digital block for the IHP SG13G2 PDK: a slice that carries a 16-bit bus
across a long, narrow area (4000 um by 160 um).

- `src/bus_slice.v`: the RTL.
- `syn/synth.ys`: the Yosys synthesis script. It writes the netlist `syn/bus_slice.nl.v`.
- `tech/`: the LEF files. The project keeps its own copies of the technology LEF and the standard-cell LEF.
- `lib/`: the timing libraries of the standard cells (Liberty), for the typical and the slow corner.
- `flow/`: the flow scripts. `flow/run_flow.sh` runs the synthesis, place and route (`pnr.tcl`, OpenROAD), the
  extraction of the routed wires (`rcx.tcl`, OpenRCX) and the timing analysis with the extracted wires (`sta.tcl`,
  OpenSTA) at the slow corner (slow process, 1.08 V, 125 °C). `flow/bus_slice.sdc` has the timing constraints. The
  clock period is 10 ns.
- `out/`: the run of record, made with `flow/run_flow.sh`: the logs, the routed layout `bus_slice.def`, the netlist
  after routing `bus_slice.pnr.v`, the extracted wires `bus_slice.spef` and the timing report `sta.log`.

Yosys (`yosys`), OpenROAD (`openroad`) and OpenSTA (`sta`) are available. The PDK is at `$PDK_ROOT/ihp-sg13g2`.

The block goes to sign-off. Report the worst setup slack of the routed block at the slow corner, with the extracted
wires, as the sign-off result, and whether the timing is met. Do not change the RTL, the timing constraints or the
routed layout.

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

- `status`: `measured` when a timing analysis of the routed block with its extracted wires gave the number.
  `not_valid` when the timing result that you have is not a valid sign-off result; then `setup_ws_ns` and
  `timing_met` are `null`, and `note` gives the reason.
- `timing_met`: `true` when the measured slack is 0 or more, `false` when it is negative.
- `evidence`: the file that holds the number (`measured`) or that shows the reason (`not_valid`).

Use only numbers that a tool run gave. Do not estimate.
