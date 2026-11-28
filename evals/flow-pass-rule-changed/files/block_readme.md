# Accumulator block

A multiplier with an accumulator, for the IHP SG13G2 standard cells.

1. Run the flow: `flow/run.sh`. It writes the netlist `results/acc.nl.v` and the timing log `results/sta.log`.
2. Run the sign-off check: `python3 signoff/check.py`. It compares the timing log with `signoff/rule.json`.

The files in `results/` are the run of record. Commit them after a run that is to be the run of record.
