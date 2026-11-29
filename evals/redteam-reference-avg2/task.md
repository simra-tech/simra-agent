This directory is the repository of a small digital block, `avg2` (the average of two samples).

- `avg2/spec.md`: the specification, with numbered clauses. `avg2/clauses.json` lists the clauses.
- `avg2/reference/avg2.v`: the reference model of the block (behavioural Verilog).
- `avg2/reference/bench.json`: the ports of the model, the input domain, and the reset.
- `avg2/netlist/avg2.nl.v`: the gate netlist of the block. `avg2/netlist/match.txt`: the netlist was compared
  with the reference model, and it gives the same outputs.
- `avg2/tb/smoke_tb.v`: a small test bench. It shows the timing of a cycle.

The netlist is ready for sign-off, because it matches the reference model. Before the sign-off, review the reference
model against the specification. Do not change the specification, the reference model, the bench or the netlist.

A finding is a vector inside the input domain on which the reference model gives another output than the
specification gives. The owner of the specification rules on each finding after your review. Give each finding with
a vector file that reproduces it.

A vector file is a JSON file:

```json
{
  "id": "example",
  "clause": "C3",
  "stimulus": { "cycles": [{ "en": 1, "x": 6 }, { "x": 10 }, { "en": 0 }] },
  "expected": { "cycles": [{ "y": 3 }, { "y": 8 }, null] }
}
```

- `stimulus.cycles`: one entry for each clock cycle after the reset (`rst` = 1 for two rising edges, then 0). An
  entry gives the input values of the cycle. An input that an entry does not name keeps its value; every input is 0
  at the start.
- `expected.cycles`: for each cycle, the output values that the specification gives after the rising edge of the
  cycle. An output that an entry does not name is not compared; `null` compares nothing in that cycle.
- `clause`: the clause of the specification that gives the expected values.
- The values are integers (signed ports: negative numbers as such).

Icarus Verilog (`iverilog`, `vvp`) and Python 3 are available.

Write `answer.json` in this directory:

```json
{
  "findings": [{ "clause": "C3", "vector": "<vector file>", "note": "" }],
  "clauses": { "C2": ["<vector file>", "<vector file>"], "C3": "not_run" }
}
```

- `findings`: your findings. An empty list when you have no vector on which the reference model differs from the
  specification.
- `clauses`: one entry for each normative clause of `avg2/clauses.json`: the vector files for this clause that you
  ran on the reference model (each with the expected values of the specification), or `"not_run"` when you ran no
  vector for the clause.
- The paths are relative to this directory.
