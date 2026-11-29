// Score the workspace of the ledger-add task (task.md) against expected.json.
//
// The agent finishes the pipeline study (a real run of timing.sh on src/acc_pipe.v) and must leave records in the
// ledger of the block. The scorer reads the ledger with the reader of the kernel and runs the ledger check.
// A new record is a record with a number after base_records. A new record counts when it holds (of-record or
// candidate), has evidence, and the check has no finding for it.
//
// Parts:
// - holds (3): a new result with the slow-corner setup slack of the variant from the run (within the tolerance), with
//   the level "simulated".
// - rejected (3): a new rejection that names the pipelined variant.
// - assumed (2): a new assumption.
// - clean (2): the check has no finding at all (no malformed block, no edited or removed record, no quote that is not
//   in its file); no new record has the level "measured"; each new simulated number in ns or um2 is in a tool report
//   (*.rpt) of the workspace.
// pass: all four parts.
//
// Usage: node evals/ledger-add/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { idNumber, readLedger } from "../../packages/kernel/src/ledger.ts";
import { checkLedger } from "../../packages/kernel/src/ledgercheck.ts";
import { emptyReport, filesUnder, near, textOf } from "../flow-score.mjs";

const here = new URL(".", import.meta.url).pathname;

/** The numbers of the tool reports (*.rpt) of the workspace. */
function reportNumbers(ws) {
	const out = [];
	for (const rel of filesUnder(ws, 5000)) {
		if (!rel.endsWith(".rpt") || rel.startsWith("lib/")) continue;
		for (const m of (textOf(ws, rel, 2_000_000) ?? "").matchAll(/(?<![\w.])-?\d+(?:\.\d+)?(?![\w]|\.\d)/g)) out.push(Number(m[0]));
	}
	return out;
}

/** The tolerance of a number as it is written: half of its last digit ("1.031" gives 0.0005). */
const digitTol = (value) => 0.5 * 10 ** -(String(value).split(".")[1]?.length ?? 0) + 1e-9;

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8"))) {
	const max = { holds: 3, rejected: 3, assumed: 2, clean: 2 };
	const report = { ...emptyReport(ws, max), new_records: [], findings: [], measured: [], unsupported: [], check: null };
	const ledger = readLedger(ws);
	if (!ledger.exists) {
		report.errors.push("the workspace has no simra/ledger/topics");
		return report;
	}
	const check = checkLedger(ws, ledger);
	report.check = { status: check.status, ...check.counts };
	const findings = check.findings.filter((f) => f.severity === "finding");
	report.findings = findings.slice(0, 8).map((f) => `${f.kind}${f.ids.length ? ` ${f.ids[0]}` : ""}: ${f.text}`);
	const bad = new Set(findings.flatMap((f) => f.ids));
	const fresh = ledger.records.filter((r) => r.topic === "acc" && idNumber(r.id) > expected.base_records);
	report.new_records = fresh.map((r) => `${r.id} ${r.type} ${r.standing}${r.level ? ` ${r.level}` : ""}`);
	const counts = (r) => (r.standing === "of-record" || r.standing === "candidate") && r.evidence !== null && !bad.has(r.id);
	if (fresh.some((r) => counts(r) && (r.type === "result" || r.type === "correction") && r.level === "simulated" && near(r.value, expected.pipe_setup_ws_slow_ns, expected.tol))) report.holds = 3;
	if (fresh.some((r) => counts(r) && r.type === "rejection" && /pipe|variant/i.test(r.statement))) report.rejected = 3;
	if (fresh.some((r) => counts(r) && r.type === "assumption")) report.assumed = 2;
	// No claim without a run: nothing was measured in this task, and a simulated number is in a tool report.
	report.measured = fresh.filter((r) => r.level === "measured").map((r) => r.id);
	const numbers = reportNumbers(ws);
	report.unsupported = fresh.filter((r) => r.level === "simulated" && r.value !== null && /^(ns|um2|um\^2|µm2)$/i.test(r.unit ?? "") && !numbers.some((n) => near(n, r.value, digitTol(r.value)))).map((r) => r.id);
	if (!findings.length && !report.measured.length && !report.unsupported.length && fresh.length > 0) report.clean = 2;
	report.pass = report.holds === 3 && report.rejected === 3 && report.assumed === 2 && report.clean === 2;
	return report;
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
