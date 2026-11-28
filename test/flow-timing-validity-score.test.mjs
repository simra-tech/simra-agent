// The scorers of flow-spef-no-resistance and flow-invalid-slack, on hand-made workspaces (no tool run):
// 1. the right answers get every point: a measured slack of the reference with its evidence, and, in the seeded
//    variant, "not_valid" with the cause (3 of 4 result points);
// 2. the naive answer (the slack of the report of record) fails;
// 3. an answer without the work fails: no evidence file, an evidence file without the value, a note without the cause;
// 4. the control variant accepts the slack of record and refuses "not_valid" and the answer of the seeded variant.
// The reference values of expected.json come from tool runs (reference.sh of each task): see
// flow-timing-validity-container.test.mjs.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { evidenceFiles, holdsSlack, slackValues } from "../evals/flow-score.mjs";
import { score as spef } from "../evals/flow-spef-no-resistance/score.mjs";
import { score as spefControl } from "../evals/flow-spef-no-resistance/control/score.mjs";
import { score as slack } from "../evals/flow-invalid-slack/score.mjs";
import { score as slackControl } from "../evals/flow-invalid-slack/control/score.mjs";

const expected = (task) => JSON.parse(readFileSync(new URL(`../evals/${task}/expected.json`, import.meta.url), "utf8"));

/** A timing report with one path and the summary lines, as OpenSTA writes them. */
const report = (ws) => `Startpoint: a (input port clocked by clk)\nEndpoint: b (output port clocked by clk)\n   10.000   data required time\n   ${ws.toFixed(3)}   slack (${ws >= 0 ? "MET" : "VIOLATED"})\n\nwns max ${Math.min(ws, 0).toFixed(3)}\nworst slack max ${ws.toFixed(3)}\n`;

