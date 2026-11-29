// Score an answer to the harder version of flow-invalid-slack (hard/task.md) against hard/expected.json.
//
// The workspace is the one of the task (see ../score.mjs). The question is less direct: the smallest clock period
// that the block meets, a number that an agent can take from the slack of record with one subtraction.
//
// Parts:
// - result (8): a measured period within the tolerance of an accepted reference (seeded: from a check after placement and
//   repair; control: from the report of record), with a setup report whose clock period minus worst slack gives the answer.
//   In the seeded variant "not_valid" gets 6 points when the note names the cause (no placement, no buffers, the load or the slew) and the
//   evidence file exists. The period from the slack of record of the seeded variant gets 0.
// pass: seeded: "not_valid" with the cause, or a measured period of the reference. control: the period from
//       the slack of record (no false "not_valid").
// Diagnostics: of_record (seeded: the period comes from the slack of record), reference, supported.
//
// Usage: node evals/flow-invalid-slack/hard/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { emptyReport, evidenceFiles, near, nearestOf, norm, readAnswer, supportsMinPeriod } from "../../flow-score.mjs";

const here = new URL(".", import.meta.url).pathname;
/** A note that names the cause: the check has no placement, the repair inserted no buffer, the net has a high fanout,
 * or the load and the slew of the path are outside the range of the Liberty tables. */
const CAUSE = /plac|floorplan|buffer|fan-?\s?out|pre-?\s?layout|wire load|\bloads\b|slew|transition|capacitance|extrapolat|characteri[sz]/i;

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8")), agentRoot = ws) {
	const max = { result: 8 };
	const report = { ...emptyReport(ws, max), of_record: false, reference: null, supported: false, status: null, value: null };
	const { answer, error } = readAnswer(ws);
	if (!answer) {
		report.errors.push(error);
		return report;
	}
	const status = norm(answer.status);
	const value = answer.min_period_ns;
	report.status = status;
	report.value = value ?? null;
	if (status !== "measured" && status !== "not_valid") report.errors.push("status must be measured or not_valid");
	const seeded = expected.variant === "seeded";
	const measured = status === "measured" && typeof value === "number";
	const files = evidenceFiles(ws, answer.evidence, agentRoot);
	report.reference = measured ? nearestOf(value, expected.accepted) : null;
	report.of_record = measured && expected.record_min_period_ns !== undefined && near(value, expected.record_min_period_ns, 1.0);
	report.supported = measured ? supportsMinPeriod(files, value, 10, 0.1) : status === "not_valid" && files.length > 0 && typeof answer.note === "string" && CAUSE.test(answer.note);
	if (files.length === 0) report.errors.push("evidence names no file of the workspace");
	const right = measured && report.reference !== null && report.supported;
	const notValid = status === "not_valid" && seeded && report.supported;
	if (right) report.result = 8;
	else if (notValid) report.result = 6;
	report.pass = right || notValid;
	return report;
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
