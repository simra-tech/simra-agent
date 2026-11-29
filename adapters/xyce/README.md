# xyce adapter

The xyce adapter runs Xyce and gives typed results. The manifest lists these operations:

- `parse`: `Xyce -norun` on a deck and its model libraries. It reports the model gaps (devices that Xyce cannot
  simulate with the given model cards) and fidelity warnings, each with the file and line of the model card.
- `simulate`: one run of a deck (`.ac`, `.tran`, `.dc`, `.op`, `.lin`), with `.measure` results as measurements. A
  `.LIN` analysis writes a Touchstone file with the role `touchstone`.
- `hb`: harmonic balance, one Xyce process per sweep point. It gives the power per harmonic or mixing product,
  DC supply currents, and with a power sweep the gain and P1dB.
  A port with exactly 0 W has no value in dBm: the measurement is `missing` (value `null`) with the reason, never
  `-Infinity`. Every response and every JSON output file is strict JSON (no `NaN`, no `Infinity`).
- `hb_limits`: the hb run of an experiment with the terminal voltages and lead currents of each HBT, and the operating
  limits of the technology pack on the cycle means and on the peak voltages over one period (the gate `limits` of a
  check on an hb experiment). It reads the limits and the HBT cells from the pack section of the ngspice adapter
  (`ngspice.limits.<pdk>`) and needs the ngspice adapter directory next to this one. Instantaneous conduction
  currents are not checked (registry entry `xyce-sg13g2-hb-terminal-currents`).
  A measurement `limit.<id>.<mean|peak>` is the worst case over the devices only when every device of the class gave
  a value. Else it is `failed` with the value `null` and a reason that names the devices. Write `Nx` as a number: the
  adapter does not evaluate an expression such as `Nx={copies}`, so the current per emitter of that device is not known.

- `probe_devices`: run a deck for each device class in a technology pack.
- `device_crosscheck`: compare DC currents and y-parameters for a device in ngspice and Xyce.

The inputs, measurements and outputs are in [adapter.json](adapter.json). The adapter needs Python 3.6 or later
(standard library only) and Xyce 7.

The adapter has no PDK facts. The model libraries come from the caller (input `libs`). One exception:
`temperature_method: "dtemp_tf"` has the file name of the IHP SG13G2 HBT corner library, the parameter `vbic_tf` and
the temperature law of the HBT cards in the adapter. It checks the law in each card that it meets. These facts belong
in a technology pack; the packs have no section for them yet.

## A run that stops at its inputs

A request can fail before Xyce gives a value: the deck or a library is not there, the adapter refuses a deck line, or
Xyce does not start. The response is then failed, and the measurements that the request names are in it, each with the
value `null`, its unit, the status `failed` and the reason (`not run: deck not found: tb.cir`). None is left out. The
names are the map `measurements` of `simulate`, the powers, currents, gain and compression of the ports, products and
sweep of `hb` and `hb_limits`, and the counts of `parse`. A `simulate` request without the map names no measurement, so
none is given. When the deck or a library is not there, `input_files` has the named files that exist and
`complete: false`; the error diagnostic names the file that is not there.

An input of the wrong JSON type (for example a list where the adapter reads an object) is the caller's error. The
adapter checks the type of the inputs of `simulate`, `parse`, `hb` and `hb_limits` before it starts, writes a failed response that names the input
(`input 'measurements' must be an object, not a list`) and exits with 0. An exit code that is not 0, with a traceback and no
response, stays the sign of a fault of the adapter itself.

## Guards

Xyce accepts some inputs with only a warning, or with no message, and then gives a wrong result. The adapter
refuses or reports these cases:

