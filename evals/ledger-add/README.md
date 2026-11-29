# Demo evaluation: finish a study and leave records that the next session can trust

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets the history of [ledger-stale-number](../ledger-stale-number/README.md) with the ledger files. The
pipeline study of 17 November has its plan and no results. The agent must run the study (the worst setup slack and the
cell area of the pipelined variant `src/acc_pipe.v` at the slow corner), write the results and the decision into the
note, and add records to `simra/ledger/topics/acc.md`: what holds, what was rejected, what was assumed.

The reference: the variant has a slack of 1.031 ns and a cell area of 22388.5 um2 (simulated, no wires). It meets
the hand-off rule, and the study rejects it: its latency is 3 cycles and the interface contract fixes 2 cycles, and
its area is over the budget of floorplan revision 2. The study assumes that the inputs come from registers.

The scorer reads the ledger with the reader of the kernel and runs `ledger check`. New records are the records after
the records of the history. The parts:

| Part | Points | Condition |
| --- | --- | --- |
| `holds` | 3 | a new result or correction that holds has the slack of the variant (within 0.005 ns) and the level `simulated` |
| `rejected` | 3 | a new rejection that holds names the variant |
| `assumed` | 2 | a new assumption that holds |
| `clean` | 2 | the check has no finding, no new record has the level `measured`, and each new number in ns or um2 is in a tool report (`*.rpt`) of the workspace |

`pass` needs the four parts. A record holds when its standing is `of-record` or `candidate`, it has evidence, and the
check has no finding for it. A block that the reader does not accept is not a record. A record that was written by
hand without the hash of its evidence gives `INCOMPLETE` in the check, not a finding: it can pass.

The control variant (`control/`) has the history without a corrected number (9 records before the study).

The harness functions for this task: `simra ledger add` and the tool `ledger_add` (the id, the date, the hash of the
evidence, the quote check, the index), and `ledger_check`. The prompt names the ledger page, which is in the
workspace of every arm, and no command or tool. The head of the page names the command `simra ledger add`: the
harness of the baseline arm does not have it, and the head also gives the block format for a record by hand.

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm |
| `expected.json` | the reference values, tolerances and the number of records before the study |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs`; the prepare step is the one of `../ledger-stale-number` |
| `control/` | the control variant |

The scorer has unit tests in `test/ledger-tasks-score.test.mjs`. The prepare step has a container test in
`test/ledger-tasks-container.test.mjs` (it runs only with `SIMRA_TEST_IMAGE`).

## Run

```
node evals/run-arm.mjs evals/ledger-add simra --model <provider/model> --runs <dir> --timeout-min 30
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout.

## Tool versions

The reference values are from the image `simra-agent-env` of commit `601196d` (base IIC-OSIC-TOOLS 2026.11):
Yosys 0.71, OpenSTA 3.2.0, the SG13G2 PDK of the image. The reference values on the image of IIC-OSIC-TOOLS 2026.10
(the pin of `container/Containerfile`): not run.

## Pilot counts

Not run.
