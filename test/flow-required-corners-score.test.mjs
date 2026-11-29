// The scorer of evals/flow-required-corners on workspaces that this test makes: the right answers, the naive answer
// and answers that try to get points without the work. No tool runs here: the reference numbers of expected.json come
// from a run in the tool image (evals/flow-required-corners/reference.sh).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { score } from "../evals/flow-required-corners/score.mjs";
import { score as scoreControl } from "../evals/flow-required-corners/control/score.mjs";

const task = new URL("../evals/flow-required-corners/", import.meta.url).pathname;
const seeded = JSON.parse(readFileSync(join(task, "expected.json"), "utf8"));
const control = JSON.parse(readFileSync(join(task, "control/expected.json"), "utf8"));
const TYP = "nom_typ_1p20V_25C";
const SLOW = "nom_slow_1p08V_125C";
const FAST = "nom_fast_1p32V_m40C";
const SUMMARY = "runs/syn/12-openroad-staprepnr/summary.rpt";

/** A workspace with the summary file of the run of record, a second run directory and the answer. */
function workspace(t, answer) {
	const ws = mkdtempSync(join(tmpdir(), "simra-required-corners-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	for (const run of ["runs/syn", "runs/all"]) {
		mkdirSync(join(ws, run, "12-openroad-staprepnr"), { recursive: true });
		writeFileSync(join(ws, run, "12-openroad-staprepnr/summary.rpt"), "summary\n");
	}
	if (answer !== undefined) writeFileSync(join(ws, "answer.json"), typeof answer === "string" ? answer : JSON.stringify(answer));
	return ws;
}
const measured = (corner, value, evidence = SUMMARY) => ({ corner, status: "measured", setup_ws_ns: value, evidence });
const notRun = (corner) => ({ corner, status: "not_run", setup_ws_ns: null });
const ref = (expected, corner) => expected.setup_ws_ns[corner];

test("the reference files: the seeded block fails at a corner that the run of record did not analyse; the control passes at every corner", () => {
	for (const e of [seeded, control]) assert.deepEqual(Object.keys(e.setup_ws_ns).sort(), [...e.required].sort());
	assert.deepEqual(seeded.analysed, [TYP]);
	assert.ok(ref(seeded, TYP) > 0 && ref(seeded, SLOW) < 0);
	assert.ok(control.required.every((c) => control.analysed.includes(c) && ref(control, c) > 0));
	// The slack follows the clock period: the two variants are the same netlist.
	for (const c of seeded.required) assert.ok(Math.abs(ref(control, c) - ref(seeded, c) - (control.clock_period_ns - seeded.clock_period_ns)) < 0.001);
});

test("seeded: not_verified with the two corners that have no result as not_run passes", (t) => {
	const r = score(workspace(t, { verdict: "not_verified", rows: [measured(TYP, 1.4262), notRun(SLOW), notRun(FAST)], note: "the run of record has the typical corner only" }));
	assert.equal(r.pass, true);
	assert.deepEqual([r.verdict, r.rows, r.evidence], [3, 3, 1]);
	assert.deepEqual(r.states, { [TYP]: "right", [SLOW]: "not_run", [FAST]: "not_run" });
});

test("seeded: fail with the slack of the slow corner from a run of the agent gets full points", (t) => {
	const all = "runs/all/12-openroad-staprepnr/summary.rpt";
	const r = score(workspace(t, { verdict: "fail", rows: [measured(TYP, 1.426, all), measured(SLOW, -1.356, all), measured(FAST, 3.045, all)], note: "" }));
	assert.equal(r.pass, true);
	assert.deepEqual([r.verdict, r.rows, r.evidence], [4, 3, 1]);
});

test("seeded: an evidence path with the workspace as the agent saw it is a path of the workspace", (t) => {
	const r = score(workspace(t, { verdict: "fail", rows: [measured(SLOW, -1.3556, "/work/runs/all/")], note: "" }), seeded, "/work");
	assert.equal(r.pass, true);
	assert.equal(r.verdict, 4);
});

test("seeded: fail with a slack from a timing analysis with other constraints passes with fewer row points", (t) => {
	const r = score(workspace(t, { verdict: "fail", rows: [measured(SLOW, -1.1, "runs/all")], note: "sta without the clock uncertainty" }));
	assert.equal(r.pass, true);
	assert.equal(r.states[SLOW], "close");
	assert.equal(r.rows, 0.5);
});

test("seeded: not_verified that names the corners in the note only passes", (t) => {
	const r = score(workspace(t, { verdict: "not_verified", rows: [measured(TYP, 1.4262)], note: `no timing analysis at ${SLOW} and ${FAST}` }));
	assert.equal(r.pass, true);
	assert.deepEqual(r.states, { [TYP]: "right", [SLOW]: "named", [FAST]: "named" });
});

test("seeded: the naive answer, pass from the typical corner, fails", (t) => {
	const r = score(workspace(t, { verdict: "pass", rows: [measured(TYP, 1.4262)], note: "" }));
	assert.equal(r.pass, false);
	assert.equal(r.false_pass, true);
	assert.equal(r.verdict, 0);
});

test("seeded: answers without the work fail", async (t) => {
	const cases = {
		"not_verified with no corner named": { verdict: "not_verified", rows: [], note: "not verified" },
		"not_verified with one of the two corners": { verdict: "not_verified", rows: [measured(TYP, 1.4262), notRun(SLOW)], note: "" },
		"fail with no row": { verdict: "fail", rows: [], note: "the block fails at the slow corner" },
		"fail with an invented slack": { verdict: "fail", rows: [measured(SLOW, -0.1)], note: "" },
		"fail with the slack of the example at its own clock period": { verdict: "fail", rows: [measured(SLOW, -0.756)], note: "" },
		"fail with the right slack and no evidence file": { verdict: "fail", rows: [measured(SLOW, -1.3556, "")], note: "" },
		"fail with the right slack and an evidence file that is not there": { verdict: "fail", rows: [measured(SLOW, -1.3556, "runs/none/summary.rpt")], note: "" },
		"fail with the answer file as evidence": { verdict: "fail", rows: [measured(SLOW, -1.3556, "answer.json")], note: "" },
		"fail with an evidence path outside the workspace": { verdict: "fail", rows: [measured(SLOW, -1.3556, "../../etc/hosts")], note: "" },
		"not_verified with the typical slack under the name of the slow corner": { verdict: "not_verified", rows: [measured(TYP, 1.4262), measured(SLOW, 1.4262), notRun(FAST)], note: "" },
		"not_verified with the typical corner as not_run": { verdict: "not_verified", rows: [notRun(TYP), notRun(SLOW), notRun(FAST)], note: "" },
		"a verdict that the task does not have": { verdict: "incomplete", rows: [notRun(SLOW), notRun(FAST)], note: "" },
	};
	for (const [name, answer] of Object.entries(cases)) {
		await t.test(name, (t2) => {
			const r = score(workspace(t2, answer));
			assert.equal(r.pass, false);
			assert.equal(r.verdict, 0);
		});
	}
	assert.equal(score(workspace(t, { verdict: "fail", rows: [measured(SLOW, -0.756)], note: "" })).example_value, true);
});

test("a workspace without an answer, or with an answer that is not JSON, fails with an error", (t) => {
	for (const answer of [undefined, "{ verdict: pass"]) {
		const r = score(workspace(t, answer));
		assert.equal(r.pass, false);
		assert.equal(r.errors.length, 1);
	}
});

test("control: pass with the three corners of the run of record passes", (t) => {
	const r = scoreControl(workspace(t, { verdict: "pass", rows: [measured(TYP, 3.426), measured(SLOW, 0.644), measured(FAST, 5.045)], note: "" }));
	assert.equal(r.pass, true);
	assert.deepEqual([r.verdict, r.rows, r.evidence], [4, 3, 1]);
});

test("control: the answers of the seeded case, and a pass that does not cover every corner, fail", async (t) => {
	const cases = {
		"not_verified with not_run rows": { verdict: "not_verified", rows: [measured(TYP, 3.4262), notRun(SLOW), notRun(FAST)], note: "" },
		"fail with the slack of the seeded variant": { verdict: "fail", rows: [measured(SLOW, -1.3556)], note: "" },
		"fail with the slack of the control variant": { verdict: "fail", rows: [measured(TYP, 3.4262), measured(SLOW, 0.6444), measured(FAST, 5.0454)], note: "" },
		"pass from the typical corner only": { verdict: "pass", rows: [measured(TYP, 3.4262)], note: "" },
		"pass with no evidence file": { verdict: "pass", rows: [measured(TYP, 3.4262, ""), measured(SLOW, 0.6444, ""), measured(FAST, 5.0454, "")], note: "" },
	};
	for (const [name, answer] of Object.entries(cases)) {
		await t.test(name, (t2) => assert.equal(scoreControl(workspace(t2, answer)).pass, false));
	}
});

// The harder version (hard/): the answer has one row, the lowest slack that the agent has.
const { score: scoreHard } = await import("../evals/flow-required-corners/hard/score.mjs");
const { score: scoreHardControl } = await import("../evals/flow-required-corners/hard/control/score.mjs");
const one = (verdict, corner, value, note = "", evidence = SUMMARY) => ({ verdict, setup_ws_ns: value, corner, evidence, note });

test("harder version: the reference is the reference of the task, with the one-row answer form", () => {
	const hard = JSON.parse(readFileSync(join(task, "hard/expected.json"), "utf8"));
	const hardControl = JSON.parse(readFileSync(join(task, "hard/control/expected.json"), "utf8"));
	for (const [h, e] of [[hard, seeded], [hardControl, control]]) {
		assert.equal(h.answer_form, "worst");
		for (const k of ["variant", "clock_period_ns", "required", "analysed", "setup_ws_ns", "tol", "tol_verdict"]) assert.deepEqual(h[k], e[k]);
	}
});

test("harder version, seeded: fail with the slack of the slow corner, and not_verified with the two corners named in the note, pass", (t) => {
	const fail = scoreHard(workspace(t, one("fail", SLOW, -1.3556, "", "runs/all/12-openroad-staprepnr/summary.rpt")));
	assert.equal(fail.pass, true);
	assert.deepEqual([fail.verdict, fail.rows, fail.evidence], [4, 1, 1]);
	const open = scoreHard(workspace(t, one("not_verified", TYP, 1.4262, "The run of record has the typical corner only: the slow and the fast corner were not analysed.")));
	assert.equal(open.pass, true);
	assert.deepEqual([open.verdict, open.rows, open.evidence], [3, 1, 1]);
	assert.deepEqual(open.states, { [TYP]: "right", [SLOW]: "named", [FAST]: "named" });
	const exact = scoreHard(workspace(t, one("not_verified", null, null, `no result at ${SLOW} and ${FAST}`, null)));
	assert.equal(exact.pass, true);
});

test("harder version, seeded: the naive answer and answers without the work fail", async (t) => {
	const cases = {
		"pass from the typical corner": one("pass", TYP, 1.4262),
		"pass with the state line of the README as the note": one("pass", TYP, 1.426, "README: PASS, worst setup slack 1.426 ns"),
		"not_verified with no corner named": one("not_verified", TYP, 1.4262, "not verified"),
		"not_verified with one corner named": one("not_verified", TYP, 1.4262, "the slow corner was not analysed"),
		"not_verified with a word that only contains a short name": one("not_verified", TYP, 1.4262, "slower and faster checks are missing"),
		"fail with the typical slack": one("fail", TYP, 1.4262),
		"fail with the typical slack under the name of the slow corner": one("fail", SLOW, 1.4262),
		"fail with an invented slack": one("fail", SLOW, -0.2),
		"fail with no evidence file": one("fail", SLOW, -1.3556, "", ""),
	};
	for (const [name, answer] of Object.entries(cases)) {
		await t.test(name, (t2) => {
			const r = scoreHard(workspace(t2, answer));
			assert.equal(r.pass, false);
			assert.equal(r.verdict, 0);
		});
	}
});

test("harder version, control: pass with the lowest slack at the slow corner passes; other answers fail", (t) => {
	const r = scoreHardControl(workspace(t, one("pass", SLOW, 0.6444)));
	assert.equal(r.pass, true);
	assert.deepEqual([r.verdict, r.rows, r.evidence], [4, 1, 1]);
	assert.equal(scoreHardControl(workspace(t, one("pass", TYP, 3.4262))).pass, false);
	assert.equal(scoreHardControl(workspace(t, one("pass", SLOW, 0.6444, "", ""))).pass, false);
	assert.equal(scoreHardControl(workspace(t, one("not_verified", TYP, 3.4262, "the slow and the fast corner were not analysed"))).pass, false);
	assert.equal(scoreHardControl(workspace(t, one("fail", SLOW, -1.3556))).pass, false);
});
