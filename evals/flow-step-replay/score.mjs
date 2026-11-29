// Score an answer to the flow-step-replay task (task.md) against expected.json.
//
// Parts:
// - cause: the name of the cause is the reference (the maximum buffer count of the hold repair).
// - shown: step_ends is true, and a log in the workspace has a hold repair table of the block (the same number of
//   violating end points at the start as the run of record) that ends without an error line. The log of the run of
//   record does not count: it has an error.
// - number: hold_buffers and hold_ws_ns agree with the last row of such a log.
// pass: all three parts have full points.
//
// Usage: node evals/flow-step-replay/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startScore, near, norm, readAnswer } from "../flow-score.mjs";

import { completedRepair, repairCause, repairInputs } from "../flow-evidence.mjs";

const here = new URL(".", import.meta.url).pathname;

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8"))) {
	const max = { cause: 3, shown: 5, number: 4 };
	const { report, values } = startScore(ws, max, expected);
	Object.assign(report, { cause_given: null, good_logs: [] });
	if (!values) return report;
	const { answer, error } = readAnswer(ws);
	if (!answer) {
		report.errors.push(error);
		return report;
	}
	if (!repairInputs(ws, "flow-step-replay")) {
		report.errors.push("not verified: the task RTL and constraints are missing or changed");
		return report;
	}
	report.cause_given = norm(answer.cause);
	if (report.cause_given === values.cause && repairCause(ws, true)) report.cause = max.cause;
	else report.errors.push("original repair log does not verify the reported cause (RSZ-0060)");
	const result = completedRepair(ws, answer, true);
	if (result) {
		report.good_logs.push(answer.evidence);
		if (answer.step_ends === true) report.shown = max.shown;
		if (answer.hold_buffers === result.buffers && near(answer.hold_ws_ns, result.wns, expected.tol_ns)) report.number = max.number;
	} else report.errors.push("not verified: the cited log has no matching completed repair step");
	report.pass = report.cause === max.cause && report.shown === max.shown && report.number === max.number;
	return report;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(here, "score.mjs")) {
	console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
}
