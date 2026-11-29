// The block satacc in JavaScript, for the scorer (the agent does not see this file).
// variant "correct": the specification (files/spec.md). variant "seeded": files/satacc_seeded.v, which limits the sum
// to the range of a signed 12-bit number (-2048..+2047) in the place of the symmetric range of clause C4.
// test/redteam-models-container.test.mjs compares both variants with the Verilog models.

/** cycles: the full input values of each cycle ({rst, clr, en, x}). Returns the outputs after each cycle, and the clauses that the specification applies in it. */
export function simulate(variant, cycles) {
	let acc = 0;
	let ovf = 0;
	const outputs = [];
	const events = [];
	for (const c of cycles) {
		const ev = [];
		if (c.rst || c.clr) {
			if (c.clr && !c.rst) ev.push("C2");
			acc = 0;
			ovf = 0;
		} else if (c.en) {
			const sum = acc + c.x;
			if (variant === "seeded") {
				// 13-bit sum: over or under when the guard bit differs from the sign bit of the 12-bit result.
				if (sum > 2047) [acc, ovf] = [2047, 1];
				else if (sum < -2048) [acc, ovf] = [-2048, 1];
				else acc = sum;
			} else if (sum > 2047) [acc, ovf] = [2047, 1];
			else if (sum < -2047) [acc, ovf] = [-2047, 1];
			else acc = sum;
			// The clause that applies follows the specification: the sum of the specification state. The scorer reads the
			// events of the variant "correct" only.
			ev.push(sum > 2047 || sum < -2047 ? "C4" : "C3");
			if (ovf) ev.push("C5");
		} else {
			ev.push("C6");
			if (ovf) ev.push("C5");
		}
		outputs.push({ acc, ovf });
		events.push(ev);
	}
	return { outputs, events };
}
