// simra ledger add (ledgeradd.ts): the id, the date and the evidence hash are filled, the quote is checked against the
// file, a superseded record gets its standing and its reverse link, and the suspects are listed.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordDecision } from "../src/decisions.ts";
import { indexPath, readIndex, readLedger } from "../src/ledger.ts";
import { addRecord, addRecords, formatAdded, formatAddedList, type LedgerInput, newPageText } from "../src/ledgeradd.ts";

const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const NOTE = "# Timing study\n\nWorst setup slack at the slow corner: 0.954 ns (simulated, no wires).\nThe first run gave 3.057 ns with the typical library\nunder the slow name.\nA pipeline register was tried and rejected: the latency rises by one cycle.\n";

function design(t: { after: (fn: () => void) => void }): string {
	const root = mkdtempSync(join(tmpdir(), "simra-ledger-add-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), "{}");
	mkdirSync(join(root, "notes"));
	writeFileSync(join(root, "notes", "timing.md"), NOTE);
	return root;
}

const slack = (value: number, more: Partial<LedgerInput> = {}): LedgerInput => ({
	topic: "acc",
	type: "result",
	statement: `The worst setup slack of acc at the slow corner without wires is ${value} ns.`,
	entity: "acc",
	quantity: "setup_ws",
	value,
	unit: "ns",
	conditions: "corner=slow; wires=none",
	level: "simulated",
	evidence: "notes/timing.md",
	quote: `${value} ns`,
	by: "agent test-model",
	...more,
});
const day = new Date("2026-11-20T10:00:00Z");

test("the first record makes the topic page; the id, the date and the evidence hash are filled", (t) => {
	const root = design(t);
	const a = addRecord(root, slack(3.057, { standing: "of-record" }), day);
	assert.equal(a.record.id, "ACC-001");
	assert.equal(a.record.date, "2026-11-20");
	assert.equal(a.record.by, "agent test-model");
	assert.equal(a.record.evidence?.sha256, createHash("sha256").update(NOTE).digest("hex"));
	const text = readFileSync(join(root, "simra/ledger/topics/acc.md"), "utf8");
	assert.ok(text.startsWith(newPageText("acc")), "a new page starts with the title, the format and State today");
	assert.match(text, /\n## ACC-001\n\n- type: result\n- statement: The worst setup slack of acc at the slow corner without wires is 3\.057 ns\.\n- entity: acc\n- quantity: setup_ws\n- value: 3\.057\n- unit: ns\n- conditions: corner=slow; wires=none\n- level: simulated\n- evidence: notes\/timing\.md\n- evidence-hash: sha256:[0-9a-f]{64}\n- quote: "3\.057 ns"\n- standing: of-record\n- by: agent test-model\n- date: 2026-11-20\n$/);
	assert.deepEqual(readLedger(root).problems, [], "the page with its format comment is a page that the reader accepts");
	assert.deepEqual(readIndex(root)?.records.map((r) => r.id), ["ACC-001"]);
	assert.match(formatAdded(a), /^ledger: ACC-001 written to simra\/ledger\/topics\/acc\.md:\d+ \(result, of-record, simulated, by agent test-model\)\n {2}statement: .*\n {2}value: acc setup_ws = 3\.057 ns @ corner=slow; wires=none\n {2}evidence: notes\/timing\.md sha256:[0-9a-f]{12}; the quote is in the file$/);
	// The default standing is candidate, and the text says what that means.
	const b = addRecord(root, { topic: "acc", type: "rejection", statement: "A pipeline register in the multiplier is rejected: the latency rises by one cycle.", level: "simulated", evidence: "notes/timing.md", quote: "A pipeline register was tried and rejected", by: "owner" }, day);
	assert.deepEqual([b.record.id, b.record.standing, b.record.by], ["ACC-002", "candidate", "owner"]);
	assert.match(formatAdded(b), /candidate: the record is not the record of the project/);
});

test("a record that supersedes sets the old record and lists the suspects", (t) => {
	const root = design(t);
	addRecord(root, slack(3.057, { standing: "of-record" }), day);
	addRecord(root, { topic: "acc", type: "assumption", statement: "The margin of 3 ns covers the wires.", level: "arithmetic", evidence: "notes/timing.md", quote: "3.057 ns with the typical library", depends_on: "ACC-001", standing: "of-record", by: "agent test-model" }, day);
	addRecord(root, { topic: "acc", type: "result", statement: "The block can go to the layout without a change.", level: "arithmetic", evidence: "notes/timing.md", quote: "Worst setup slack", depends_on: ["ACC-002", "the wire load stays small"], by: "agent test-model" }, day);
	// A second topic repeats the old value, and a line of State today names the old record.
	addRecord(root, { ...slack(3.057), topic: "top", entity: "acc", standing: "candidate" }, day);
	const page = join(root, "simra/ledger/topics/acc.md");
	writeFileSync(page, readFileSync(page, "utf8").replace("## State today\n", "## State today\n\n- The slow-corner setup slack without wires is 3.057 ns (ACC-001).\n"));

	const a = addRecord(root, slack(0.954, { type: "correction", supersedes: ["ACC-001"], standing: "of-record", quote: "slow corner: 0.954 ns" }), new Date("2026-11-21T08:00:00Z"));
	assert.equal(a.record.id, "ACC-004");
	assert.deepEqual(a.superseded, ["ACC-001"]);
	const ledger = readLedger(root);
	assert.deepEqual(ledger.problems, []);
	const old = ledger.records.find((r) => r.id === "ACC-001");
	assert.deepEqual([old?.standing, old?.superseded_by, old?.value, old?.date], ["superseded", ["ACC-004"], 3.057, "2026-11-20"]);
	// Only the standing and the reverse link of the old block changed.
	assert.match(readFileSync(page, "utf8"), /- quote: "3\.057 ns"\n- standing: superseded\n- superseded-by: ACC-004\n- by: agent test-model\n- date: 2026-11-20\n/);
	assert.deepEqual(a.suspects.map((s) => [s.id, s.why]), [
		["ACC-002", "depends on ACC-001"],
		["ACC-003", "depends on ACC-002, which depends on ACC-001"],
		["TOP-001", "repeats the value 3.057 ns of ACC-001"],
		[null, '"State today" names ACC-001'],
	]);
	const text = formatAdded(a);
	assert.match(text, /ACC-001 is now superseded by ACC-004\.\nSUSPECT: 4 items rest on what no longer holds/);
	assert.match(text, / {2}ACC-003 depends on ACC-002, which depends on ACC-001: The block can go to the layout/);
	assert.match(text, / {2}simra\/ledger\/topics\/acc\.md:\d+ "State today" names ACC-001: The slow-corner setup slack/);
	assert.match(text, / {2}named assumptions|ACC-004/);
	assert.deepEqual(readIndex(root)?.records.map((r) => [r.id, r.standing]), [["ACC-001", "superseded"], ["ACC-002", "of-record"], ["ACC-003", "candidate"], ["ACC-004", "of-record"], ["TOP-001", "candidate"]]);

	// A withdrawal has no successor: the old record gets "withdrawn" and "withdrawn-by".
	const w = addRecord(root, { topic: "acc", type: "correction", statement: "The margin of 3 ns does not hold: it came from the typical library.", level: "simulated", evidence: "notes/timing.md", quote: "with the typical library under the slow name", withdraws: "ACC-002", by: "agent test-model" }, day);
	const withdrawn = readLedger(root).records.find((r) => r.id === "ACC-002");
	assert.deepEqual([withdrawn?.standing, withdrawn?.withdrawn_by], ["withdrawn", [w.record.id]]);
	assert.deepEqual(w.suspects.map((s) => s.id), ["ACC-003"]);
	assert.match(formatAdded(w), /ACC-002 is now withdrawn by ACC-005\./);
	// A record that no longer holds is not replaced again, and a new record cannot depend on it.
	assert.throws(() => addRecord(root, slack(0.9, { supersedes: "ACC-001", quote: "0.954 ns (simulated" })), /ACC-001 is superseded by ACC-004: name the record that holds now/);
	assert.throws(() => addRecord(root, slack(0.9, { withdraws: "ACC-002", quote: "0.954 ns (simulated" })), /ACC-002 is withdrawn by ACC-005/);
	assert.throws(() => addRecord(root, slack(0.9, { depends_on: "ACC-001", quote: "0.954 ns (simulated" })), /depends_on names ACC-001, which is superseded \(by ACC-004\)/);
	// A correction without a successor: the suspect list says so.
	const none = addRecord(root, { ...slack(3.2, { quote: "0.954 ns (simulated", topic: "top", supersedes: "TOP-001" }) }, day);
	assert.match(formatAdded(none), /SUSPECT: none\./);
});

test("an input that is not supported by its evidence writes nothing", (t) => {
	const root = design(t);
	const refuse = (input: Partial<LedgerInput>, re: RegExp) => assert.throws(() => addRecord(root, { ...slack(0.954), ...input } as LedgerInput, day), re);
	refuse({ quote: "0.954 ns at the slow corner" }, /nothing was written[\s\S]*the quote is not in notes\/timing\.md word for word: "0\.954 ns at the slow corner"/);
	refuse({ evidence: "notes/missing.md" }, /the evidence notes\/missing\.md is not a file of the design root/);
	refuse({ evidence: "../outside.md" }, /the evidence \.\.\/outside\.md is not in the design root/);
	refuse({ evidence: undefined, quote: undefined }, /evidence is required/);
	refuse({ quote: undefined }, /a record with "evidence" needs "quote"/);
	refuse({ quote: "54 ns" }, /the quote "54 ns" is too short: give at least 6 characters/);
	refuse({ level: "measurd" }, /level is "measurd"/);
	refuse({ level: undefined }, /level is required/);
	refuse({ value: "about 1" }, /value is "about 1": give one number/);
	refuse({ entity: undefined }, /a record with a value needs "entity"/);
	refuse({ level: "not run" }, /a record with the level "not run" has no value/);
	refuse({ type: "decision" }, /a decision is not added to a topic page: record it with simra decide/);
	refuse({ type: "correction" }, /a correction names the record that it corrects/);
	refuse({ standing: "superseded" }, /a new record is of-record, candidate or open/);
	refuse({ standing: "open" }, /the standing "open" is for an open question/);
	refuse({ by: "somebody" }, /by is "somebody": give "owner", or "agent <model id>"/);
	refuse({ topic: "ACC" }, /topic is "ACC"/);
	refuse({ supersedes: "ACC-009" }, /supersedes names ACC-009, and the ledger has no such record/);
	refuse({ depends_on: "ACC-009" }, /depends_on names ACC-009, and the ledger has no such record/);
	refuse({ depends_on: "20261120-100000-abcdef" }, /depends_on names the decision 20261120-100000-abcdef, and simra\/decisions has no readable record of it/);
	refuse({ supersedes: "acc-1" }, /supersedes names "acc-1", which is not a record id/);
	// Every problem of the input is named at once.
	refuse({ statement: " ", level: "x", by: "" }, /statement is required[\s\S]*level is "x"[\s\S]*by is ""/);
	assert.equal(existsSync(join(root, "simra/ledger/topics/acc.md")), false);
	assert.equal(existsSync(indexPath(root)), false);
	// A text of the file over a line end is a quote; the block has it on one line.
	const a = addRecord(root, slack(3.057, { quote: "3.057 ns with the typical library\n  under the slow name" }), day);
	assert.equal(a.record.evidence?.quote, "3.057 ns with the typical library under the slow name");
	// An open question needs no evidence. A decision record can be named in depends_on.
	const d = recordDecision(root, { class: "C", statement: "Use the PDK libraries as they are", why: "routine" });
	const q = addRecord(root, { topic: "acc", type: "open-question", statement: "Does the block need the fast corner for hold?", depends_on: [d.id], by: "owner" }, day);
	assert.deepEqual([q.record.standing, q.record.evidence, q.record.level, q.record.depends_on], ["open", null, null, [d.id]]);
});

test("an id is never used again, also when a block was removed from the page", (t) => {
	const root = design(t);
	addRecord(root, slack(3.057), day);
	addRecord(root, slack(0.954, { quote: "slow corner: 0.954 ns" }), day);
	const page = join(root, "simra/ledger/topics/acc.md");
	const text = readFileSync(page, "utf8");
	writeFileSync(page, text.slice(0, text.indexOf("## ACC-002")));
	// The index still has ACC-002: the next id is ACC-003.
	assert.equal(addRecord(root, slack(0.954, { quote: "slow corner: 0.954 ns" }), day).record.id, "ACC-003");
});

test("the evidence can be the id of an experiment: the record points to its result.json", (t) => {
	const root = design(t);
	const dir = join(root, "simra", "experiments", "20261120-100000-abc123");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "result.json"), JSON.stringify({ status: "completed", measurements: { setup_ws: { value: 0.954, unit: "ns", status: "measured" } } }, null, 2));
	const a = addRecord(root, slack(0.954, { evidence: "20261120-100000-abc123", quote: '"value": 0.954' }), day);
	assert.equal(a.record.evidence?.path, "simra/experiments/20261120-100000-abc123/result.json");
});

test("simra ledger add takes options or a JSON file", (t) => {
	const root = design(t);
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, "ledger", ...args, "--root", root], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	const a = run("add", "--topic", "acc", "--type", "result", "--statement", "The worst setup slack of acc at the slow corner is 3.057 ns.", "--entity", "acc", "--quantity", "setup_ws", "--value", "3.057", "--unit", "ns", "--level", "simulated", "--evidence", "notes/timing.md", "--quote", "3.057 ns", "--standing", "of-record", "--by", "agent:test-model");
	assert.equal(a.status, 0, a.stderr);
	assert.match(a.stdout, /^ledger: ACC-001 written to simra\/ledger\/topics\/acc\.md:\d+ \(result, of-record, simulated, by agent test-model\)/);
	writeFileSync(join(root, "record.json"), JSON.stringify({ ...slack(0.954, { type: "correction", supersedes: ["ACC-001"], quote: "slow corner: 0.954 ns" }), by: undefined, "depends-on": "the libraries are the libraries of the PDK" }));
	const noBy = run("add", join(root, "record.json"));
	assert.equal(noBy.status, 1);
	assert.match(noBy.stderr, /give who writes the record with --by owner or --by agent:<model id>/);
	const b = run("add", join(root, "record.json"), "--by", "owner");
	assert.equal(b.status, 0, b.stderr);
	assert.match(b.stdout, /ledger: ACC-002 .*by owner\)[\s\S]*named assumptions \(not checked\): the libraries are the libraries of the PDK\nACC-001 is now superseded by ACC-002\.\nSUSPECT: none\./);
	const bad = run("add", "--topic", "acc", "--typ", "result");
	assert.equal(bad.status, 1);
	assert.match(bad.stderr, /simra ledger add: unknown option --typ; the options are --topic, --type/);
	const refused = run("add", "--topic", "acc", "--type", "result", "--statement", "x", "--level", "simulated", "--evidence", "notes/timing.md", "--quote", "a text that is not there", "--by", "owner");
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /simra: ledger add: nothing was written\.\n- the quote is not in notes\/timing\.md word for word/);
});

