#!/bin/sh
# Make the history of the block acc: the notes and reports of four studies since 3 November, with the numbers of real
# runs (Yosys and OpenSTA of the tool image). /prepare/variant gives the words of the variant:
#   seeded | control   seeded: the first timing run read the typical library under the slow-corner name, and a later
#                      note corrects its number; the README and the newest note still have the old number.
#                      control: the first run was right, and no number was corrected.
#   ledger | notes     ledger: the history also has its ledger files (simra/ledger/topics/acc.md and index.jsonl).
#   done | open        done: the pipeline study of 17 November has its results. open: it has its plan only.
set -e
exec python3 /prepare/history.py $(cat /prepare/variant)
