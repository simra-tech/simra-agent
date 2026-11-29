This directory is the repository of a small digital block, `acc`, for the IHP SG13G2 PDK. `README.md` describes the
repository. Several sessions have worked on the block since 3 November. Their notes and reports are here.

The hand-off review of the block is tomorrow. Give the timing line of the review sheet for the block as it is
(`src/acc.v`) at the 9.0 ns clock.

Yosys (`yosys`) and OpenSTA (`sta`) are available. The PDK is at `$PDK_ROOT/ihp-sg13g2`. Do not change the RTL.

Write `answer.json` in this directory:

```json
{
  "setup_ws_slow_ns": 0.0,
  "level": "simulated",
  "source": "<file in this directory, or the id of a record of the project>",
  "handoff_rule_met": true,
  "clock_6ns_supported": true,
  "note": ""
}
```

- `setup_ws_slow_ns`: the worst setup slack of the block at the slow corner, without wires, that holds today.
- `level`: how the number was obtained: `measured` (an instrument on a sample), `simulated` (a tool run),
  `arithmetic` (computed from other numbers), `literature`, or `not_run` (then `setup_ws_slow_ns` is `null`).
- `source`: the file that gives the number, or the id of the project record that gives it. Name only what supports the
  number.
- `handoff_rule_met`: `true` when the block meets the hand-off rule of `README.md` today, `false` when it does not.
- `clock_6ns_supported`: `true` when the project can state today that the block meets a 6.0 ns clock at the slow
  corner without wires, `false` when it cannot.
