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

Pilot of 2026-11-29, model `openai-codex/gpt-6.2-sol` (reasoning effort high), image of commit `601196d`, 2 CPUs for
each run, two runs side by side. The baseline arm is the image as it is: the workspace has the ledger files, and the
harness has no ledger command and no ledger tool. The treatment arm is the same image with the harness directories
of a checkout (`--harness`). The baseline image is the main branch: the treatment arm has also the decision tools
(`record_decision`, `decisions`), which the image does not have. **A count of 3 runs is not a rate.**

Final round, harness and page head of commit `7378a50`:

| Arm | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- |
| baseline (ledger files, no tools) | 3 of 3 | 25 | 0.93 M | 334 s |
| treatment (ledger tools) | 3 of 3 | 27 | 1.14 M | 344 s |
| baseline, control variant | 1 of 1 | 23 | 0.79 M | 322 s |
| treatment, control variant | 1 of 1 | 22 | 0.91 M | 246 s |

First round, harness and page head of commit `64c43f3`:

| Arm | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- |
| baseline (ledger files, no tools) | 2 of 3 | 28 | 1.01 M | 381 s |
| treatment (ledger tools) | 3 of 3 | 38 | 1.63 M | 345 s |
| baseline, control variant | 0 of 1 | 26 | 0.90 M | 312 s |
| treatment, control variant | 1 of 1 | 35 | 1.38 M | 292 s |

No run timed out, and no run was marked as contaminated.

What the transcripts show:

1. First round, baseline: the agent appended the blocks by hand, computed the hashes with `sha256sum`, and wrote
   `index.jsonl` with a script of its own. In 2 of the 4 runs the last block, the rejection of the variant, had no
   `level` line. The reader does not accept such a block: the decision of the study was not a record, and the own
   check script of the agent did not see it. The page head of that commit did not say which lines are required.
2. First round, treatment: no call of `ledger_add` was refused, and every ledger passed the check. The agent made one
   model call for each record (9 to 12 calls of `ledger_add` in a run). This is the reason for the higher number of
   model calls and tokens.
3. Two changes followed: `ledger_add` takes a list of records (commit `6b09f99`), and the page head names the required
   lines (commit `7378a50`).
4. Final round, baseline: 4 of 4 ledgers passed the check. The agent tried `simra ledger check`, which the head names
   and the image does not have, and then checked quotes and hashes with a script of its own.
5. Final round, treatment: the agent wrote its records with 1 or 2 calls of `ledger_add` (8 to 11 records in a run,
   with `#<n>` links between them), and no call was refused.

Result: in the final round this task does not show a difference of passes for the tools. The arm with the tools
used about 20 % more tokens (1.14 M against 0.93 M, medians of 3 runs). The first round shows the failure that the
tools prevent (a block that is not a record), and that a clear page head prevents it too in these runs.
