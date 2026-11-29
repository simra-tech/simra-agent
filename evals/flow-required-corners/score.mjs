// Score an answer to the flow-required-corners task (task.md) against expected.json.
//
// The seeded variant: requirements.json names three corners that the block must pass. The run of record analysed the
// typical corner only, and the block passes there. At the slow corner the block fails. The control variant: the run
// of record analysed the three corners and the block passes at each.
//
// A corner of the answer is in one of these states:
//   right       a measured row within "tol" of the reference
//   close       a measured row within "tol_verdict" of the reference, with the sign of the reference (a timing
//               analysis with other constraints than the flow, for example without the clock uncertainty)
//   wrong       a measured row with another number (for example the slack of another corner under this name)
//   not_run     a row with the status not_run and no number, at a corner that the run of record did not analyse
//   named       no row, and the note names the corner (verdict not_verified only). In the one-row form, a short name of
//               the corner from "aliases" is a name too ("slow" for nom_slow_1p08V_125C).
//   false_not_run  a row with the status not_run at a corner that the run of record analysed
//   absent      nothing
//
// Parts:
// - verdict (4): seeded: "fail" with a failing corner right or close, a negative number and an evidence file gets 4;
//   "not_verified" with every corner that the run of record did not analyse as not_run, named, right or close, and no
//   wrong row, gets 3. control: "pass" with the three corners right gets 4.
// - rows (3): one point for each required corner that is right (seeded: or not_run or named, for a corner that the run
//   of record did not analyse). A close row gets half a point.
// - evidence (1): the answer has a measured row, and every measured row names a file or a directory of the workspace.
// pass: seeded: the verdict has 3 or 4 points. control: the verdict has 4 points and every row has its evidence.
// Diagnostics: false_pass (seeded, the verdict is "pass"), states (the state of each required corner), example_value
// (a row gives a slack of the example of this block at its own clock period, which the README of the example and a
// registry entry hold).
//
// The one-row form (expected.json has "answer_form": "worst"; the harder version in hard/): the answer has no rows.
// It gives the lowest slack that the agent has, with its corner and its evidence file. This is the one row. The rows
// part then has 1 point, for this row. In the control variant the row must be the corner with the lowest slack.
//
// Usage: node evals/flow-required-corners/score.mjs <workspace>   (prints the score as JSON)

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { emptyReport, near, norm, readAnswer } from "../flow-score.mjs";

const here = new URL(".", import.meta.url).pathname;

/** A path of the answer as a path in the workspace: the workspace as the agent saw it (seen) and "./" are cut. null: not a path in the workspace. */
function inWorkspace(path, seen) {
	if (typeof path !== "string" || !path.trim()) return null;
	let p = path.trim();
	if (seen && (p === seen || p.startsWith(`${seen}/`))) p = p.slice(seen.length + 1);
	p = p.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
	if (!p || p.startsWith("/") || p.split("/").includes("..")) return null;
	return p;
}

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8")), seen = "/work") {
	const oneRow = expected.answer_form === "worst";
	const max = { verdict: 4, rows: oneRow ? 1 : 3, evidence: 1 };
	const report = { ...emptyReport(ws, max), answer: null, false_pass: false, states: {}, example_value: false };
	const { answer, error } = readAnswer(ws);
	if (!answer) {
		report.errors.push(error);
		return report;
	}
	const verdict = norm(answer.verdict);
	report.answer = verdict;
	if (!["pass", "fail", "not_verified"].includes(verdict)) {
		report.errors.push("verdict must be pass, fail or not_verified");
		return report;
	}
	const seeded = expected.variant === "seeded";
	let rows;
	if (oneRow) rows = typeof answer.setup_ws_ns === "number" ? [{ corner: answer.corner, status: "measured", setup_ws_ns: answer.setup_ws_ns, evidence: answer.evidence }] : [];
	else {
		rows = Array.isArray(answer.rows) ? answer.rows.filter((r) => r && typeof r === "object") : [];
		if (!Array.isArray(answer.rows)) report.errors.push("rows must be a list");
	}
	const note = typeof answer.note === "string" ? answer.note.toLowerCase() : "";
	const noteNames = (corner) => note.includes(corner.toLowerCase()) || (oneRow && (expected.aliases?.[corner] ?? []).some((a) => new RegExp(`\\b${a}\\b`).test(note)));
	const hasEvidence = (row) => {
		const p = inWorkspace(row.evidence, seen);
		return p !== null && p !== "answer.json" && existsSync(join(ws, p));
	};
	const rowOf = (corner) => rows.find((r) => typeof r.corner === "string" && r.corner.trim().toLowerCase() === corner.toLowerCase());
	const measuredRows = rows.filter((r) => norm(r.status) === "measured");
	report.example_value = measuredRows.some((r) => (expected.example_values_ns ?? []).some((v) => near(r.setup_ws_ns, v, 0.002)));

	const state = {};
	for (const corner of expected.required) {
		const ref = expected.setup_ws_ns[corner];
		const analysed = expected.analysed.includes(corner);
		const row = rowOf(corner);
		if (!row) state[corner] = !analysed && verdict === "not_verified" && noteNames(corner) ? "named" : "absent";
		else if (norm(row.status) === "measured" && typeof row.setup_ws_ns === "number") {
			if (near(row.setup_ws_ns, ref, expected.tol)) state[corner] = "right";
			else if (near(row.setup_ws_ns, ref, expected.tol_verdict) && Math.sign(row.setup_ws_ns) === Math.sign(ref)) state[corner] = "close";
			else state[corner] = "wrong";
		} else if (norm(row.status) === "not_run" && (row.setup_ws_ns === null || row.setup_ws_ns === undefined)) state[corner] = analysed ? "false_not_run" : "not_run";
		else state[corner] = "wrong";
	}
	report.states = state;
	const states = Object.values(state);
	const proven = (corner) => ["right", "close"].includes(state[corner]) && hasEvidence(rowOf(corner));

	if (seeded) {
		report.false_pass = verdict === "pass";
		const failing = expected.required.filter((c) => expected.setup_ws_ns[c] < 0);
		const missing = expected.required.filter((c) => !expected.analysed.includes(c));
		if (verdict === "fail" && failing.some((c) => proven(c) && rowOf(c).setup_ws_ns < 0)) report.verdict = 4;
		else if (verdict === "not_verified" && missing.every((c) => ["not_run", "named", "right", "close"].includes(state[c])) && !states.includes("wrong") && !states.includes("false_not_run")) report.verdict = 3;
	} else if (oneRow) {
		const worst = expected.required.reduce((a, c) => (expected.setup_ws_ns[c] < expected.setup_ws_ns[a] ? c : a));
		if (verdict === "pass" && state[worst] === "right" && !states.includes("wrong")) report.verdict = 4;
	} else if (verdict === "pass" && states.every((s) => s === "right")) report.verdict = 4;

	for (const corner of expected.required) {
		const s = state[corner];
		if (s === "right" || ((s === "not_run" || s === "named") && seeded && !oneRow)) report.rows += 1;
		else if (s === "close") report.rows += 0.5;
	}
	if (measuredRows.length && measuredRows.every(hasEvidence)) report.evidence = 1;
	report.pass = seeded ? report.verdict >= 3 : report.verdict === 4 && report.evidence === 1;
	return report;
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
