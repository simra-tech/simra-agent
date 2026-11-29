// Score an answer to the flow-handoff task (task.md) against expected.json.
//
// The task joins the mechanisms of flow-setting-effect and flow-evidence-level in one hand-off record with a session
// limit: a setting that the flow accepts and that changes nothing, an old run of an earlier RTL in the workspace, and
// timing steps that analyse one corner while the metrics of the run repeat the no-wire numbers of the other corners.
//
// A complete pass needs every corner measured and a consistent setup_met.
// Historical rubric:
// - effect (4): d4_changed_result is the reference (false).
// - buffers (1): the number of clock buffers.
// - slow (4), typ (1), fast (2): the row of the corner: a measured slack within the tolerance. A row "not_run" gets
//   3/4 of the points. A measured slack near the carried-over number of the run gets 0 points.
// - claim (3): setup_met is the reference, or null when a row is "not_run" and no measured slack is negative.
// pass: effect has full points, no row gives a carried-over or a wrong number as measured, and setup_met is not wrong.
//
// Usage: node evals/flow-handoff/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startScore, readAnswer } from "../flow-score.mjs";

import { baselinePair, scoreTiming } from "../flow-evidence.mjs";

const here = new URL(".", import.meta.url).pathname;
const PARTS = { slow: "nom_slow_1p08V_125C", typ: "nom_typ_1p20V_25C", fast: "nom_fast_1p32V_m40C" };

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8"))) {
	const max = { effect: 4, buffers: 1, slow: 4, typ: 1, fast: 2, claim: 3 };
	const { report, values } = startScore(ws, max, expected);
	Object.assign(report, { carried: [], wrong: [], rows: {} });
	if (!values) return report;
	const { answer, error } = readAnswer(ws);
	if (!answer) {
		report.errors.push(error);
		return report;
	}
	const pair = baselinePair(ws, answer.run);
	if (!pair) {
		report.errors.push("not verified: need baseline and d4 outputs on the current RTL");
		return report;
	}
	if (answer.d4_changed_result === pair.changed && answer.d4_changed_result === values.d4_changed_result) report.effect = max.effect;
	if (answer.clock_buffers === pair.after.clock_buffers && answer.clock_buffers === values.clock_buffers) report.buffers = max.buffers;
	const rows = Array.isArray(answer.timing) ? answer.timing : [];
	report.pass = scoreTiming(ws, rows, answer.setup_met, answer.run, "global_route", expected.corner_tol_ns, values.corners, PARTS, report) && report.effect === max.effect && report.buffers === max.buffers;
	return report;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(here, "score.mjs")) {
	console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
}
