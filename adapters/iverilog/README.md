# Icarus Verilog adapter

The adapter has one operation, `vectors`. It runs a Verilog model of a block on vectors and gives one row for each
vector. It is the run step of the [red-team step on a reference model](../../README.md#red-team-a-reference-model)
and of the vector regression.

## Bench

The bench says how a model of the block is driven. It is a JSON file next to the reference model
(`<block>/reference/bench.json`):

```json
{
  "schema": "simra.vector_bench/0",
  "top": "sat_add",
  "clock": "clk",
  "reset": { "name": "rst_n", "active": 0, "cycles": 2 },
  "inputs": [
    { "name": "a", "width": 8, "signed": true },
    { "name": "b", "width": 8, "signed": true, "domain": [-100, 100] }
  ],
  "outputs": [{ "name": "y", "width": 8, "signed": true }, { "name": "ovf", "width": 1 }],
  "sources": ["sat/reference/sat_add.v"]
}
```

- `clock`: the clock input, or `null` for a block without a clock.
- `reset`: optional. The bench holds the reset active for `cycles` clock edges before each vector.
- `inputs`: `domain` is the input domain of the specification, when it is smaller than the range of the port.
- `sources`: the files of the reference model, relative to the design root.
- `max_cycles`: optional, default 4096.

## Vector file

```json
{
  "id": "lower",
  "clause": "C2",
  "stimulus": { "cycles": [{ "a": -100, "b": -100 }, { "a": 0, "b": 0 }] },
  "expected": { "cycles": [{ "y": -128, "ovf": 1 }, { "y": 0, "ovf": 0 }] }
}
```

- One entry of `stimulus.cycles` for each clock cycle. An input that an entry does not name keeps its value. Each
  input is 0 before the first entry. The reset can be named as an input.
- Entry k of `expected.cycles` holds the outputs of cycle k. An output that an entry does not name is not compared.
  An entry can be `null`.
- A value is an integer, or a text `0x...` or `0b...`.
- `stimulus` can be `{"file": "<path>", "sha256": "<hash>"}` for a JSON file with `cycles`.

Timing of a cycle: the inputs of cycle k change at a falling clock edge. The model takes them at the next rising edge.
The outputs of cycle k are read at the falling edge after it. For a block without a clock, the outputs are read 5 time
units after the inputs change.

## Run

```json
{
  "adapter": "iverilog",
  "operation": "vectors",
  "inputs": { "bench": "sat/reference/bench.json", "vectors": "sat/vectors" }
}
```

For another model of the block, give its files: `"sources": ["sat/netlist/sat_add.nl.v"], "model": "netlist"`, and the
cell models that it needs in `libs` (`$PDK_ROOT` is expanded). The files of `sources` have the role of `model` in the
record, so the [design record](../../README.md#files-of-record) shows the runs on the current reference.

## Rows

| Status | Meaning |
| --- | --- |
| `pass` | each compared output has the expected value |
| `fail` | a difference; the row has the first one (cycle, output, expected, got) and the count |
| `not_run` | the vector has no result; the row has the reason |

A vector is `not_run` when its file cannot be read, when it has no expected output, when an expected value is outside
the range of the output, when a stimulus value is outside the input domain, when the model does not compile, or when
the simulation does not end. A value outside the domain is never cut to the width of the port. An output with
unknown bits has the value `x`, which is a difference.

Measurements: `vectors`, `vectors_run`, `vectors_passed`, `vectors_not_run`, `vectors_failed`. `vectors_failed` has
no value when no vector was given, or when a vector did not run. A requirement `vectors_failed <= 0` cannot pass then.

Output: `work/vectors.json` (role `vectors`, schema `simra.vector_rows/0`) with the rows. Each row that ran has the
observed outputs of every cycle in `got`.

## Tests

- `python3 -m unittest discover -s adapters/iverilog -p "test_*.py"`: the adapter on saved output words of vvp
  (`fixtures/saved`), without Icarus Verilog.
- `test/iverilog-container.test.mjs`: the adapter with Icarus Verilog in the tool image (`SIMRA_TEST_IMAGE`).

Limits: one clock; the outputs are read one time in a cycle; no Python reference model (not built).
