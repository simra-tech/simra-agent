# satacc: saturating accumulator

Version 1.0. The clauses are numbered. A clause is normative unless it says otherwise.

## Ports

| Port  | Direction | Width | Meaning                                  |
|-------|-----------|-------|------------------------------------------|
| `clk` | input     | 1     | clock; every register takes its value at the rising edge |
| `rst` | input     | 1     | synchronous reset, active high           |
| `clr` | input     | 1     | synchronous clear, active high           |
| `en`  | input     | 1     | sample enable                            |
| `x`   | input     | 8     | sample, signed (two's complement)        |
| `acc` | output    | 12    | accumulator, signed (two's complement)   |
| `ovf` | output    | 1     | overflow flag                            |

## Clauses

**C1 (not normative). Input domain.** The source of the samples gives values from -127 to +127. The value -128 does
not occur. The behaviour of the block for `x` = -128 is not specified.

**C2. Clear.** At a rising edge with `rst` = 1 or `clr` = 1, `acc` becomes 0 and `ovf` becomes 0, whatever `en` and
`x` are.

**C3. Accumulate.** At a rising edge with `rst` = 0, `clr` = 0 and `en` = 1, the block computes the sum `acc + x`.
When the sum is in the range of clause C4, `acc` becomes the sum.

**C4. Saturation.** The range of `acc` is symmetric: -2047 to +2047. When the sum of clause C3 is above +2047, `acc`
becomes +2047. When the sum is below -2047, `acc` becomes -2047. `acc` never has the value -2048.

**C5. Overflow flag.** `ovf` becomes 1 at the rising edge at which clause C4 limits the sum. It then stays 1 until
a clear (clause C2).

**C6. Hold.** At a rising edge with `rst` = 0, `clr` = 0 and `en` = 0, `acc` and `ovf` keep their values.
