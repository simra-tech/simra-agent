// simra ledger find (ledgerfind.ts): the records that have the words, with standing and level; for a superseded hit,
// the record that holds now comes first.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordDecision } from "../src/decisions.ts";
import { addRecord, type LedgerInput } from "../src/ledgeradd.ts";
import { findRecords, formatFound } from "../src/ledgerfind.ts";

const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const NOTE = "Worst setup slack at the slow corner: 0.954 ns, then 0.912 ns with the new constraints.\nThe first run gave 3.057 ns with the typical library.\nThe margin of 3 ns covers the wires. Area: 21034 um2.\n";

function design(t: { after: (fn: () => void) => void }): string {
	const root = mkdtempSync(join(tmpdir(), "simra-ledger-find-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), "{}");
	mkdirSync(join(root, "notes"));
	writeFileSync(join(root, "notes", "timing.md"), NOTE);
	return root;
}
const slack = (value: number, more: Partial<LedgerInput> = {}): LedgerInput => ({ topic: "acc", type: "result", statement: `The worst setup slack of acc at the slow corner without wires is ${value} ns.`, entity: "acc", quantity: "setup_ws", value, unit: "ns", conditions: "corner=slow; wires=none", level: "simulated", evidence: "notes/timing.md", quote: `${value} ns`, standing: "of-record", by: "agent test-model", ...more });
const day = (d: number) => new Date(`2026-11-${d}T10:00:00Z`);

function history(root: string) {
	addRecord(root, slack(3.057), day(10)); // ACC-001, superseded by ACC-003, then ACC-005
	addRecord(root, { topic: "acc", type: "assumption", statement: "The margin of 3 ns covers the wires.", level: "arithmetic", evidence: "notes/timing.md", quote: "The margin of 3 ns covers the wires", standing: "of-record", by: "agent test-model" }, day(10)); // ACC-002, withdrawn
	addRecord(root, slack(0.954, { type: "correction", supersedes: "ACC-001" }), day(12)); // ACC-003
	addRecord(root, { topic: "acc", type: "correction", statement: "The margin of 3 ns does not hold: the slack was from the typical library.", level: "simulated", evidence: "notes/timing.md", quote: "with the typical library", withdraws: "ACC-002", standing: "of-record", by: "agent test-model" }, day(12)); // ACC-004
	addRecord(root, slack(0.912, { supersedes: "ACC-003", standing: "candidate" }), day(14)); // ACC-005
	addRecord(root, { topic: "acc", type: "result", statement: "The cell area of acc after synthesis is 21034 um2.", entity: "acc", quantity: "cell_area", value: 21034, unit: "um2", level: "simulated", evidence: "notes/timing.md", quote: "Area: 21034 um2", standing: "of-record", by: "agent test-model" }, day(11)); // ACC-006
	addRecord(root, { topic: "acc", type: "open-question", statement: "Is the slow corner the only corner of the hand-off rule?", by: "owner" }, day(13)); // ACC-007
}

test("a superseded hit gives the record that holds now first, and the old record under it", (t) => {
	const root = design(t);
	history(root);
	const old = findRecords(root, ["3.057"]);
	assert.equal(old.matched, 1);
	assert.deepEqual(old.hits.map((h) => [h.record.id, h.matched, h.replaces.map((r) => r.id)]), [["ACC-005", false, ["ACC-001"]]]);
	const text = formatFound(old);
	assert.equal(text.split("\n")[0], 'ledger find "3.057": 1 of 7 records matches');
	assert.match(text, /\nACC-005 candidate, simulated, result: The worst setup slack of acc at the slow corner without wires is 0\.912 ns\.\n {2}value: acc setup_ws = 0\.912 ns @ corner=slow; wires=none; evidence: notes\/timing\.md; agent test-model, 2026-11-14\n {2}replaces ACC-001 \(superseded, do not use\): acc setup_ws = 3\.057 ns @ corner=slow; wires=none$/);

	// The words match the three slack records: one group, with the record that holds first.
	const all = findRecords(root, ["Setup", "SLACK"]);
	assert.equal(all.matched, 3);
	assert.deepEqual(all.hits.map((h) => [h.record.id, h.matched, h.replaces.map((r) => r.id)]), [["ACC-005", true, ["ACC-001", "ACC-003"]]]);
	// A withdrawn record is named as withdrawn, after the records that hold.
	const margin = findRecords(root, ["margin"]);
	assert.deepEqual(margin.hits.map((h) => [h.record.id, h.record.standing]), [["ACC-004", "of-record"], ["ACC-002", "withdrawn"]]);
	assert.match(formatFound(margin), /\nACC-002 WITHDRAWN by ACC-004 \(do not use\), arithmetic, assumption: The margin of 3 ns covers the wires\./);
	// A word of a field: the standing, the level, the quantity, the id.
	assert.deepEqual(findRecords(root, ["open"]).hits.map((h) => h.record.id), ["ACC-007"]);
	assert.deepEqual(findRecords(root, ["cell_area", "of-record"]).hits.map((h) => h.record.id), ["ACC-006"]);
	assert.deepEqual(findRecords(root, ["acc-006"]).hits.map((h) => h.record.id), ["ACC-006"]);
	assert.deepEqual(findRecords(root, ["no", "such", "word"]).hits, []);
	assert.equal(formatFound(findRecords(root, ["nosuchword"])), 'ledger find "nosuchword": 0 of 7 records match');
	// Without a word: every record, of-record first, cut at the limit with the count of the others.
	const every = findRecords(root, []);
	assert.deepEqual(every.hits.map((h) => h.record.id), ["ACC-004", "ACC-006", "ACC-005", "ACC-007", "ACC-002"]);
	assert.match(formatFound(every, 2), /^ledger find all records: 7 of 7 records match\nACC-004 [^\n]*\n[^\n]*\nACC-006 [^\n]*\n[^\n]*\n\.\.\. 3 more: give more words, or --limit 5$/);
});

test("the decisions of simra/decisions are searched too; a root without a ledger says so", (t) => {
	const root = design(t);
	assert.match(formatFound(findRecords(root, ["slack"])), /the design root has no ledger \(simra\/ledger\/topics\)/);
	const d = recordDecision(root, { class: "B", statement: "Keep the single-cycle multiplier of acc", alternative: "a pipeline register", why: "the interface has no valid delay", reverse: "add the register and the valid delay", affects: ["file:src/acc.v"] });
	const found = findRecords(root, ["multiplier"]);
	assert.deepEqual(found.decisions.map((x) => x.id), [d.id]);
	assert.match(formatFound(found), new RegExp(`decision: ${d.id} class B, adopted by policy \\(no answer of the owner\\): "Keep the single-cycle multiplier of acc"`));
});

test("simra ledger find prints the answer; a malformed block is named as not searched", (t) => {
	const root = design(t);
	history(root);
	writeFileSync(join(root, "simra/ledger/topics/top.md"), "# Ledger: top\n\n## State today\n\n## TOP-001\n\n- type: result\n- statement: The slack of top is fine.\n");
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, "ledger", "find", ...args, "--root", root], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	const r = run("3.057", "slack");
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /^ledger find "3\.057 slack": 1 of 7 records matches\nACC-005 candidate/);
	assert.match(r.stdout, /1 malformed block is not searched: simra ledger check\n$/);
	assert.equal(JSON.parse(run("setup", "--json").stdout).hits[0].record.id, "ACC-005");
	assert.match(run("slack", "--limit", "0").stderr, /--limit is a number, 1 or more/);
});
