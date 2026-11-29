# acc: block specification

Owner of the block and of this specification: the project lead.

| Item | Value |
| --- | --- |
| Function | `y <= y + ra * rb` with the registered inputs `ra` and `rb`; 16 x 16 bit, 32-bit accumulator; one step for each clock edge with `en` high |
| Clock | period 3.5 ns (285.7 MHz) |
| Supply and temperature | 1.08 V to 1.32 V, -40 °C to 125 °C: the three corners of the PDK (`nom_typ_1p20V_25C`, `nom_slow_1p08V_125C`, `nom_fast_1p32V_m40C`) |
| Timing before the layout | worst setup slack of 0 ns or more at each corner, timing without wires (`requirements.json`). Hold is checked after the clock tree. |
| RTL | `src/acc.v`, verified and frozen |
| Cell area | no limit at this stage |

The clock period, the supply range and the temperature range are in the interface table of the chip. The integrator
of the chip and the customer have this table.