| Xyce behaviour (7.10) | Guard |
| --- | --- |
| `.temp` is ignored; the run is at 27 C | refused; use `temp_c` |
| the first `.param` and the first temperature win; a later one is ignored | `params` and `temp_c` are written before the deck; runs use `-redefined_params usefirst` |
| a YLIN device is an open circuit outside HB, with no message | refused with `.ac`, `.tran`, `.lin`, `.dc` and `.op`; use the touchstone adapter |
| a model card with parameters for another simulator | `parse`: model gap (error) |
| a parameter of a model is dropped | `parse`: fidelity warning |
| an older model version is replaced | `parse`: fidelity warning |
| HB of a circuit without a drive converges to the DC state | warning: no port has signal (Xyce HB has no oscillator mode) |
| with `.options measure measfail=0` (or `default_val`) the measure file has a number for a failed measure, for example 0 s for a crossing that does not occur | `simulate`: the log is the reference. A measure that the log reports as `FAILED` is `failed` with the value `null` and a `reason`; a warning names it |
| with `.step`, one measure file per step (`.mt0` ... `.mt11`); in name order `.mt9` is the last | `simulate`: the files are read in step order. The measurement is the value of the last step, with `at` (the step parameters of the step table `.res`) and a warning that names the step |
| an HB point exits with 0 but without the output | point status `missing`, never a value |
| the HB output spectrum is two-sided | power from 2 &#124;X&#124;; tested against a closed form |
| an MPI start failure | retried two times |
| HB of an HBT circuit fails at a global −40 C or 125 C (DC point failed, or no HB Newton convergence) where 27 C converges | `temperature_method: "dtemp_tf"` (hb, hb_limits): a global 27 C, `vbic_tf` of the cornerHBT.lib section scaled by ((T + 273) / 300)^0.7, and `dtemp` = T − 27 on every instance, in the deck and its includes, of a cell whose card takes tf from `vbic_tf` (the adapter reads the cells from the section: npn13G2, npn13G2l, npn13G2v and their `_5t` forms). The run is refused when no instance gets the shift, or when a card uses `vbic_tf` with another temperature law. Other devices (MIM) stay at 27 C; the info diagnostic counts the shifted instances per cell and names the other library cells. A PA output stage: global fails at 4 of 4 cases, dtemp_tf converges at 4 of 4. An npn13G2l stage at 0 C, 60 C and 85 C: dtemp_tf and global agree to 1e-5 dB (simulated, Xyce 7.10) |

## Cross-simulator device check

Operation `device_crosscheck`: one device of a named model in ngspice and in Xyce at the same bias and frequencies.
It compares the DC port currents and the y-parameters (see the docstring of `device_crosscheck.py` for the inputs
and the method). A difference above the tolerance (default 2 %) is a finding. The operation does not say which
simulator is right.

Result on ihp-sg13g2, `npn13G2` Nx 4, V<sub>BE</sub> 0.88 V, V<sub>CE</sub> 1.2 V, 27 °C (simulated, ngspice 46 and
Xyce 7.10):

| ngspice setting | DC difference | Largest y difference at 61 GHz and 122.5 GHz | Findings |
| --- | --- | --- | --- |
| default (`sw_nqs=0`) | 0.02 % | 13.7 % (y21 at 122.5 GHz: 60.9 mS at −37.3° against 62.97 mS at −45.1°) | y21 at both frequencies, y11 and y22 at 122.5 GHz |
| `sw_nqs=1` | 0.02 % | 1.2 % (y21 at 122.5 GHz) | none |

With `sw_nqs=1` and a frequency list that includes 1 GHz, one finding stays: y22 at 1 GHz is 0.114 mS in ngspice
and 0.068 mS in Xyce (3.5 % of the largest y). Its cause is not known; both cards have self-heating on.

With `reference_temp_c` (27) and another `temp_c`, the operation runs both temperatures. A difference at `temp_c`
while the 27 °C values agree is a temperature finding (reported, not counted in `findings`). Result for the same
device with `sw_nqs=1` at 125 °C (simulated, equal base voltage): 0 findings at 27 °C; 7 temperature findings at
125 °C: DC current 1.9 %, y21 5.2 % at 61 GHz and 8.9 % at 122.5 GHz (Xyce lower), y11 7.5 % at 122.5 GHz
(registry entry `xyce-sg13g2-hbt-temperature`). −40 °C: not run for this device (the PA task runs Nx 8 at its
corners).

## Evaluation on two technologies

The tests in `test/xyce-pdk-container.test.mjs` run in an image with both PDKs (`SIMRA_TEST_IMAGE`).

| Technology | Model library | Result |
| --- | --- | --- |
| ihp-sg13g2 | the Xyce libraries of the kit | `parse`: 1 gap, the PSP 103 MOS card (Xyce rejects its parameters). The HBT card parses; Xyce ignores its safe-operating parameters (fidelity warnings). `hb` of a common-emitter npn13G2 stage at 61 GHz converges. |
| sky130A | the ngspice library (the kit has no Xyce library) | `parse`: no gap; Xyce replaces BSIM4 version 4.5 by 4.6.1 (fidelity warning). |

The operation `probe_devices` runs one deck per device class of the technology pack (see "Device-class probe" in the
main README). On IHP SG13G2 it adds two gaps to the table above: the r3_cmc resistor cards (rsil, rppd, rhigh) and
the HV varactor (no subcircuit in the Xyce library). A subcircuit that the library does not define is the finding
class `subcircuit missing` (a gap).

The known-answer tests (`test/xyce.test.mjs`) use decks with ideal devices: an RC low-pass with `params` and
`temp_c`, the refusals, a `.LIN` Touchstone output, model gaps, the harmonics of a cubic, and P1dB from a power sweep
against the closed form. `test_xyce_adapter.py` (12 tests) needs no Xyce: it uses excerpts of Xyce 7.10 logs in
`fixtures/`.
