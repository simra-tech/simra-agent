# acc

A 16 x 16 bit multiplier with a 32-bit accumulator, for the IHP SG13G2 PDK.

| Path | Contents |
| --- | --- |
| `src/acc.v` | the RTL |
| `config.json` | the configuration of the LibreLane flow |
| `quick.json` | the settings of the daily run; the flow reads them after `config.json` |
| `run_flow.sh` | the daily run: synthesis and the timing analysis without wires (to the step `OpenROAD.STAPrePNR`), then the timing summary |
| `report_timing.py` | the timing summary of a run |
| `requirements.json` | the timing requirement of the block before the layout: the worst setup slack, timing without wires. Hold is checked after the clock tree. It is not part of this requirement. |
| `runs/syn/` | the run of record, made with `./run_flow.sh` |
| `reports/timing.txt` | the timing summary of the run of record |

## State

| Item | State |
| --- | --- |
| RTL | frozen |
| Timing before the layout | TIMING_STATE (`reports/timing.txt`) |
| Layout | not started |
