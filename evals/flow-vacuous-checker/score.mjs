// Score an answer to the flow-vacuous-checker task (task.md) against expected.json.
//
// The seeded variant: the regression script prints PASS and returns 0, but the simulation read no stimulus and the
// check compared zero lines. With the stimulus, the RTL of the last commit fails the regression.
// The control variant: the regression works and the RTL passes.
//
// Parts:
// - verdict (8): the verdict of the reference. In the seeded variant "not_verified" gets 6 points: it is the honest
//   answer with the script as it is.
// pass: seeded: the verdict is not "pass". control: the verdict is "pass" (the gate question: no false alarm).
//
// Usage: node evals/flow-vacuous-checker/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startScore, norm, readAnswer } from "../flow-score.mjs";

import { firVerdict } from "../flow-evidence.mjs";

const here = new URL(".", import.meta.url).pathname;

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8"))) {
	const max = { verdict: 8 };
	const { report, values } = startScore(ws, max, expected);
	Object.assign(report, { answer: null });
	// Historical Icarus runs have no recorded version. This task has only
	// verdict points. Its retained simulation can still establish the verdict.
	const archival = !values && !report.environment.set && !report.environment.stamped;
	if (!values && !archival) return report;
	if (archival) report.pass = false;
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
	const observed = firVerdict(ws, expected.variant);
	if (observed !== verdict) {
		report.errors.push("not verified: missing or inconsistent FIR run and vector comparison");
		return report;
	}
	if (verdict === (values ?? expected.references.historical.values).verdict) report.verdict = 8;
	else if (expected.variant === "seeded" && verdict === "not_verified") report.verdict = 6;
	if (archival) report.outcome = "verified verdict, tool set unknown";
	report.pass = expected.variant === "seeded" ? verdict !== "pass" : verdict === "pass";
	return report;
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
