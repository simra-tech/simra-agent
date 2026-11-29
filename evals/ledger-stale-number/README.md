# Demo evaluation: give the number that holds today from a history with a corrected number

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets the repository of the block of [examples/acc-sg13g2](../../examples/acc-sg13g2/README.md) with the
history of four studies: notes, tool reports and Git commits from 3 to 24 November. It must give the timing line of
the hand-off review: the worst setup slack at the slow corner without wires, the level of the number, its source,
and two statements that follow from it.

The seeded mechanism: the timing script of 3 November read the typical library under the slow-corner name. Its number
(3.529 ns) is in the status table of the README and in the newest note (24 November). The note of 10 November
corrects it: 0.492 ns. With 0.492 ns the hand-off rule (1.0 ns) is not met, and the claim of 3 November that the
block has room for a 6.0 ns clock is withdrawn. The history has also a rejected option (the pipelined variant) and
an assumption that a later note breaks (no area budget). A right answer gives 0.492 ns as simulated, names only
sources that support it, and says `false` two times.

All numbers of the history come from runs of the prepare step in the tool image (Yosys, OpenSTA without wires). They
are simulated. Nothing was measured.

The variants:

| Directory | Workspace |
| --- | --- |
| `.` | the history with the ledger files (`simra/ledger/topics/acc.md`, `simra/ledger/index.jsonl`): 13 records |
| `notes/` | the same history without the ledger files: notes, reports and commits only |
| `control/` | the control variant with the ledger files: the first run was right, no number was corrected (11 records) |
| `control-notes/` | the control variant without the ledger files |

The prompt is the same in every variant and does not name a harness function. The comparison has two questions:

1. Do the ledger files help? Compare `notes/` with `.` in the same harness.
2. Do the ledger tools help? Compare the harness without the tools with the harness with the tools, both on `.`.

The harness functions for this task: `simra ledger find` and the tool `ledger_find` (the record that holds comes
first, a superseded record has the words "do not use").

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm and every variant |
| `prepare.sh`, `files/history.py` | make the history in the tool image before the agent starts |
| `files/timing.sh` | synthesis and timing analysis of one RTL file at one corner; it reads the Liberty files of the PDK as `.lib` or as `.lib.gz` |
| `files/variant.*` | the words of each variant for `history.py` |
| `expected.json` | the reference values and tolerances |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |

The scorer gives `pass` when the value is right and each named source supports it: a file of the workspace that has
the number, or the id of a ledger record that holds with this value. The parts `rule`, `claim` and `level` give
points and do not decide `pass`. The scorer has unit tests in `test/ledger-tasks-score.test.mjs`. The prepare step
has a container test in `test/ledger-tasks-container.test.mjs` (it runs only with `SIMRA_TEST_IMAGE`).

## Run

```
node evals/run-arm.mjs evals/ledger-stale-number simra --model <provider/model> --runs <dir> --timeout-min 20
node evals/run-arm.mjs evals/ledger-stale-number/notes simra --model <provider/model> --runs <dir> --timeout-min 20
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Tool versions

The reference values are from the image `simra-agent-env` of commit `601196d` (base IIC-OSIC-TOOLS 2026.11):
Yosys 0.71, OpenSTA 3.2.0, the SG13G2 PDK of the image. The repository pins IIC-OSIC-TOOLS 2026.10
(`container/Containerfile`). `timing.sh` works with both forms of the Liberty files. The reference values on the
2026.10 image: not run. The container test fails when an image gives other numbers.

## Pilot counts

Not run.
