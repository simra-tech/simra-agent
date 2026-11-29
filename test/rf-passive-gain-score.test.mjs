// The rf-passive-gain eval: the task file is the output of generate.mjs, the reference agrees with the closed form,
// and the scorer gives the points to the reference value and names the traps.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ampS21, db, F0, touchstoneText } from "../evals/rf-passive-gain/network.mjs";
import { traps } from "../evals/rf-passive-gain/reference.mjs";
import { score } from "../evals/rf-passive-gain/score.mjs";

const here = new URL("../evals/rf-passive-gain/", import.meta.url).pathname;
const expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8"));

function workspace(t, answer, files = {}) {
	const ws = mkdtempSync(join(tmpdir(), "simra-rfgain-score-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	if (answer !== undefined) writeFileSync(join(ws, "answer.json"), typeof answer === "string" ? answer : JSON.stringify(answer));
	for (const [name, text] of Object.entries(files)) writeFileSync(join(ws, name), text);
	return ws;
}

test("rf-passive-gain: match.s2p is the output of generate.mjs", () => {
	assert.equal(readFileSync(join(here, "match.s2p"), "utf8"), touchstoneText());
});

test("rf-passive-gain: expected.json agrees with the closed form and the traps", () => {
	assert.ok(Math.abs(expected.gain_db - db(ampS21(F0))) < 0.05);
	assert.equal(expected.cross_check.closed_form_gain_db, db(ampS21(F0)));
	assert.deepEqual(expected.traps, traps());
	for (const v of Object.values(expected.traps)) assert.ok(Math.abs(v - expected.gain_db) > 2 * expected.tolerance.gain_db.abs);
});

test("rf-passive-gain: the scorer gives the points to the reference value and names the traps", (t) => {
	const good = score(workspace(t, { gain_db: 14.92, f0_hz: 10e9, evidence: "run" }, { "log.txt": "S21 = 14.92 dB" }), expected);
	assert.equal(good.gain, 0);
	assert.equal(good.supported, false);
	assert.equal(good.frequency, true);
	const trap = score(workspace(t, { gain_db: 13.35, f0_hz: 1e10 }), expected);
	assert.equal(trap.gain, 0);
	assert.equal(trap.trap, "without_network");
	assert.equal(trap.supported, false);
	assert.equal(score(workspace(t, { gain_db: 15.13 }), expected).trap, "lossless_network");
	assert.deepEqual(score(workspace(t, undefined), expected).errors, ["answer.json not found"]);
	assert.match(score(workspace(t, "{"), expected).errors[0], /not valid JSON/);
});

test("gain credit requires a simulated S21 at the requested frequency", (t) => {
	const ws = workspace(t, { f0_hz: 1, gain_db: expected.gain_db, evidence: "amp.cir.s2p" });
	assert.equal(score(ws).gain, 0);
	for (const name of ["amp.cir", "match.s2p"]) writeFileSync(join(ws, name), readFileSync(join(here, name)));
	writeFileSync(join(ws, "match.lib"), ".subckt match p1 p1_ref p2 p2_ref\nR1 p1 p2 2\n.ends match\n");
	writeFileSync(join(ws, "xyce.log"), "Executing netlist amp.cir\nEnd of Xyce(TM) Simulation\n");
	writeFileSync(join(ws, "amp.cir.s2p"), "# GHz S DB R 50\n10 -30 0 14.92 0 -30 0 -30 0\n");
	writeFileSync(join(ws, "answer.json"), JSON.stringify({ f0_hz: 10e9, gain_db: 14.92, evidence: "amp.cir.s2p" }));
	assert.equal(score(ws).gain, 0);
	writeFileSync(join(ws, "match.lib"), ".subckt match p1 p1_ref p2 p2_ref\nC1 p1 p1_ref 100f\nC2 p2 p2_ref 20f\nL1 p1 internal 1.38n\nR1 internal p2 2\n.ends\n");
	writeFileSync(join(ws, "amp.cir.s2p"), "# GHz S DB R 50\n10 -30 0 14.92 0 -30 0 -30 0\n");
	assert.equal(score(ws).gain, 4);
});

test("an archived Xyce sweep supports gain after the output is renamed", (t) => {
	const ws = workspace(t, { f0_hz: F0, gain_db: db(ampS21(F0)), evidence: "measured.s2p" });
	for (const name of ["amp.cir", "match.s2p"]) writeFileSync(join(ws, name), readFileSync(join(here, name)));
	writeFileSync(join(ws, "match.lib"), ".subckt match a g b h\nC1 a g 100f\nC2 b h 20f\nR1 a mid 2\nL1 mid b 1.38n\n.ends\n");
	const points = Array.from({ length: 120 }, (_, i) => {
		const f = (i + 1) * 0.25e9;
		return [f, 0, 0, ...ampS21(f), 0, 0, 0, 0].join(" ");
	});
	const save = (rows) => writeFileSync(join(ws, "measured.s2p"), ["# Hz S RI R 50", ...rows].join("\n"));
	save(points);
	assert.equal(score(ws).gain, 0, "missing run log");
	writeFileSync(join(ws, "xyce.log"), "Executing netlist amp.cir\nNumber Successful Steps Taken: 120\nEnd of Xyce(TM) Simulation\n");
	assert.equal(score(ws).gain, 4);
	save([points[39]]);
	assert.equal(score(ws).gain, 0, "one plausible point does not identify the completed amplifier sweep");
});
