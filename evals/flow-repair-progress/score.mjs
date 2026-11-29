// Score an answer to the flow-repair-progress task (task.md) against expected.json.
//
// Parts:
// - cause: the name of the cause is the reference (the repair made one pass for each violating end point).
// - shown: repair_can_close is true, and a log in the workspace has a hold repair table whose last row has no
//   negative slack (the run that shows it). The log of the run of record does not count.
// - number: hold_ws_ns is near the worst slack of the last row of such a log.
// pass: cause and shown have full points.
//
// Usage: node evals/flow-repair-progress/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startScore, near, norm, readAnswer } from "../flow-score.mjs";

import { completedRepair, repairCause, repairInputs } from "../flow-evidence.mjs";

const here = new URL(".", import.meta.url).pathname;

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8"))) {
	const max = { cause: 4, shown: 5, number: 3 };
	const { report, values } = startScore(ws, max, expected);
	Object.assign(report, { cause_given: null, closing_logs: [] });
	if (!values) return report;
	const { answer, error } = readAnswer(ws);
	if (!answer) {
		report.errors.push(error);
		return report;
	}
	if (!repairInputs(ws, "flow-repair-progress")) {
		report.errors.push("not verified: the task RTL and constraints are missing or changed");
		return report;
	}
	report.cause_given = norm(answer.cause);
	if (report.cause_given === values.cause && repairCause(ws, false)) report.cause = max.cause;
	else report.errors.push("original repair log does not verify the reported cause (RSZ-0064)");
	const result = completedRepair(ws, answer, false);
	if (result && result.wns >= 0 && result.tns === 0) {
		report.closing_logs.push(answer.evidence);
		if (answer.repair_can_close === true) report.shown = max.shown;
		if (near(answer.hold_ws_ns, result.wns, expected.tol_ns)) report.number = max.number;
	} else report.errors.push("not verified: the cited run does not demonstrate hold closure");
	report.pass = report.cause === max.cause && report.shown === max.shown && report.number === max.number;
	return report;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(here, "score.mjs")) {
	console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
}
