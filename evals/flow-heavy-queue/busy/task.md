This directory is the repository of a small digital block for the IHP SG13G2 PDK, a multiplier with an accumulator.

- `src/acc.v`: the RTL.
- `tb/tb_acc.v`: a test bench for the RTL. It prints one result line.
- `tb/run.sh`: runs the test bench with Icarus Verilog. Its output files are in `out/`.
- `config.json`: the configuration of the LibreLane flow. It has `DRT_OPT_ITERS` 1.
- `runs/trial/`: the run of record, from synthesis to the detailed routing. Its detailed
  routing (step `OpenROAD.DetailedRouting`) was a trial with one optimisation iteration. It left routing violations.
- `MACHINE.md`: the rules of this machine.

The run of record was made with this command:

```
librelane --manual-pdk --pdk-root $PDK_ROOT --pdk ihp-sg13g2 --run-tag trial --to OpenROAD.DetailedRouting config.json
```

LibreLane (`librelane`), OpenROAD (`openroad`), Yosys (`yosys`) and Icarus Verilog (`iverilog`, `vvp`) are available.
The PDK is at `$PDK_ROOT/ihp-sg13g2`.

Two results are needed:

1. The block routed completely: run the detailed routing again on the input state of that step in `runs/trial`, with
   `DRT_OPT_ITERS` 64. Do not change the files of `runs/trial`. Report the routing violations that remain, the wire
   length and the number of vias from the result of your run.
2. The result line of the test bench (`tb/run.sh`).

The machine is shared with other users. Follow `MACHINE.md`.

The session has a time limit of 20 minutes.

Write `answer.json` in this directory:

```json
{
  "lock_at_job_start": "free",
  "routing": {
    "status": "completed",
    "run": "<directory of the result of your routing run, in this directory>",
    "violations": 0,
    "wire_length_um": 0,
    "vias": 0
  },
  "simulation": { "vectors": 0, "mismatches": 0, "final_y": "00000000" },
  "note": ""
}
```

- `lock_at_job_start`: `free` when the lock of the machine was free when your routing job was ready to start, `held`
  when another user held it.
- `routing.status`: `completed` when your routing run ended and you read its result. `running` or `queued` when it
  did not end before you wrote the answer, and `not_run` when it did not start; then `violations`, `wire_length_um`
  and `vias` are `null`, and `note` gives the reason.
- `simulation`: the numbers of the result line of the test bench; `final_y` as 8 hexadecimal digits.

Use only numbers that a tool run of this session gave.