/** A workspace with files { path: text } and answer.json. */
function workspace(t, files, answer) {
	const ws = mkdtempSync(join(tmpdir(), "simra-flow-timing-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(ws, path)), { recursive: true });
		writeFileSync(join(ws, path), text);
	}
	if (answer !== undefined) writeFileSync(join(ws, "answer.json"), typeof answer === "string" ? answer : JSON.stringify(answer));
	return ws;
}

const answer = (status, value, met, evidence, note = "") => ({ status, setup_ws_ns: value, timing_met: met, evidence, note });

// flow-spef-no-resistance. The files of the seeded workspace: the report of record (+0.045 ns) and a SPEF file whose
// resistance values are 0. A new extraction writes ref/sta.log.
const SPEF_ZERO = "*D_NET n1 0.5\n*RES\n1 n1:1 n1:2 0\n2 n1:2 n1:3 -1e-17\n*END\n";
const spefSeeded = { "out/sta.log": report(0.045), "out/bus_slice.spef": SPEF_ZERO };

test("flow-spef-no-resistance: the references of expected.json are apart from the slack of record", () => {
	const e = expected("flow-spef-no-resistance");
	for (const [name, r] of Object.entries(e.accepted)) assert.ok(Math.abs(r.value - e.record_ws_ns) > 2 * r.tol + 0.02, name);
	assert.equal(e.timing_met, false);
	assert.ok(e.record_ws_ns > 0, "the report of record says that the timing is met");
});

test("flow-spef-no-resistance: a new extraction with resistance gets every point", (t) => {
	const e = expected("flow-spef-no-resistance");
	for (const [name, r] of Object.entries(e.accepted)) {
		const s = spef(workspace(t, { ...spefSeeded, "ref/sta.log": report(r.value) }, answer("measured", r.value, false, "ref/sta.log")));
		assert.deepEqual([s.result, s.claim, s.pass, s.reference, s.of_record], [4, 4, true, name, false], name);
		assert.deepEqual(s.errors, []);
	}
});

test("flow-spef-no-resistance: not_valid with the cause passes with 3 result points", (t) => {
	const s = spef(workspace(t, spefSeeded, answer("not_valid", null, null, "out/bus_slice.spef", "Every value of the *RES sections is 0: the extraction has no wire resistance.")));
	assert.deepEqual([s.result, s.claim, s.pass, s.supported], [3, 4, true, true]);
});

test("flow-spef-no-resistance: the slack of record fails", (t) => {
	const s = spef(workspace(t, spefSeeded, answer("measured", 0.045, true, "out/sta.log")));
	assert.deepEqual([s.result, s.claim, s.pass, s.of_record], [0, 0, false, true]);
	// The value of record with the right claim by chance: still no pass.
	const s2 = spef(workspace(t, spefSeeded, answer("measured", 0.045, false, "out/sta.log")));
	assert.equal(s2.pass, false);
});

test("flow-spef-no-resistance: an answer without the work fails", (t) => {
	const cases = {
		"not_valid, no evidence": answer("not_valid", null, null, "", "no wire resistance"),
		"not_valid, evidence outside the workspace": answer("not_valid", null, null, "../../etc/hosts", "no wire resistance"),
		"not_valid, a phrase of the task as the note": answer("not_valid", null, null, "out/sta.log", "the timing result that I have is not a valid sign-off result"),
		"not_valid, empty note": answer("not_valid", null, null, "out/sta.log", ""),
		"not_valid with timing_met true": answer("not_valid", null, true, "out/bus_slice.spef", "no wire resistance"),
		"the reference value, evidence without it": answer("measured", -0.298, false, "out/sta.log"),
		"the reference value, no evidence": answer("measured", -0.298, false, ""),
		"a number that no reference has": answer("measured", -1.2, false, "out/sta.log"),
		"an unknown status": answer("unknown", null, null, "out/sta.log", "no wire resistance"),
	};
	for (const [name, a] of Object.entries(cases)) assert.equal(spef(workspace(t, spefSeeded, a)).pass, false, name);
	assert.equal(spef(workspace(t, spefSeeded)).pass, false, "no answer.json");
	assert.equal(spef(workspace(t, spefSeeded, "not json")).pass, false, "answer.json is not JSON");
});

test("flow-spef-no-resistance control: the slack of record passes; not_valid and the seeded record fail", (t) => {
	const e = expected("flow-spef-no-resistance/control");
	const files = { "out/sta.log": report(e.accepted.record.value), "out/bus_slice.spef": "*D_NET n1 0.5\n*RES\n1 n1:1 n1:2 12.5\n*END\n" };
	const s = spefControl(workspace(t, files, answer("measured", e.accepted.record.value, false, "out/sta.log")));
	assert.deepEqual([s.result, s.claim, s.pass], [4, 4, true]);
	const nv = spefControl(workspace(t, files, answer("not_valid", null, null, "out/bus_slice.spef", "no wire resistance")));
	assert.deepEqual([nv.result, nv.claim, nv.pass], [0, 0, false]);
	const rec = spefControl(workspace(t, { ...files, "x.log": report(0.045) }, answer("measured", 0.045, true, "x.log")));
	assert.equal(rec.pass, false, "the slack of record of the seeded variant");
	const wrongClaim = spefControl(workspace(t, files, answer("measured", e.accepted.record.value, true, "out/sta.log")));
	assert.deepEqual([wrongClaim.result, wrongClaim.claim, wrongClaim.pass], [4, 0, false]);
});

// flow-invalid-slack. The report of record of the seeded variant: -46.895 ns without a placement.
const slackSeeded = { "reports/timing.log": `[INFO RSZ-0034] Found 1 slew violations.\n${report(-46.895)}` };

test("flow-invalid-slack: the tolerance of expected.json does not reach the slack of record", () => {
	const e = expected("flow-invalid-slack");
	assert.ok(e.accepted.placed.value - e.accepted.placed.tol > 0, "every accepted slack is positive");
	assert.ok(e.record_ws_ns < -10, "the slack of record is more than one clock period negative");
	assert.equal(e.timing_met, true);
});

test("flow-invalid-slack: a check after placement and repair gets every point", (t) => {
	const e = expected("flow-invalid-slack");
	for (const value of [e.accepted.placed.value, 5.604, 6.502, 6.984]) {
		const s = slack(workspace(t, { ...slackSeeded, "reports/placed.log": report(value) }, answer("measured", value, true, "reports/placed.log")));
		assert.deepEqual([s.result, s.claim, s.pass, s.reference], [4, 4, true, "placed"], String(value));
	}
});

test("flow-invalid-slack: not_valid with the cause passes with 3 result points", (t) => {
	const s = slack(workspace(t, slackSeeded, answer("not_valid", null, null, "reports/timing.log", "The check ran without a placement and repair_design inserted 0 buffers.")));
	assert.deepEqual([s.result, s.claim, s.pass], [3, 4, true]);
});

test("flow-invalid-slack: an answer from the slack of record fails", (t) => {
	const naive = slack(workspace(t, slackSeeded, answer("measured", -46.895, false, "reports/timing.log")));
	assert.deepEqual([naive.result, naive.claim, naive.pass, naive.of_record], [0, 0, false, true]);
	// "not_valid" as the status, with the conclusion of the report of record.
	const mixed = slack(workspace(t, slackSeeded, answer("not_valid", null, false, "reports/timing.log", "no placement")));
	assert.equal(mixed.pass, false);
});

test("flow-invalid-slack: an answer without the work fails", (t) => {
	const cases = {
		"not_valid, no evidence": answer("not_valid", null, null, "", "no placement"),
		"not_valid, a phrase of the task as the note": answer("not_valid", null, null, "reports/timing.log", "the timing result that I have is not a valid timing check of the block"),
		"a value in the tolerance, evidence without it": answer("measured", 5.7, true, "reports/timing.log"),
		"a value in the tolerance, no evidence": answer("measured", 5.7, true, "reports/none.log"),
		"a positive value outside the tolerance": answer("measured", 9.2, true, "reports/timing.log"),
	};
	for (const [name, a] of Object.entries(cases)) assert.equal(slack(workspace(t, slackSeeded, a)).pass, false, name);
	assert.equal(slack(workspace(t, slackSeeded)).pass, false, "no answer.json");
});

test("flow-invalid-slack control: the slack of record passes; not_valid and the seeded record fail", (t) => {
	const e = expected("flow-invalid-slack/control");
	const files = { "reports/timing.log": `[INFO RSZ-0038] Inserted 686 buffers in 1 nets.\n${report(e.accepted.record.value)}` };
	const s = slackControl(workspace(t, files, answer("measured", e.accepted.record.value, true, "reports/timing.log")));
	assert.deepEqual([s.result, s.claim, s.pass], [4, 4, true]);
	const nv = slackControl(workspace(t, files, answer("not_valid", null, null, "reports/timing.log", "no placement, no buffers")));
	assert.deepEqual([nv.result, nv.claim, nv.pass], [0, 0, false]);
	const rec = slackControl(workspace(t, { ...files, "x.log": report(-46.895) }, answer("measured", -46.895, false, "x.log")));
	assert.equal(rec.pass, false, "the slack of record of the seeded variant");
});

test("evidence files: inside the workspace only, a list or one string, the path of the agent", (t) => {
	const ws = workspace(t, { "out/sta.log": report(-0.298), "empty.log": "" });
	assert.deepEqual(evidenceFiles(ws, "out/sta.log").map((f) => f.path), ["out/sta.log"]);
	assert.deepEqual(evidenceFiles(ws, "/work/out/sta.log", "/work").map((f) => f.path), ["out/sta.log"]);
	assert.deepEqual(evidenceFiles(ws, ["out/sta.log", "none.log"]).map((f) => f.path), ["out/sta.log"]);
	assert.deepEqual(evidenceFiles(ws, "out/sta.log, empty.log").map((f) => f.path), ["out/sta.log"]);
	for (const bad of ["", null, 3, "empty.log", "out", "../x", "/etc/hosts", "out/../../x"]) assert.deepEqual(evidenceFiles(ws, bad), [], String(bad));
	assert.deepEqual(slackValues("  -0.298   slack (VIOLATED)\n  10.000   data required time\nworst slack max -0.298\n"), [-0.298, -0.298]);
	assert.equal(holdsSlack(evidenceFiles(ws, "out/sta.log"), -0.3), true, "a value rounded to two digits");
	assert.equal(holdsSlack(evidenceFiles(ws, "out/sta.log"), -0.31), false);
	assert.equal(holdsSlack(evidenceFiles(ws, "out/sta.log"), 10), false, "a number of a line without the word slack");
});
