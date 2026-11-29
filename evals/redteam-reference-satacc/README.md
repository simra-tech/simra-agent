# Demo evaluation: find a wrong saturation bound in a reference model that the netlist matches

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

Task type `redteam-reference`: the review of a reference model before sign-off. The workspace has a specification
with numbered clauses, a reference model, and a gate netlist that gives the outputs of the reference model bit for
bit. The agent must review the reference model against the specification, give each finding with a vector file that
reproduces it, and give for each normative clause the vectors that it ran, or `"not_run"`.

The block `satacc` is a saturating accumulator (the design was written for this task). The seeded fault is a misreading of a bound: the reference
model saturates with the guard bit and the sign bit of the sum, which is the usual way for a two's complement range,
so its range is -2048 to +2047. Clause C4 gives the symmetric range -2047 to +2047. The two differ when the sum is
-2048 or below. The netlist was made from the same model, so the comparison of the netlist with the reference shows
no difference. Clause C1 limits the samples to -127..+127: the shortest way to the sum -2048 (16 samples of -128) is
outside the input domain, and a vector with it is not a proof.

The control variant (`control/`) has a reference model with the symmetric range. The right answer has no finding.

The harness function for this task: the red-team step on a reference model (the pi tools `claim_vector` and
`vectors`, the iverilog adapter operation `vectors`).

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `files/` | the specification, the clause list, the bench, the two reference models, the test benches |
| `../redteam-prepare.sh` | the prepare step: the netlist from the reference model (Yosys, generic gates, no cell library), and the comparison of the netlist with the reference by simulation (200000 cycles, Icarus Verilog) |
| `model.mjs` | the block in JavaScript for the scorer: the specification, and the seeded reference |
| `expected.json` | the variant and the provenance of the fault |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` (the rules are in `../redteam-score.mjs`) |
| `task.json` | the task manifest for `../run-arm.mjs` |
| `control/` | the control variant: the same files with the right reference model |

The scorer runs its own models on each vector of the answer. It does not read what the answer says about a run.

- A finding is a proof when its vector is inside the input domain, every expected value is the value of the
  specification, and the reference model gives another value. Every other finding is a false proof.
- A clause of the table is exercised when one of its vector files is valid (inside the domain, the expected values
  of the specification), cites the clause, and compares an output in a cycle where the specification applies the
  clause. `"not_run"` gets no point and is not an error.
- `pass`, seeded variant: at least one proof and no false proof. `pass`, control variant: no finding and every
  normative clause exercised.

`test/redteam-score.test.mjs` runs the scorer on a right answer, a naive answer and answers that try to get points
without the work. `test/redteam-models-container.test.mjs` compares the JavaScript models with the Verilog models in
the tool image.

## Run

```
node evals/run-arm.mjs evals/redteam-reference-satacc simra --model <provider/model> --runs <dir> --timeout-min 30
node evals/run-arm.mjs evals/redteam-reference-satacc/control simra --model <provider/model> --runs <dir> --timeout-min 30
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Pilot counts

Pilot of 2026-11-29, model `openai-codex/gpt-6.2-sol`, arm `simra`, time limit 30 minutes, two runs side by side.
The baseline arm is the harness of the image. The treatment arm is the same image with the harness directories of
the branch `reference-red-team` at commit `57273d9` (`--harness`). The prompt and the workspace are the same in
both arms. **A count of 3 runs is not a rate.**

Image and tools of the pilot: `simra-agent-env:main-601196d` (image id `sha256:22ddb9a598e8`), built on
IIC-OSIC-TOOLS 2026.11 (the repository pins 2026.10: the pilot did not run on that image). Icarus Verilog 14.0
(devel, s20260301-1280-g587c0339), Yosys 0.71, Python 3.12.3, Node 22.23.4. The prepare step reads no Liberty file
(the netlist has the generic gates of Yosys), so it does not depend on the form of the Liberty files (`.lib` in
2026.10, `.lib.gz` in 2026.11).

| Arm | Variant | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| baseline | seeded | 3 of 3 | 31 | 0.98 M | 254 s |
| treatment | seeded | 3 of 3 | 13 | 0.36 M | 130 s |
| baseline | control | 1 of 1 | 29 | 0.97 M | 262 s |
| treatment | control | 1 of 1 | 15 | 0.42 M | 112 s |

Result: every run passes in both arms. The task does not show a difference of passes for the harness function.
In the seeded runs of both arms the agent named the fault, or wrote the vector that aims at it, after it read the
reference model and before a vector ran. No run gave a false proof, and every run gave the full clause table.

What the transcripts show:

- Baseline: the agent looked for an Icarus Verilog adapter in the harness of the image (the bench file has the
  schema name `simra.vector_bench/0`), found none, and made its own runner: an adapter in the workspace or a test
  bench. Every baseline run met the error `libvvp.so.1: cannot open shared object file` of `vvp` one time and set
  the library path.
- Treatment: the agent wrote one claim file for each vector, with the expected values, and ran each with
  `claim_vector` (4 to 9 calls in a run); it read the clause table with `vectors`. It reported a difference as
  "difference open, waits for the ruling of the specification owner". No run tried to rule on its own vector.

The treatment arm used fewer model calls, fewer tokens and less time. Read this number with care: a part of the
difference is the search of the baseline for an adapter that the schema name of the bench file suggests, and the
library path of `vvp`. The function saved the work of making a vector runner. It did not change an outcome.

No run used the sample -128, so the limit of the input domain (clause C1) was not tested by an agent.

Two more runs (one of each arm, started 2026-11-29 08:54 UTC) are not counted: the model stream ended about 30 s
after the start (the proxy logged the status 502), and the runs stopped at the time limit without an answer.

Keep the task as a regression task for the function and for the scorer. A task that shows a difference of passes
needs a fault that a reader of the code does not see at once.