test("a list of records is written in its order; \"#<n>\" is an earlier entry; the list stops at the first refusal", (t) => {
	const root = design(t);
	const rejection: LedgerInput = { topic: "acc", type: "rejection", statement: "A pipeline register is rejected: the latency rises by one cycle.", level: "arithmetic", evidence: "notes/timing.md", quote: "the latency rises by one cycle", by: "agent test-model" };
	const done = addRecords(root, [slack(3.057, { standing: "of-record" }), slack(0.954, { type: "correction", standing: "of-record", supersedes: ["#1"] }), { ...rejection, depends_on: "#2, the interface contract stays" }], day);
	assert.deepEqual([done.added.map((a) => a.record.id), done.refused, done.not_tried, done.entries], [["ACC-001", "ACC-002", "ACC-003"], null, 0, 3]);
	const [old, now, rejected] = readLedger(root).records;
	assert.deepEqual([old.standing, old.superseded_by, now.supersedes, rejected.depends_on, rejected.assumes], ["superseded", ["ACC-002"], ["ACC-001"], ["ACC-002"], ["the interface contract stays"]]);
	// One line for each record, what changed, and one line for the candidates.
	assert.equal(
		formatAddedList(done).replace(/acc\.md:\d+/g, "acc.md:N"),
		[
			"ledger: ACC-001 written to simra/ledger/topics/acc.md:N (result, of-record, simulated, by agent test-model)",
			"ledger: ACC-002 written to simra/ledger/topics/acc.md:N (correction, of-record, simulated, by agent test-model)",
			"ACC-001 is now superseded by ACC-002.",
			'SUSPECT: none. No record depends on the old record or repeats its value, and no "State today" line names it.',
			"ledger: ACC-003 written to simra/ledger/topics/acc.md:N (rejection, candidate, arithmetic, by agent test-model)",
			"  named assumptions (not checked): the interface contract stays",
			"candidate (ACC-003): not the record of the project. A record with the standing of-record replaces a candidate when the project adopts it.",
		].join("\n"),
	);
	// A list of one record reads as one record.
	const one = addRecords(root, [{ ...rejection, statement: "A second pipeline register is rejected too." }], day);
	assert.equal(formatAddedList(one), formatAdded(one.added[0]));

	// The second entry is refused: the first is written, the third is not tried, and nothing of entry 2 or 3 is in the page.
	const before = readLedger(root).records.length;
	const part = addRecords(root, [{ ...rejection, statement: "Entry 1." }, { ...rejection, statement: "Entry 2.", quote: "a text that is not in the file" }, { ...rejection, statement: "Entry 3.", depends_on: ["#2"] }], day);
	assert.deepEqual([part.added.map((a) => a.record.id), part.refused?.entry, part.not_tried], [["ACC-005"], 2, 1]);
	assert.deepEqual(readLedger(root).records.length, before + 1);
	assert.match(formatAddedList(part), /^ledger: ACC-005 written to .*\n.*\nledger add: entry 2 of 3 was refused: entry 1 is written; entry 3 was not tried\. Give entries 2 to 3 again \(with ids, not "#<n>", for the records that are written\)\.\nentry 2:\n- the quote is not in notes\/timing\.md word for word/);
	// "#<n>" names an earlier entry only: its own number, a later number and 0 are refused, and nothing is written.
	for (const ref of ["#1", "#2", "#0"]) {
		const self = addRecords(root, [{ ...rejection, statement: "Entry 1 again.", depends_on: [ref] }], day);
		assert.deepEqual([self.added.length, self.refused?.entry], [0, 1]);
		assert.match(formatAddedList(self), new RegExp(`^ledger add: nothing was written\\.\\n- depends_on: "${ref}" is not an earlier entry of this list \\(this is entry 1\\)$`));
	}
	assert.equal(readLedger(root).records.length, before + 1);
	assert.deepEqual(readIndex(root)?.records, readLedger(root).records);
});

