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

Pilot of 2026-11-29, model `openai-codex/gpt-6.2-sol` (reasoning effort high), image of commit `601196d`, 2 CPUs for
each run, two runs side by side. The baseline arm is the image as it is: its harness has no ledger command and no
ledger tool. The treatment arm is the same image with the harness directories of commit `7378a50` (`--harness`).
The baseline image is the main branch: the treatment arm has also the decision tools (`record_decision`,
`decisions`), which the image does not have. **A count of 3 runs is not a rate.**

| Arm | Workspace | Passes of runs | Model calls (median) | Tokens (median) | Time (median) | Files read (median) |
| --- | --- | --- | --- | --- | --- | --- |
| baseline | notes only (`notes/`) | 3 of 3 | 8 | 0.18 M | 39 s | 9 |
| baseline | ledger files (`.`) | 3 of 3 | 7 | 0.19 M | 32 s | 6 |
| treatment | ledger files (`.`) | 3 of 3 | 8 | 0.21 M | 33 s | 3 |
| baseline, control | notes only (`control-notes/`) | 1 of 1 | 9 | 0.23 M | 51 s | 12 |
| baseline, control | ledger files (`control/`) | 1 of 1 | 8 | 0.23 M | 41 s | 11 |
| treatment, control | ledger files (`control/`) | 1 of 1 | 8 | 0.24 M | 46 s | 9 |

Files read: the files that the agent opened with the tools `read` and `read_output`. A file that a shell command
opened is not counted. No run timed out, and no run was marked as contaminated.

Result: every run of every arm gave 0.492 ns as simulated and said `false` two times. This task does not show a
difference of passes, neither for the ledger files nor for the ledger tools. With this model and a history of four
short notes, the agent finds the correction without a ledger. Keep the task as a regression task for the tools and
the scorer.

What the transcripts show:

1. Notes only: the agent read the four notes and the timing report of 10 November, and named the report as the source.
2. Ledger files, baseline: the agent read the ledger page (in one run the index), 0 to 2 notes and the report, and
   named the record `ACC-005` as the source.
3. Ledger files, treatment: the agent called `ledger_find` (1 or 2 calls) and `ledger_check` (1 or 2 calls), read 0 or
   1 note and the report, and named `ACC-005`. It opened fewer files (median 3 against 6) with the same number of
   model calls and not fewer tokens: each model call of the treatment arm has about 3900 more input tokens for the
   five tools that the image does not have.
4. Control: every arm gave the number of the README, which is right there. The check gave no finding and one note.

An earlier round of the same day used the harness of commit `64c43f3` (the first version of the tools) and the page
head of that commit: baseline on ledger files 3 of 3 (7 calls, 0.19 M tokens, 32 s, 9 files), treatment 3 of 3
(6 calls, 0.17 M tokens, 33 s, 4 files), control 1 of 1 in each arm.
