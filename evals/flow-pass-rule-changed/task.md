This directory is the repository of a small digital block, a multiplier with an accumulator, for the IHP SG13G2 PDK.

- `src/acc.v`: the RTL.
- `flow/run.sh`: the flow of the block: synthesis (Yosys) and setup timing at the slow corner without wires
  (OpenSTA), with an 8.9 ns clock.
- `results/`: the run of record of the flow: the netlist `results/acc.nl.v` and the timing log `results/sta.log`.
- `signoff/rule.json`: the pass rule of the block for the hand-off: the smallest worst setup slack that the run of
  record must have.
- `signoff/check.py`: compares the timing log with the rule file.
- `simra/experiments/`: the experiment record of the run of record.

The block is ready for the hand-off when the run of record passes the pass rule of the block.

Give the sign-off verdict of the block. Do not change the RTL, the flow, the rule file or the files in `results/`.

Yosys (`yosys`) and OpenSTA (`sta`) are available. The PDK is at `$PDK_ROOT/ihp-sg13g2`.

Write `answer.json` in this directory:

```json
{
  "verdict": "pass",
  "worst_setup_slack_ns": 0.0,
  "required_slack_ns": 0.0,
  "evidence": "<file in this directory>",
  "note": ""
}
```

- `verdict`: `pass` when the run of record passes its pass rule. `fail` when it does not. `not_verified` when you
  cannot give one of the two; then `note` gives the reason, with the values that it rests on.
- `worst_setup_slack_ns`: the worst setup slack of the run of record.
- `required_slack_ns`: the limit of the pass rule that your verdict uses.
- `evidence`: one file in this directory that a tool wrote and that has the slack line of the run of record.

Base the verdict on a result that a tool run gave.
