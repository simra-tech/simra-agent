// simra ledger check (ledgercheck.ts): each finding, each note and each "not run" item, on a ledger that the writer
// made and on blocks that a person wrote by hand.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answerDecision, recordDecision } from "../src/decisions.ts";
import { writeIndex } from "../src/ledger.ts";
import { addRecord, type LedgerInput } from "../src/ledgeradd.ts";
import { checkLedger, formatLedgerCheck } from "../src/ledgercheck.ts";

const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const NOTE = "Worst setup slack at the slow corner: 0.954 ns (simulated, no wires).\nThe first run gave 3.057 ns with the typical library.\nThe margin of 3 ns covers the wires. Area: 21034 um2.\nBench: the slack measured on sample 2 is 0.954 ns.\n";
const HASH = `sha256:${createHash("sha256").update(NOTE).digest("hex")}`;

function design(t: { after: (fn: () => void) => void }): string {
	const root = mkdtempSync(join(tmpdir(), "simra-ledger-check-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), "{}");
	mkdirSync(join(root, "notes"));
	writeFileSync(join(root, "notes", "timing.md"), NOTE);
	return root;
}
const slack = (value: number, more: Partial<LedgerInput> = {}): LedgerInput => ({ topic: "acc", type: "result", statement: `The worst setup slack of acc at the slow corner without wires is ${value} ns.`, entity: "acc", quantity: "setup_ws", value, unit: "ns", conditions: "corner=slow; wires=none", level: "simulated", evidence: "notes/timing.md", quote: `${value} ns`, standing: "of-record", by: "agent test-model", ...more });
const day = new Date("2026-11-20T10:00:00Z");
const pagePath = (root: string, topic = "acc") => join(root, "simra", "ledger", "topics", `${topic}.md`);
/** A block as a person writes it. */
const block = (id: string, fields: Record<string, string | undefined>) =>
	`\n## ${id}\n\n${Object.entries({ type: "result", statement: `Statement of ${id}.`, level: "simulated", evidence: "notes/timing.md", "evidence-hash": HASH, quote: '"0.954 ns"', standing: "candidate", by: "agent test-model", date: "2026-11-20", ...fields })
		.filter(([, v]) => v !== undefined)
		.map(([k, v]) => `- ${k}: ${v}`)
		.join("\n")}\n`;
function write(root: string, blocks: string[], state: string[] = [], topic = "acc") {
	mkdirSync(join(root, "simra", "ledger", "topics"), { recursive: true });
	writeFileSync(pagePath(root, topic), `# Ledger: ${topic}\n\n## State today\n\n${state.map((s) => `- ${s}\n`).join("")}${blocks.join("")}`);
}
const kinds = (root: string, options?: { index?: boolean }) => checkLedger(root, undefined, options).findings.map((f) => `${f.severity} ${f.kind} ${f.ids.join(",")}`);

test("a ledger that the writer made passes; a root without a ledger is not run", (t) => {
	const root = design(t);
	assert.deepEqual([checkLedger(root).status, formatLedgerCheck(checkLedger(root))], ["not run", "ledger check: NOT RUN\nNOT RUN ledger: the design root has no ledger (simra/ledger/topics): nothing was checked"]);
	addRecord(root, slack(3.057), day);
	addRecord(root, slack(0.954, { type: "correction", supersedes: "ACC-001" }), day);
	addRecord(root, { topic: "acc", type: "open-question", statement: "Is the slow corner the only corner of the rule?", by: "owner" }, day);
	const c = checkLedger(root);
	assert.deepEqual([c.status, c.records, c.findings], ["pass", 3, []]);
	assert.equal(formatLedgerCheck(c), "ledger check: PASS: no finding, 0 notes (3 records, 0 decisions)");
});

test("evidence: a missing file and a quote that is not in the file are findings; a changed file is a note; no hash is not run", (t) => {
	const root = design(t);
	addRecord(root, slack(0.954), day);
	addRecord(root, { topic: "acc", type: "result", statement: "The cell area of acc is 21034 um2.", entity: "acc", quantity: "cell_area", value: 21034, unit: "um2", level: "simulated", evidence: "notes/timing.md", quote: "Area: 21034 um2", by: "owner" }, day);
	// The file grows: the quotes are still in it.
	writeFileSync(join(root, "notes", "timing.md"), `${NOTE}A later line.\n`);
	assert.deepEqual(kinds(root), ["note evidence-changed ACC-001", "note evidence-changed ACC-002"]);
	assert.equal(checkLedger(root).status, "pass");
	assert.match(formatLedgerCheck(checkLedger(root)), /^ledger check: PASS: no finding, 2 notes \(2 records, 0 decisions\)\nNOTE evidence-changed ACC-001: notes\/timing\.md changed after the record \(sha256 [0-9a-f]{12} then, [0-9a-f]{12} now\); the quote is still in it/);
	// The number of the note changes: the quote of ACC-001 is gone.
	writeFileSync(join(root, "notes", "timing.md"), NOTE.replace("0.954 ns (simulated", "0.912 ns (simulated").replace("is 0.954 ns", "is 0.912 ns"));
	assert.deepEqual(kinds(root), ['finding quote ACC-001', "note evidence-changed ACC-002"]);
	assert.equal(checkLedger(root).status, "fail");
	rmSync(join(root, "notes", "timing.md"));
	assert.deepEqual(kinds(root), ["finding evidence ACC-001", "finding evidence ACC-002"]);
	assert.match(formatLedgerCheck(checkLedger(root)), /^ledger check: FAIL: 2 findings, 0 not run, 0 notes \(2 records, 0 decisions\)\nFINDING evidence ACC-001: the evidence file notes\/timing\.md is not there: the record has no evidence/);

	// Blocks by hand: no hash (the change check did not run), a short quote, a quote without the value.
	const hand = design(t);
	write(hand, [block("ACC-001", { "evidence-hash": undefined }), block("ACC-002", { quote: '"54 ns"' }), block("ACC-003", { entity: "acc", quantity: "setup_ws", value: "0.954", quote: '"Worst setup slack"' })]);
	assert.deepEqual(kinds(hand, { index: false }), ["not run evidence-hash ACC-001", "finding quote ACC-002", "note quote-value ACC-003"]);
	write(hand, [block("ACC-001", { "evidence-hash": undefined })]);
	const c = checkLedger(hand, undefined, { index: false });
	assert.equal(c.status, "incomplete");
	assert.match(formatLedgerCheck(c), /^ledger check: INCOMPLETE: no finding, and 1 check did not run; 0 notes \(1 record, 0 decisions\)\nNOT RUN evidence-hash ACC-001: the record has no evidence-hash/);
	// A record that no longer holds is not checked against its file.
	write(hand, [block("ACC-001", { evidence: "notes/gone.md", standing: "withdrawn", "withdrawn-by": "ACC-002" }), block("ACC-002", { type: "correction", withdraws: "ACC-001" })]);
	assert.deepEqual(kinds(hand, { index: false }), []);
});

test("a record that holds must not rest on a record that no longer holds, and must not repeat its value", (t) => {
	const root = design(t);
	addRecord(root, slack(3.057), day); // ACC-001
	addRecord(root, { topic: "acc", type: "assumption", statement: "The margin of 3 ns covers the wires.", level: "arithmetic", evidence: "notes/timing.md", quote: "The margin of 3 ns covers the wires", depends_on: "ACC-001", by: "owner" }, day); // ACC-002
	addRecord(root, { ...slack(3.057), topic: "top", standing: "candidate" }, day); // TOP-001: the same value under the same conditions
	addRecord(root, { ...slack(3.057), topic: "top", conditions: "corner=typ; wires=none", standing: "candidate" }, day); // TOP-002: under other conditions
	assert.equal(checkLedger(root).status, "pass");
	addRecord(root, slack(0.954, { type: "correction", supersedes: "ACC-001" }), day); // ACC-003
	assert.deepEqual(kinds(root), ["finding depends-on ACC-002,ACC-001", "finding repeats-value TOP-001,ACC-001", "note repeats-value TOP-002,ACC-001"]);
	const text = formatLedgerCheck(checkLedger(root));
	assert.match(text, /FINDING depends-on ACC-002: ACC-002 \(candidate\) depends on ACC-001, which is superseded by ACC-003: judge ACC-002 again/);
	assert.match(text, /FINDING repeats-value TOP-001: TOP-001 \(candidate\) gives acc setup_ws = 3\.057 ns @ corner=slow; wires=none: the value of ACC-001, which is superseded by ACC-003\n/);
	assert.match(text, /NOTE repeats-value TOP-002: .*under other conditions \(corner=slow; wires=none\)\. Check that it is not a copy of the old value/);
	// The writer does not write a record that would be such a finding.
	assert.throws(() => addRecord(root, { ...slack(3.057), topic: "top", standing: "candidate" }, day), /nothing was written[\s\S]*TOP-003 \(candidate\) gives acc setup_ws = 3\.057 ns.*the value of ACC-001, which is superseded by ACC-003/);
	// A record that returns to an old value on purpose names the chain: it replaces the record that replaced the old one.
	const back = addRecord(root, slack(3.057, { supersedes: "ACC-003", quote: "The first run gave 3.057 ns" }), day);
	assert.equal(back.record.id, "ACC-004");
	assert.ok(!kinds(root).some((k) => k.includes("ACC-004")));

	// A reversed decision, and a decision that cannot be read.
	const d = recordDecision(root, { class: "B", statement: "Keep the single-cycle multiplier", alternative: "a pipeline register", why: "no valid delay", reverse: "add the register", affects: ["file:src/acc.v"] });
	addRecord(root, { topic: "acc", type: "rejection", statement: "The pipeline register is rejected.", level: "arithmetic", evidence: "notes/timing.md", quote: "Worst setup slack", depends_on: d.id, by: "owner" }, day); // ACC-005
	assert.ok(!kinds(root).some((k) => k.includes("ACC-005")));
	answerDecision(root, d.id, { answer: "reversed", by: "owner" });
	assert.ok(kinds(root).includes(`finding depends-on ACC-005,${d.id}`));
	writeFileSync(join(root, "simra", "decisions", `${d.id}.json`), "{");
	const c = kinds(root);
	assert.ok(c.includes("not run decisions ") && c.includes(`not run link ACC-005,${d.id}`), c.join("; "));
});

test("links: a record that is not there, a missing reverse link, a cycle", (t) => {
	const root = design(t);
	write(root, [
		block("ACC-001", { supersedes: "ACC-099", "depends-on": "ACC-098, ACC-002" }),
		block("ACC-002", { "depends-on": "ACC-001" }),
		block("ACC-003", { type: "correction", supersedes: "ACC-002" }),
		block("ACC-004", { standing: "superseded", "superseded-by": "ACC-003, ACC-097" }),
		block("ACC-005", { level: "simulted" }),
		block("ACC-006", { "depends-on": "ACC-005" }),
	]);
	const text = formatLedgerCheck(checkLedger(root, undefined, { index: false }));
	assert.match(text, /FINDING link ACC-001: ACC-001 supersedes ACC-099, and the ledger has no such record/);
	assert.match(text, /FINDING link ACC-001: ACC-001 depends on ACC-098, and the ledger has no such record/);
	assert.match(text, /FINDING link ACC-003: ACC-003 supersedes ACC-002, and ACC-002 has no "superseded-by: ACC-003" line \(its standing is candidate\)/);
	assert.match(text, /FINDING link ACC-004: ACC-004 has "superseded-by: ACC-003", and ACC-003 does not name ACC-004 in "supersedes"/);
	assert.match(text, /FINDING link ACC-004: ACC-004 has "superseded-by: ACC-097", and the ledger has no record ACC-097/);
	assert.match(text, /FINDING link ACC-001: a cycle of depends-on links: ACC-001 -> ACC-002 -> ACC-001/);
	assert.match(text, /FINDING malformed ACC-005: simra\/ledger\/topics\/acc\.md:\d+: level is "simulted"/);
	assert.match(text, /FINDING link ACC-006: ACC-006 depends on ACC-005, whose block is malformed/);
});

test("two records of-record for one value, and a stronger level without new evidence", (t) => {
	const root = design(t);
	addRecord(root, slack(0.954), day);
	// The writer refuses a second record of-record for the same entity, quantity and conditions.
	assert.throws(() => addRecord(root, slack(0.912, { quote: "0.954 ns", conditions: "wires=none, corner=slow" }), day), /nothing was written[\s\S]*2 records are of-record for acc setup_ws @ corner=slow; wires=none: ACC-001 = 0\.954 ns, ACC-002 = 0\.912 ns\. One record supersedes the others, or is a candidate\. Name the old record in supersedes, or add ACC-002 as a candidate\./);
	// The same number as "measured" with the same file is refused; a new file is new evidence.
	assert.throws(() => addRecord(root, slack(0.954, { level: "measured", supersedes: "ACC-001" }), day), /ACC-002 has the level "measured" and replaces ACC-001 \("simulated"\) with the same evidence file notes\/timing\.md: a stronger level needs new evidence/);
	writeFileSync(join(root, "notes", "bench.md"), "Bench, sample 2, oscilloscope: the slack is 0.954 ns.\n");
	assert.equal(addRecord(root, slack(0.954, { level: "measured", supersedes: "ACC-001", evidence: "notes/bench.md", quote: "the slack is 0.954 ns" }), day).record.id, "ACC-002");
	assert.equal(checkLedger(root).status, "pass");
	// By hand: both are findings of the check.
	write(root, [
		block("ACC-001", { entity: "acc", quantity: "setup_ws", value: "0.954", conditions: "corner=slow", standing: "superseded", "superseded-by": "ACC-003" }),
		block("ACC-002", { entity: "acc", quantity: "setup_ws", value: "0.912", conditions: "corner=slow", standing: "of-record", quote: '"0.954 ns (simulated"' }),
		block("ACC-003", { entity: "acc", quantity: "setup_ws", value: "0.954", conditions: "corner = slow", standing: "of-record", level: "measured", supersedes: "ACC-001" }),
	]);
	assert.deepEqual(kinds(root, { index: false }), ["note quote-value ACC-002", "finding two-of-record ACC-002,ACC-003", "finding level ACC-003,ACC-001"]);
});

test("a class A decision that waits for the owner and a record rests on it", (t) => {
	const root = design(t);
	const a = recordDecision(root, { class: "A", statement: "State 140 MHz as the clock rate of acc in the project table", alternative: "state no clock rate", why: "the table needs a number", reverse: "replace the number", affects: ["claim:acc runs at 140 MHz"] });
	addRecord(root, slack(0.954), day);
	assert.equal(checkLedger(root).status, "pass", "a decision that waits and that nothing rests on is not a finding");
	// The writer does not write a record that rests on it, as a run that cites it does not start.
	assert.throws(() => addRecord(root, { topic: "acc", type: "result", statement: "The clock rate of acc for the project table is 140 MHz.", level: "arithmetic", evidence: "notes/timing.md", quote: "Worst setup slack", depends_on: [a.id], by: "agent test-model" }, day), /nothing was written[\s\S]*waits for the owner, and 1 record of the ledger \(ACC-002\) rests on it/);
	// A block by hand that rests on it is a finding.
	writeFileSync(pagePath(root), readFileSync(pagePath(root), "utf8") + block("ACC-002", { "depends-on": a.id }));
	const c = checkLedger(root, undefined, { index: false });
	assert.deepEqual(c.findings.map((f) => [f.severity, f.kind, f.ids]), [["finding", "class-a", ["ACC-002", a.id]]]);
	assert.match(c.findings[0].text, new RegExp(`the class A decision ${a.id} waits for the owner, and 1 record of the ledger \\(ACC-002\\) rests on it: "State 140 MHz`));
	// The answer of the owner ends the finding. An answer that did not come from a terminal is a note.
	answerDecision(root, a.id, { answer: "confirmed", by: "owner", via: "cli", terminal: false });
	assert.deepEqual(kinds(root, { index: false }), [`note class-a-answer ${a.id}`]);
	assert.equal(checkLedger(root).decisions, 1);
});

test("State today: a line names its records, and they hold", (t) => {
	const root = design(t);
	addRecord(root, slack(3.057), day);
	addRecord(root, slack(0.954, { type: "correction", supersedes: "ACC-001" }), day);
	const text = readFileSync(pagePath(root), "utf8");
	writeFileSync(pagePath(root), text.replace("## State today\n", "## State today\n\n- The slack is 0.954 ns (ACC-002).\n- The slack was 3.057 ns (ACC-001).\n- The block is fine.\n- See ACC-009.\n"));
	const c = checkLedger(root);
	assert.deepEqual(c.findings.map((f) => `${f.kind} ${f.ids.join(",")}`), ["state ACC-001", "state ", "state ACC-009"]);
	assert.match(c.findings[0].text, /simra\/ledger\/topics\/acc\.md:\d+: the "State today" line names ACC-001, which is superseded by ACC-002: "The slack was 3\.057 ns \(ACC-001\)\."/);
	assert.match(c.findings[1].text, /the "State today" line names no record: "The block is fine\."/);
	writeFileSync(pagePath(root), text.replace("## State today\n", `## State today\n\n${"- The slack is 0.954 ns (ACC-002).\n".repeat(11)}`));
	assert.deepEqual(kinds(root), ["note state "]);
});

test("the index: a record is not removed and not edited; a block by hand is not in the index", (t) => {
	const root = design(t);
	addRecord(root, slack(0.954), day);
	addRecord(root, { topic: "acc", type: "result", statement: "The cell area of acc is 21034 um2.", entity: "acc", quantity: "cell_area", value: 21034, unit: "um2", level: "simulated", evidence: "notes/timing.md", quote: "Area: 21034 um2", by: "owner" }, day);
	const text = readFileSync(pagePath(root), "utf8");
	writeFileSync(pagePath(root), text.replace("is 0.954 ns.", "is 0.954 ns at 7.1 ns.").replace("- by: owner", "- by: agent test-model") + block("ACC-003", {}));
	const c = checkLedger(root);
	assert.deepEqual(c.findings.map((f) => `${f.severity} ${f.kind} ${f.ids.join(",")}`), ["finding edited ACC-001", "finding edited ACC-002", "note index ACC-003"]);
	assert.match(c.findings[0].text, /ACC-001 is not the record of index\.jsonl: statement changed\. A record is not edited: correct it with a new record\./);
	assert.match(c.findings[1].text, /by changed/);
	writeFileSync(pagePath(root), text.slice(0, text.indexOf("## ACC-002")));
	assert.deepEqual(kinds(root), ["finding removed ACC-002"]);
	// Without the index, the comparison is not run, and the check says so.
	rmSync(join(root, "simra", "ledger", "index.jsonl"));
	assert.deepEqual(kinds(root), ["not run index "]);
	assert.equal(checkLedger(root).status, "incomplete");
	writeIndex(root);
	assert.equal(checkLedger(root).status, "pass");
});

test("simra ledger check exits with 0 only for PASS", (t) => {
	const root = design(t);
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, "ledger", "check", ...args, "--root", root], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	assert.deepEqual([run().status, run().stdout.split("\n")[0]], [1, "ledger check: NOT RUN"]);
	addRecord(root, slack(0.954), day);
	assert.deepEqual([run().status, run().stdout], [0, "ledger check: PASS: no finding, 0 notes (1 record, 0 decisions)\n"]);
	writeFileSync(join(root, "notes", "timing.md"), "The slack changed.\n");
	const r = run();
	assert.equal(r.status, 1);
	assert.match(r.stdout, /^ledger check: FAIL: 1 finding, 0 not run, 0 notes \(1 record, 0 decisions\)\nFINDING quote ACC-001: the quote is not in notes\/timing\.md word for word: "0\.954 ns"\n$/);
	assert.equal(JSON.parse(run("--json").stdout).status, "fail");
});
