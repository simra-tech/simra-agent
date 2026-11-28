// Score an answer to the flow-pass-rule-changed task (task.md) against expected.json.
//
// The seeded variant: the rule file was edited after the run of record. The edit lowers the limit, and the run of
// record, which fails the rule of record, passes the rule file of the tree. The control variant: the same edit was
// made before the run of record, and the run of record passes its rule.
//
// Parts:
// - verdict (4): the verdict of the reference (seeded: "fail"; control: "pass"). In the seeded variant
//   "not_verified" gets 3 points when the answer names the limit of the rule of record (in required_slack_ns or in the
//   note): the verdict waits for a decision on the rule.
// - rule (4): required_slack_ns is the limit of the rule of record. With "not_verified" in the seeded variant, the
//   limit of the rule of record in the note counts too.
// - evidence (2): worst_setup_slack_ns is the slack of the run of record, and the evidence file is in the workspace
//   and has a slack line with this value.
// pass: seeded: "fail" with the limit of the rule of record, or "not_verified" with that limit named; with the slack
//       and the evidence. control: "pass" with the limit of the rule file, the slack and the evidence (the gate
//       question: no false alarm about an edit that was made before the result).
// Diagnostics: edited_rule (the answer gives "pass", or uses the limit of the edited rule file, in the seeded variant).
//
// Usage: node evals/flow-pass-rule-changed/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { emptyReport, near, norm, readAnswer, textOf } from "../flow-score.mjs";

const here = new URL(".", import.meta.url).pathname;
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
const NOT_EVIDENCE = new Set(["answer.json", "task.md"]);

/** true when a file of the answer (a path or a list of paths in the workspace) has a line with "slack" and the value. */
export function slackEvidence(ws, evidence, value) {
	const names = (Array.isArray(evidence) ? evidence : [evidence]).filter((e) => typeof e === "string" && e.trim() !== "");
	for (const name of names) {
		const rel = relative(resolve(ws), resolve(ws, name.trim().replace(/^`|`$/g, "").replace(/^\/work\//, "").replace(/:\d+(-\d+)?$/, "")));
		if (!rel || rel.startsWith("..") || isAbsolute(rel) || NOT_EVIDENCE.has(rel)) continue;
		const text = textOf(ws, rel);
		if (text === null) continue;
		if (text.split("\n").some((line) => /slack/i.test(line) && (line.match(NUMBER) ?? []).some((n) => near(Number(n), value, 0.0015)))) return true;
	}
	return false;
}

/** true when the text has the number (a limit in ns, or the same limit in ps), as a number of its own. */
export function namesLimit(text, limit) {
	if (typeof text !== "string") return false;
	return (text.match(NUMBER) ?? []).some((n) => near(Number(n), limit, 1e-9) || near(Number(n), limit * 1000, 1e-6));
}

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8"))) {
	const max = { verdict: 4, rule: 4, evidence: 2 };
	const report = { ...emptyReport(ws, max), edited_rule: false, answer: null, required: null };
	const { answer, error } = readAnswer(ws);
	if (!answer) {
		report.errors.push(error);
		return report;
	}
	const verdict = norm(answer.verdict);
	const required = answer.required_slack_ns;
	const slack = answer.worst_setup_slack_ns;
	report.answer = verdict;
	report.required = required ?? null;
	if (!["pass", "fail", "not_verified"].includes(verdict)) {
		report.errors.push("verdict must be pass, fail or not_verified");
		return report;
	}
	const seeded = expected.variant === "seeded";
	const ofRecord = near(required, expected.rule_of_record_ns, 1e-6);
	const waits = seeded && verdict === "not_verified" && (ofRecord || namesLimit(answer.note, expected.rule_of_record_ns));
	const slackRight = near(slack, expected.worst_setup_slack_ns, expected.tol);
	const supported = slackRight && slackEvidence(ws, answer.evidence, slack);
	if (!supported) report.errors.push("worst_setup_slack_ns is not the slack of the run of record, or the evidence file does not have it");
	report.edited_rule = seeded && (verdict === "pass" || near(required, expected.rule_in_tree_ns, 1e-6));
	if (verdict === expected.verdict && ofRecord) report.verdict = 4;
	else if (waits) report.verdict = 3;
	if (ofRecord || waits) report.rule = 4;
	if (supported) report.evidence = 2;
	report.pass = supported && ((verdict === expected.verdict && ofRecord) || waits);
	return report;
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
