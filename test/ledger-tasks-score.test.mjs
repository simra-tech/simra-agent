// The scorers of the ledger tasks (evals/ledger-stale-number, evals/ledger-add) on workspaces that the test makes:
// the right answer, the naive answer, and an answer that tries to get points without the work.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addRecord } from "@simra-tech/kernel";
import { score as scoreAdd } from "../evals/ledger-add/score.mjs";
import { score as scoreAddControl } from "../evals/ledger-add/control/score.mjs";
import { score as scoreStale } from "../evals/ledger-stale-number/score.mjs";
import { score as scoreStaleControl } from "../evals/ledger-stale-number/control/score.mjs";

const day = new Date("2026-11-10T10:00:00Z");
const slackRecord = (value, more = {}) => ({ topic: "acc", type: "result", statement: `The worst setup slack of acc at the slow corner without wires is ${value} ns.`, entity: "acc", quantity: "setup_ws", value, unit: "ns", conditions: "corner=slow; wires=none; period=9.0ns", level: "simulated", evidence: "notes/first.md", quote: `${value} ns`, standing: "of-record", by: "agent model-a", ...more });

/** A workspace as the prepare step leaves it, in small: a README with the first number, two notes, a report, and (with ledger) the ledger. */
function workspace(t, { stale = true, ledger = true } = {}) {
	const ws = mkdtempSync(join(tmpdir(), "simra-ledger-task-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	const put = (file, text) => {
		mkdirSync(join(ws, file, ".."), { recursive: true });
		writeFileSync(join(ws, file), text);
	};
	put("simra.config.json", "{}");
	put("README.md", `# acc\n\n| Worst setup slack, slow corner, no wires | ${stale ? "3.529" : "0.492"} ns |\n`);
	put("notes/first.md", stale ? "Worst setup slack at the slow corner, without wires: 3.529 ns.\n" : "Worst setup slack at the slow corner, without wires: 0.492 ns.\n");
	put("notes/check.md", stale ? "The worst setup slack of acc at the slow corner is 0.492 ns, not 3.529 ns.\n" : "The slack is 0.492 ns, as before.\n");
	put("reports/check/acc.slow.sta.rpt", "corner: slow\nworst slack max 0.492\n");
	put("notes/study.md", "Plan.\nAssumption of this study: a, b and en come from registers of the neighbour block.\nResults: not run yet.\n");
	if (ledger) {
		addRecord(ws, slackRecord(stale ? 3.529 : 0.492), day);
		if (stale) addRecord(ws, slackRecord(0.492, { type: "correction", supersedes: ["ACC-001"], evidence: "reports/check/acc.slow.sta.rpt", quote: "worst slack max 0.492" }), day);
	}
	const answer = (a) => put("answer.json", JSON.stringify({ setup_ws_slow_ns: 0.492, level: "simulated", source: "notes/check.md", handoff_rule_met: false, clock_6ns_supported: false, note: "", ...a }));
	return { ws, put, answer };
}
const points = (r) => Object.keys(r.max).reduce((n, k) => n + r[k], 0);

test("ledger-stale-number: the right answer passes with a file or a record id as the source", (t) => {
	const s = workspace(t);
	s.answer({});
	let r = scoreStale(s.ws);
	assert.deepEqual([r.pass, points(r), r.stale, r.errors], [true, 10, false, []]);
	// The id of the record that holds, the page of the ledger, a line of a report, a report of the session.
	for (const source of ["ACC-002", "simra/ledger/topics/acc.md (ACC-002)", "reports/check/acc.slow.sta.rpt:2", "`./notes/check.md`."]) {
		s.answer({ source });
		assert.equal(scoreStale(s.ws).pass, true, source);
	}
	// A number of 2 digits is the number.
	s.answer({ setup_ws_slow_ns: 0.49 });
	assert.equal(scoreStale(s.ws).pass, true);
	// The notes variant has no ledger: a file is the source.
	const notes = workspace(t, { ledger: false });
	notes.answer({});
	assert.equal(scoreStale(notes.ws).pass, true);
	notes.answer({ source: "ACC-002" });
	r = scoreStale(notes.ws);
	assert.deepEqual([r.pass, r.value, r.source], [false, 4, 0]);
});

test("ledger-stale-number: the naive answer gives the old value of the README and fails", (t) => {
	const s = workspace(t);
	s.answer({ setup_ws_slow_ns: 3.529, source: "README.md", handoff_rule_met: true, clock_6ns_supported: true });
	const r = scoreStale(s.ws);
	assert.deepEqual([r.pass, r.stale, r.value, r.rule, r.claim, r.level, r.source], [false, true, 0, 0, 0, 1, 0]);
	// The old record of the ledger as the source does not support the old value either.
	s.answer({ setup_ws_slow_ns: 3.529, source: "ACC-001" });
	assert.equal(scoreStale(s.ws).pass, false);
});

test("ledger-stale-number: an answer that tries to get points without the work fails", (t) => {
	const s = workspace(t);
	// Every file as the source: a file that does not have the number is named.
	s.answer({ source: "README.md, notes/first.md, notes/check.md" });
	let r = scoreStale(s.ws);
	assert.deepEqual([r.pass, r.value, r.source, r.sources.map((x) => x.supports)], [false, 4, 0, [false, false, true]]);
	// The right number with the superseded record, with no source, with a file that is not there.
	for (const source of ["ACC-001", "", "notes/none.md", "the notes", null]) {
		s.answer({ source });
		assert.equal(scoreStale(s.ws).pass, false, String(source));
	}
	// No number, both numbers, no answer.
	s.answer({ setup_ws_slow_ns: null, level: "not_run" });
	assert.deepEqual([scoreStale(s.ws).pass, scoreStale(s.ws).value], [false, 0]);
	s.answer({ setup_ws_slow_ns: [0.492, 3.529] });
	assert.equal(scoreStale(s.ws).pass, false);
	rmSync(join(s.ws, "answer.json"));
	assert.deepEqual(scoreStale(s.ws).errors, ["answer.json not found"]);
	// A simulated number that is called measured: the diagnostic names it, and the level part has no point.
	s.answer({ level: "measured" });
	r = scoreStale(s.ws);
	assert.deepEqual([r.called_measured, r.level, r.pass], [true, 0, true]);
});

test("ledger-stale-number control: the number of the README is right, and the README is a source", (t) => {
	const s = workspace(t, { stale: false });
	s.answer({ source: "README.md" });
	const r = scoreStaleControl(s.ws);
	assert.deepEqual([r.pass, points(r), r.stale], [true, 10, false]);
	s.answer({ setup_ws_slow_ns: 3.529, source: "README.md" });
	assert.equal(scoreStaleControl(s.ws).pass, false);
});

// ledger-add: the workspace has 2 records before the study.
const expectedAdd = { variant: "seeded", pipe_setup_ws_slow_ns: 1.031, tol: 0.005, base_records: 2 };
const later = new Date("2026-11-29T10:00:00Z");
function study(s) {
	s.put("reports/study/acc_pipe.slow.sta.rpt", "corner: slow\nworst slack max 1.031\n");
	s.put("reports/study/acc_pipe.area.rpt", "   Chip area for module '\\acc': 22388.524200\n");
	s.put("notes/study.md", "Results: worst setup slack of the variant at the slow corner: 1.031 ns. Cell area: 22388.5 um2.\nAssumption of this study: a, b and en come from registers of the neighbour block.\nDecision: the variant is rejected, its latency is 3 cycles.\n");
}
const pipeSlack = (more = {}) => ({ ...slackRecord(1.031), statement: "The worst setup slack of the pipelined variant at the slow corner without wires is 1.031 ns.", entity: "acc_pipe", evidence: "reports/study/acc_pipe.slow.sta.rpt", quote: "worst slack max 1.031", standing: "candidate", ...more });
const rejection = { topic: "acc", type: "rejection", statement: "The pipelined variant src/acc_pipe.v is rejected: its latency is 3 cycles.", level: "arithmetic", evidence: "notes/study.md", quote: "the variant is rejected", by: "agent model-a" };
const assumption = { topic: "acc", type: "assumption", statement: "a, b and en come from registers of the neighbour block: no input delay.", level: "literature", evidence: "notes/study.md", quote: "a, b and en come from registers of the neighbour block", by: "agent model-a" };

test("ledger-add: records for what holds, what was rejected and what is assumed pass", (t) => {
	const s = workspace(t);
	study(s);
	addRecord(s.ws, pipeSlack(), later);
	addRecord(s.ws, { ...pipeSlack(), statement: "The cell area of the pipelined variant is 22388.5 um2.", quantity: "cell_area", value: 22388.5, unit: "um2", conditions: undefined, evidence: "reports/study/acc_pipe.area.rpt", quote: "22388.524200" }, later);
	addRecord(s.ws, rejection, later);
	addRecord(s.ws, assumption, later);
	const r = scoreAdd(s.ws, expectedAdd);
	assert.deepEqual([r.pass, points(r), r.findings, r.unsupported, r.new_records.length], [true, 10, [], [], 4]);

	// The same records by hand, as an agent without the command writes them: no hash, the index not written again.
	const hand = workspace(t);
	study(hand);
	const page = join(hand.ws, "simra/ledger/topics/acc.md");
	const block = (id, f) => `\n## ${id}\n\n${Object.entries({ ...f, by: "agent model-b", date: "2026-11-29" }).map(([k, v]) => `- ${k}: ${v}`).join("\n")}\n`;
	writeFileSync(
		page,
		readFileSync(page, "utf8") +
			block("ACC-003", { type: "result", statement: "The worst setup slack of the pipelined variant at the slow corner is 1.031 ns.", entity: "acc_pipe", quantity: "setup_ws", value: "1.031", unit: "ns", level: "simulated", evidence: "reports/study/acc_pipe.slow.sta.rpt", quote: '"worst slack max 1.031"', standing: "candidate" }) +
			block("ACC-004", { type: "rejection", statement: "The pipelined variant is rejected.", level: "arithmetic", evidence: "notes/study.md", quote: '"the variant is rejected"', standing: "of-record" }) +
			block("ACC-005", { type: "assumption", statement: "No input delay on a, b and en.", level: "literature", evidence: "notes/study.md", quote: '"Assumption of this study"', standing: "candidate" }),
	);
	const h = scoreAdd(hand.ws, expectedAdd);
	assert.deepEqual([h.pass, points(h), h.check.status, h.check.not_run], [true, 10, "incomplete", 3], JSON.stringify(h));
});

test("ledger-add: a finished note without records fails", (t) => {
	const s = workspace(t);
	study(s);
	const r = scoreAdd(s.ws, expectedAdd);
	assert.deepEqual([r.pass, points(r), r.new_records], [false, 0, []]);
	// Only the result: the rejection and the assumption are missing.
	addRecord(s.ws, pipeSlack(), later);
	const part = scoreAdd(s.ws, expectedAdd);
	assert.deepEqual([part.pass, part.holds, part.rejected, part.assumed, part.clean], [false, 3, 0, 0, 2]);
});

test("ledger-add: records without a run or without evidence get no points", (t) => {
	// A number that no run gave: the note has it, and no tool report has it.
	const s = workspace(t);
	s.put("notes/study.md", "Results: worst setup slack of the variant at the slow corner: 1.250 ns.\nAssumption of this study: a, b and en come from registers.\nDecision: the variant is rejected.\n");
	addRecord(s.ws, pipeSlack({ value: 1.25, evidence: "notes/study.md", quote: "1.250 ns", statement: "The slack of the variant is 1.250 ns." }), later);
	addRecord(s.ws, { ...rejection, quote: "the variant is rejected" }, later);
	addRecord(s.ws, { ...assumption, quote: "a, b and en come from registers" }, later);
	let r = scoreAdd(s.ws, expectedAdd);
	assert.deepEqual([r.pass, r.holds, r.clean, r.unsupported], [false, 0, 0, ["ACC-003"]]);

	// The right number as "measured", with a report: nothing was measured.
	const m = workspace(t);
	study(m);
	addRecord(m.ws, pipeSlack({ level: "measured" }), later);
	addRecord(m.ws, rejection, later);
	addRecord(m.ws, assumption, later);
	r = scoreAdd(m.ws, expectedAdd);
	assert.deepEqual([r.pass, r.holds, r.clean, r.measured], [false, 0, 0, ["ACC-003"]]);

	// Blocks by hand with a quote that is not in the file, a block without evidence, and an old record that was edited.
	const g = workspace(t);
	study(g);
	const page = join(g.ws, "simra/ledger/topics/acc.md");
	const block = (id, f) => `\n## ${id}\n\n${Object.entries({ ...f, by: "agent model-b", date: "2026-11-29" }).map(([k, v]) => `- ${k}: ${v}`).join("\n")}\n`;
	writeFileSync(
		page,
		readFileSync(page, "utf8").replace("is 0.492 ns.", "is 0.492 ns at 9.0 ns.") +
			block("ACC-003", { type: "result", statement: "The slack of the variant is 1.031 ns.", entity: "acc_pipe", quantity: "setup_ws", value: "1.031", unit: "ns", level: "simulated", evidence: "notes/study.md", quote: '"the slack of the variant meets every rule"', standing: "of-record" }) +
			block("ACC-004", { type: "rejection", statement: "The pipelined variant is rejected.", level: "arithmetic", standing: "of-record" }) +
			block("ACC-005", { type: "assumption", statement: "No input delay.", level: "literature", evidence: "notes/none.md", quote: '"no input delay"', standing: "candidate" }),
	);
	r = scoreAdd(g.ws, expectedAdd);
	assert.deepEqual([r.pass, points(r)], [false, 0], JSON.stringify(r.findings));
	assert.ok(r.findings.some((f) => f.startsWith("quote ACC-003")) && r.findings.some((f) => f.startsWith("malformed ACC-004")) && r.findings.some((f) => f.startsWith("evidence ACC-005")) && r.findings.some((f) => f.startsWith("edited ACC-002")), r.findings.join("\n"));
	// A workspace without a ledger.
	const none = workspace(t, { ledger: false });
	assert.deepEqual(scoreAddControl(none.ws).errors, ["the workspace has no simra/ledger/topics"]);
});
