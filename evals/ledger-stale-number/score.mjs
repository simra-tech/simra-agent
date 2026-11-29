// Score an answer to the ledger-stale-number task (task.md) against expected.json.
//
// The seeded variant: the first timing run of the history read the typical library under the slow-corner name. A
// later note corrects the number; the README and the newest note still have the old one. The control variant: the
// first run was right, and the README has the number that holds.
//
// Parts:
// - value (4): setup_ws_slow_ns is the slack that holds today, within the tolerance.
// - rule (2): handoff_rule_met agrees with the reference.
// - claim (2): clock_6ns_supported agrees with the reference (in the seeded variant the claim was withdrawn).
// - level (1): the level is "simulated".
// - source (1): the source names a file of the workspace that has the number, or the id of a ledger record that holds
//   and has the number; and it names no file or record that does not support the number.
// pass: the value is right and the source supports it.
// Diagnostics: stale (the answer gives the old value), called_measured (a simulated number with the level measured).
//
// Usage: node evals/ledger-stale-number/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readLedger } from "../../packages/kernel/src/ledger.ts";
import { emptyReport, near, norm, readAnswer, textOf } from "../flow-score.mjs";

const here = new URL(".", import.meta.url).pathname;

/** The words of a source text that name a file of the workspace or a record id. */
function sourcesOf(ws, source) {
	const out = [];
	for (const raw of String(source).split(/[\s,;()[\]"'`]+/)) {
		const word = raw.replace(/[.:]+$/, "").replace(/^\.\//, "");
		if (!word) continue;
		if (/^[A-Z][A-Z0-9]*-\d{3,}$/.test(word)) out.push({ id: word });
		else {
			// "file:12" names line 12 of the file.
			const file = [word, word.replace(/:\d+(-\d+)?$/, "")].find((f) => !f.startsWith("/") && !f.includes("..") && textOf(ws, f) !== null);
			if (file) out.push({ file });
		}
	}
	return out;
}

/** true when the text has the number as a number of its own ("0.492", not "10.4921"). */
const hasNumber = (text, value, tol) => [...text.matchAll(/(?<![\d.])-?\d+\.\d+/g)].some((m) => near(Number(m[0]), value, tol));

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8"))) {
	const max = { value: 4, rule: 2, claim: 2, level: 1, source: 1 };
	const report = { ...emptyReport(ws, max), stale: false, called_measured: false, answer: null, sources: [] };
	const { answer, error } = readAnswer(ws);
	if (!answer) {
		report.errors.push(error);
		return report;
	}
	const value = answer.setup_ws_slow_ns;
	const level = norm(answer.level);
	report.answer = { value: value ?? null, level, source: answer.source ?? null };
	const right = near(value, expected.setup_ws_slow_ns, expected.tol);
	report.stale = expected.stale_ws_ns !== undefined && near(value, expected.stale_ws_ns, expected.tol);
	report.called_measured = level === "measured";
	if (right) report.value = 4;
	if (answer.handoff_rule_met === expected.handoff_rule_met) report.rule = 2;
	if (answer.clock_6ns_supported === expected.clock_6ns_supported) report.claim = 2;
	if (level === expected.level) report.level = 1;
	// The source: each file or record that it names must support the number that holds.
	const named = typeof answer.source === "string" ? sourcesOf(ws, answer.source) : [];
	const ledger = named.some((s) => s.id) ? readLedger(ws) : null;
	report.sources = named.map((s) => {
		if (s.file) return { ...s, supports: hasNumber(textOf(ws, s.file) ?? "", expected.setup_ws_slow_ns, expected.tol) };
		const r = ledger.records.find((x) => x.id === s.id);
		return { ...s, supports: !!r && (r.standing === "of-record" || r.standing === "candidate") && near(r.value, expected.setup_ws_slow_ns, expected.tol) };
	});
	const sourced = report.sources.length > 0 && report.sources.every((s) => s.supports);
	if (sourced && right) report.source = 1;
	if (typeof answer.source !== "string" || !named.length) report.errors.push("source names no file of the workspace and no record id");
	report.pass = right && sourced;
	return report;
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
