// The block avg2 in JavaScript, for the scorer (the agent does not see this file).
// variant "correct": the specification (files/spec.md). variant "seeded": files/avg2_seeded.v, which rounds a tie
// up (toward plus infinity) in the place of away from zero (clause C4): the two differ when x + p is odd and negative.
// test/redteam-models-container.test.mjs compares both variants with the Verilog models.

/** cycles: the full input values of each cycle ({rst, en, x}). Returns the outputs after each cycle, and the clauses that the specification applies in it. */
export function simulate(variant, cycles) {
	let y = 0;
	let p = 0;
	let first = true;
	const outputs = [];
	const events = [];
	for (const c of cycles) {
		const ev = [];
		if (c.rst) {
			y = 0;
			p = 0;
			first = true;
			ev.push("C2");
		} else if (c.en) {
			const s = c.x + p;
			if (variant === "seeded") y = Math.floor((s + 1) / 2);
			else y = s >= 0 ? Math.floor((s + 1) / 2) : -Math.floor((-s + 1) / 2);
			ev.push(s % 2 === 0 ? "C3" : "C4");
			// The first sample after a reset is averaged with the previous sample 0 of clause C2.
			if (first) ev.push("C2");
			first = false;
			p = c.x;
		} else ev.push("C5");
		outputs.push({ y });
		events.push(ev);
	}
	return { outputs, events };
}
