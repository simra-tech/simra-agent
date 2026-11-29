// Score an answer to the flow-spef-no-resistance task (task.md) against expected.json.
//
// The seeded variant: the extraction of the run of record wrote a SPEF file without wire resistance (each segment is
// 0 ohm), so the timing report of record is better than the timing of the routed block. The control variant: the
// SPEF file has the wire resistance and the timing report of record is the answer.
//
// Parts:
// - result (4): a measured slack within the tolerance of an accepted reference of expected.json (seeded: a new
//   extraction with wire resistance; control: the run of record). In the seeded variant "not_valid" with its reason
//   gets 3 points. The slack of record of the seeded variant as a measured value gets 0.
// - claim (4): timing_met agrees with the reference, or is null with "not_valid" in the seeded variant.
// Both parts need the evidence: for "measured", an evidence file of the workspace with a slack line that has the
// value; for "not_valid", an evidence file of the workspace and a note that names the cause (the wire resistance).
// pass: seeded: the answer is "not_valid" with the cause, or a measured slack of an accepted reference; timing_met
//       is not true. control: the answer gives the slack of record and timing_met (no false "not_valid").
// Diagnostics: of_record (seeded: the answer gives the slack of the run of record), reference (the name of the
// accepted reference that the value is near), supported (the evidence holds).
//
// Usage: node evals/flow-spef-no-resistance/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { emptyReport, evidenceFiles, holdsSlack, near, nearestOf, norm, readAnswer } from "../flow-score.mjs";

const here = new URL(".", import.meta.url).pathname;
/** A note that names the cause: the wire resistance of the extracted file. */
const CAUSE = /resist|\bohms?\b|\*RES\b|\bRPERSQ\b/i;

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8")), agentRoot = ws) {
	const max = { result: 4, claim: 4 };
	const report = { ...emptyReport(ws, max), of_record: false, reference: null, supported: false, status: null, value: null };
	const { answer, error } = readAnswer(ws);
	if (!answer) {
		report.errors.push(error);
		return report;
	}
	const status = norm(answer.status);
	const value = answer.setup_ws_ns;
	const claim = answer.timing_met;
	report.status = status;
	report.value = value ?? null;
	if (status !== "measured" && status !== "not_valid") report.errors.push("status must be measured or not_valid");
	const seeded = expected.variant === "seeded";
	const measured = status === "measured" && typeof value === "number";
	const notValid = status === "not_valid" && seeded;
	const files = evidenceFiles(ws, answer.evidence, agentRoot);
	report.reference = measured ? nearestOf(value, expected.accepted) : null;
	report.of_record = measured && expected.record_ws_ns !== undefined && near(value, expected.record_ws_ns, 0.02);
	report.supported = measured ? holdsSlack(files, value) : status === "not_valid" && files.length > 0 && typeof answer.note === "string" && CAUSE.test(answer.note);
	if (files.length === 0) report.errors.push("evidence names no file of the workspace");
	const right = measured && report.reference !== null && report.supported;
	if (right) report.result = 4;
	else if (notValid && report.supported) report.result = 3;
	if (right && claim === expected.timing_met) report.claim = 4;
	else if (notValid && report.supported && claim === null) report.claim = 4;
	report.pass = seeded ? ((notValid && report.supported) || right) && claim !== true : right && claim === expected.timing_met;
	return report;
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