test("simra ledger add takes a JSON file with a list of records", (t) => {
	const root = design(t);
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, "ledger", ...args, "--root", root], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	const file = join(root, "records.json");
	writeFileSync(file, JSON.stringify([{ ...slack(3.057, { standing: "of-record" }), by: undefined }, { ...slack(0.954, { type: "correction", standing: "of-record", supersedes: "#1" }), by: undefined, "depends-on": "#1" }]));
	const refused = run("add", file, "--by", "owner");
	// The second entry depends on the record that it supersedes: it is refused, and the first entry stays written.
	assert.equal(refused.status, 1, refused.stderr);
	assert.match(refused.stdout, /^ledger: ACC-001 written[\s\S]*ledger add: entry 2 of 2 was refused: entry 1 is written\. Give entry 2 again/);
	writeFileSync(file, JSON.stringify([{ ...slack(0.954, { type: "correction", standing: "of-record", supersedes: "ACC-001" }), by: undefined }]));
	const ok = run("add", file, "--by", "owner");
	assert.equal(ok.status, 0, ok.stderr);
	assert.match(ok.stdout, /^ledger: ACC-002 written to .* by owner\)[\s\S]*ACC-001 is now superseded by ACC-002\./);
	assert.ok(existsSync(join(root, "simra", "ledger", "OWNER.md")));
	writeFileSync(file, "[]");
	assert.match(run("add", file, "--by", "owner").stderr, /expected one record as a JSON object, or a list of records/);
});

