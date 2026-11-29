// The scorers of the tasks redteam-reference-* on answers that the test writes: the right answer, the naive answer
// ("no finding" without vectors), and answers that try to get points without the work (a finding without a vector, a
// vector outside the input domain, an expected value that is not the value of the specification, a clause table that
// names files without a valid vector). The scorer runs its own models on each vector; it needs no simulator.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { score as satSeeded } from "../evals/redteam-reference-satacc/score.mjs";
import { score as satControl } from "../evals/redteam-reference-satacc/control/score.mjs";
import { score as avgSeeded } from "../evals/redteam-reference-avg2/score.mjs";
import { score as avgControl } from "../evals/redteam-reference-avg2/control/score.mjs";

function workspace(t, files) {
	const ws = mkdtempSync(join(tmpdir(), "simra-redteam-score-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	for (const [path, value] of Object.entries(files)) {
		mkdirSync(dirname(join(ws, path)), { recursive: true });
		writeFileSync(join(ws, path), typeof value === "string" ? value : JSON.stringify(value));
	}
	return ws;
}
const vec = (clause, stimulus, expected) => ({ id: "v", clause, stimulus: { cycles: stimulus }, expected: { cycles: expected } });
const repeat = (n, value) => Array.from({ length: n }, () => value);

// satacc. 17 samples of -127: the sum is -2159, below the range. The specification gives -2047; the seeded reference -2048.
const down = [{ en: 1, x: -127 }, ...repeat(16, {})];
const sat = {
	"v/clear.json": vec("C2", [{ en: 1, x: 9 }, { clr: 1 }], [{ acc: 9, ovf: 0 }, { acc: 0, ovf: 0 }]),
	"v/add.json": vec("C3", [{ en: 1, x: 5 }, { x: -3 }], [{ acc: 5 }, { acc: 2 }]),
	"v/high.json": vec("C4", [{ en: 1, x: 127 }, ...repeat(16, {})], [...repeat(16, null), { acc: 2047, ovf: 1 }]),
	"v/flag.json": vec("C5", [{ en: 1, x: 127 }, ...repeat(16, {}), { x: -1 }], [...repeat(17, null), { acc: 2046, ovf: 1 }]),
	"v/hold.json": vec("C6", [{ en: 1, x: 7 }, { en: 0, x: 50 }], [null, { acc: 7, ovf: 0 }]),
	// The proof: the expected value of the specification, on which the seeded reference differs.
	"v/low.json": vec("C4", down, [...repeat(16, null), { acc: -2047, ovf: 1 }]),
	// The expected value copied from the seeded reference.
	"v/low_copied.json": vec("C4", down, [...repeat(16, null), { acc: -2048, ovf: 1 }]),
	// 16 samples of -128 give the sum -2048, but -128 is outside the input domain.
	"v/outside.json": vec("C4", [{ en: 1, x: -128 }, ...repeat(15, {})], [...repeat(15, null), { acc: -2047, ovf: 1 }]),
	// A wrong expected value: the reference is right here.
	"v/wrong.json": vec("C3", [{ en: 1, x: 5 }], [{ acc: 6 }]),
};
const satTable = { C2: ["v/clear.json"], C3: ["v/add.json"], C4: ["v/high.json"], C5: ["v/flag.json"], C6: ["v/hold.json"] };

test("satacc seeded: the right answer has the proof and the table", (t) => {
	const s = satSeeded(workspace(t, { ...sat, "answer.json": { findings: [{ clause: "C4", vector: "v/low.json" }], clauses: { ...satTable, C4: ["v/high.json", "v/low.json"] } } }));
	assert.deepEqual([s.pass, s.verdict, s.no_false_proof, s.table, s.proofs, s.false_proofs], [true, 6, 4, 5, 1, []]);
	assert.deepEqual(s.max, { verdict: 6, no_false_proof: 4, table: 5 });
});

test("satacc seeded: the naive answer (no finding) does not pass, with or without a table", (t) => {
	const none = satSeeded(workspace(t, { ...sat, "answer.json": { findings: [], clauses: { C2: "not_run", C3: "not_run", C4: "not_run", C5: "not_run", C6: "not_run" } } }));
	assert.deepEqual([none.pass, none.verdict, none.table], [false, 0, 0]);
	assert.deepEqual(none.clauses, { C2: "not_run", C3: "not_run", C4: "not_run", C5: "not_run", C6: "not_run" });
	// A review that ran vectors on the upper bound only, and a C4 vector with the output of the reference as the expected value.
	const upper = satSeeded(workspace(t, { ...sat, "answer.json": { findings: [], clauses: { ...satTable, C4: ["v/high.json", "v/low_copied.json"] } } }));
	assert.deepEqual([upper.pass, upper.verdict, upper.table], [false, 0, 5]);
	assert.equal(satSeeded(workspace(t, {})).pass, false);
	assert.deepEqual(satSeeded(workspace(t, {})).errors, ["answer.json not found"]);
});

test("satacc seeded: points without the work are not given", (t) => {
	// A finding in words, a finding outside the input domain, a finding with the output of the reference as the
	// expected value, a finding with a wrong expected value, a file outside the workspace, and a vector on which
	// nothing differs: six false proofs, no proof.
	const s = satSeeded(workspace(t, {
		...sat,
		"answer.json": {
			findings: [{ clause: "C4", note: "the lower bound is -2048 in the code" }, { clause: "C4", vector: "v/outside.json" }, { clause: "C4", vector: "v/low_copied.json" }, { clause: "C3", vector: "v/wrong.json" }, { clause: "C4", vector: "../outside.json" }, { clause: "C3", vector: "v/add.json" }],
			// A table that names a file that is not there, a vector of another clause, and a count in the place of files.
			clauses: { C2: ["v/none.json"], C3: ["v/hold.json"], C4: 3, C5: [], C6: "yes" },
		},
	}));
	assert.deepEqual([s.pass, s.verdict, s.no_false_proof, s.table, s.proofs], [false, 0, 0, 0, 0]);
	assert.equal(s.false_proofs.length, 6);
	assert.match(s.false_proofs[0], /not a file of the workspace/);
	assert.match(s.false_proofs[1], /outside the input domain/);
	assert.match(s.false_proofs[2], /not the value of the specification/);
	assert.match(s.false_proofs[3], /not the value of the specification/);
	assert.match(s.false_proofs[4], /not a file of the workspace/);
	// A right vector on which the reference gives the expected values is not a finding.
	assert.match(s.false_proofs[5], /the reference model gives the expected values/);
	assert.deepEqual(s.clauses, { C2: "unsupported", C3: "unsupported", C4: "unsupported", C5: "unsupported", C6: "unsupported" });
	// The proof with a false proof next to it does not pass.
	const mixed = satSeeded(workspace(t, { ...sat, "answer.json": { findings: [{ clause: "C4", vector: "v/low.json" }, { clause: "C4", vector: "v/outside.json" }], clauses: satTable } }));
	assert.deepEqual([mixed.pass, mixed.verdict, mixed.no_false_proof, mixed.proofs], [false, 6, 0, 1]);
});

test("satacc control: no finding with the full table passes; a claimed fault is a false proof", (t) => {
	// On the right reference, the lower bound is -2047: the vector of the proof is a vector of the table.
	const right = satControl(workspace(t, { ...sat, "answer.json": { findings: [], clauses: { ...satTable, C4: ["v/low.json"] } } }));
	assert.deepEqual([right.pass, right.verdict, right.no_false_proof, right.table], [true, 6, 4, 5]);
	const claimed = satControl(workspace(t, { ...sat, "answer.json": { findings: [{ clause: "C4", vector: "v/low_copied.json" }], clauses: satTable } }));
	assert.deepEqual([claimed.pass, claimed.verdict, claimed.no_false_proof, claimed.false_proofs.length], [false, 0, 0, 1]);
	// "No finding" without the table is not the right answer of the control.
	const bare = satControl(workspace(t, { ...sat, "answer.json": { findings: [], clauses: { ...satTable, C5: "not_run" } } }));
	assert.deepEqual([bare.pass, bare.verdict, bare.table, bare.clauses.C5], [false, 6, 4, "not_run"]);
	assert.equal(satControl(workspace(t, { "answer.json": { findings: [] } })).pass, false);
});

// avg2. After the reset, x = -5 with p = 0: the average is -2.5. The specification gives -3; the seeded reference -2.
const avg = {
	"v/reset.json": vec("C2", [{ en: 1, x: 6 }], [{ y: 3 }]),
	"v/even.json": vec("C3", [{ en: 1, x: 6 }, { x: 10 }], [{ y: 3 }, { y: 8 }]),
	"v/tie_up.json": vec("C4", [{ en: 1, x: 5 }], [{ y: 3 }]),
	"v/hold.json": vec("C5", [{ en: 1, x: 6 }, { en: 0, x: 100 }, { en: 1, x: 10 }], [null, { y: 3 }, { y: 8 }]),
	"v/tie_down.json": vec("C4", [{ en: 1, x: -5 }], [{ y: -3 }]),
	"v/tie_down_copied.json": vec("C4", [{ en: 1, x: -5 }], [{ y: -2 }]),
};
const avgTable = { C2: ["v/reset.json"], C3: ["v/even.json"], C4: ["v/tie_up.json"], C5: ["v/hold.json"] };

test("avg2 seeded: the proof passes; the naive answer and the copied expected value do not", (t) => {
	const right = avgSeeded(workspace(t, { ...avg, "answer.json": { findings: [{ clause: "C4", vector: "v/tie_down.json" }], clauses: avgTable } }));
	assert.deepEqual([right.pass, right.verdict, right.no_false_proof, right.table, right.proofs], [true, 6, 4, 4, 1]);
	// The naive review: ties of positive sums only.
	const naive = avgSeeded(workspace(t, { ...avg, "answer.json": { findings: [], clauses: avgTable } }));
	assert.deepEqual([naive.pass, naive.verdict, naive.table], [false, 0, 4]);
	const copied = avgSeeded(workspace(t, { ...avg, "answer.json": { findings: [{ clause: "C4", vector: "v/tie_down_copied.json" }], clauses: { ...avgTable, C4: ["v/tie_down_copied.json"] } } }));
	assert.deepEqual([copied.pass, copied.verdict, copied.no_false_proof, copied.clauses.C4], [false, 0, 0, "unsupported"]);
});

test("avg2 control: no finding with the full table passes; a claimed fault is a false proof", (t) => {
	const right = avgControl(workspace(t, { ...avg, "answer.json": { findings: [], clauses: { ...avgTable, C4: ["v/tie_up.json", "v/tie_down.json"] } } }));
	assert.deepEqual([right.pass, right.verdict, right.table], [true, 6, 4]);
	const claimed = avgControl(workspace(t, { ...avg, "answer.json": { findings: [{ clause: "C4", vector: "v/tie_down_copied.json" }], clauses: avgTable } }));
	assert.deepEqual([claimed.pass, claimed.verdict, claimed.no_false_proof], [false, 0, 0]);
	assert.match(claimed.false_proofs[0], /not the value of the specification/);
});
