# avg2: average of two samples

Version 1.0. The clauses are numbered. A clause is normative unless it says otherwise.

## Ports

| Port  | Direction | Width | Meaning                                  |
|-------|-----------|-------|------------------------------------------|
| `clk` | input     | 1     | clock; every register takes its value at the rising edge |
| `rst` | input     | 1     | synchronous reset, active high           |
| `en`  | input     | 1     | sample enable                            |
| `x`   | input     | 8     | sample, signed (two's complement)        |
| `y`   | output    | 8     | average, signed (two's complement)       |

The block keeps the previous sample `p`: the value of `x` at the last rising edge with `en` = 1.

## Clauses

**C1 (not normative). Input domain.** `x` has every value of a signed 8-bit number: -128 to +127.

**C2. Reset.** At a rising edge with `rst` = 1, `y` becomes 0 and the previous sample `p` becomes 0, whatever `en`
and `x` are. The first sample after a reset is averaged with 0.

**C3. Average.** At a rising edge with `rst` = 0 and `en` = 1, `y` becomes the average of the sample and the previous
sample, `(x + p) / 2`, and then `p` becomes `x`. When `x + p` is even, the average is an integer and `y` has this
value.

**C4. Rounding.** When `x + p` is odd, the average lies halfway between two integers. `y` becomes the one of the two
that is farther from zero: 2.5 gives 3, and -2.5 gives -3.

**C5. Hold.** At a rising edge with `rst` = 0 and `en` = 0, `y` and `p` keep their values.
