// The owner page of the ledger (ledgerowner.ts): what needs the owner, what was decided without the owner, what
// changed with the old value and the new value side by side, and the open findings of the check.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answerDecision, recordDecision, shortId } from "../src/decisions.ts";
import { addRecord, type LedgerInput } from "../src/ledgeradd.ts";
import { buildOwnerPage, ownerPagePath, writeOwnerPage } from "../src/ledgerowner.ts";

const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const NOTE = "Worst setup slack at the slow corner: 0.954 ns (simulated, no wires).\nThe first run gave 3.057 ns with the typical library.\nThe margin of 3 ns covers the wires.\n";

function design(t: { after: (fn: () => void) => void }): string {
	const root = mkdtempSync(join(tmpdir(), "simra-ledger-owner-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), "{}");
	mkdirSync(join(root, "notes"));
	writeFileSync(join(root, "notes", "timing.md"), NOTE);
	return root;
}
const slack = (value: number, more: Partial<LedgerInput> = {}): LedgerInput => ({ topic: "acc", type: "result", statement: `The worst setup slack of acc at the slow corner without wires is ${value} ns.`, entity: "acc", quantity: "setup_ws", value, unit: "ns", conditions: "corner=slow; wires=none", level: "simulated", evidence: "notes/timing.md", quote: `${value} ns`, standing: "of-record", by: "agent test-model", ...more });
const day = (d: number) => new Date(`2026-11-${d}T10:00:00Z`);

test("the owner page has the four parts, from the records and the decisions", (t) => {
	const root = design(t);
	const a = recordDecision(root, { class: "A", statement: "State 140 MHz as the clock rate of acc in the project table", alternative: "state no clock rate", why: "the table needs a number", reverse: "replace the number", evidence: ["notes/timing.md"], affects: ["claim:acc runs at 140 MHz"] });
	const b = recordDecision(root, { class: "B", statement: "Keep the single-cycle multiplier of acc", alternative: "a pipeline register", why: "no valid delay", reverse: "add the register and the valid delay", affects: ["file:src/acc.v"] });
	const b2 = recordDecision(root, { class: "B", statement: "Use the slow corner as the hand-off corner", alternative: "the typical corner", why: "the rule", reverse: "change the rule", affects: ["file:src/acc.v"] });
	answerDecision(root, b2.id, { answer: "confirmed", by: "owner" });
	recordDecision(root, { class: "C", statement: "Name the run directory syn", why: "routine" });
	addRecord(root, slack(3.057), day(10)); // ACC-001
	addRecord(root, { topic: "acc", type: "assumption", statement: "The margin of 3 ns covers the wires.", level: "arithmetic", evidence: "notes/timing.md", quote: "The margin of 3 ns covers the wires", depends_on: "ACC-001", by: "owner", standing: "of-record" }, day(10)); // ACC-002
	addRecord(root, slack(0.954, { type: "correction", supersedes: "ACC-001" }), day(12)); // ACC-003
	addRecord(root, { topic: "acc", type: "correction", statement: "The margin of 3 ns does not hold: the slack came from the typical library.", level: "simulated", evidence: "notes/timing.md", quote: "with the typical library", withdraws: "ACC-002", by: "agent test-model" }, day(12)); // ACC-004
	addRecord(root, { topic: "acc", type: "open-question", statement: "Is the slow corner the only corner of the hand-off rule?", by: "agent test-model" }, day(13)); // ACC-005
	addRecord(root, { topic: "acc", type: "result", statement: "The block can go to the layout.", level: "arithmetic", evidence: "notes/timing.md", quote: "Worst setup slack", depends_on: "ACC-003", by: "agent test-model" }, day(13)); // ACC-006
	// A finding: the number in the note changes, so the quote of ACC-003 is no longer in its evidence file.
	writeFileSync(join(root, "notes", "timing.md"), NOTE.replace("0.954 ns", "0.912 ns"));

	const page = buildOwnerPage(root);
	assert.deepEqual([page.waiting, page.questions, page.check.status], [1, 1, "fail"]);
	const text = page.text;
	const part = (name: string) => text.slice(text.indexOf(`## ${name}`), text.indexOf("\n## ", text.indexOf(`## ${name}`) + 3) >>> 0 || undefined);
	assert.deepEqual([...text.matchAll(/^## (.*)$/gm)].map((m) => m[1]), ["Needs your say", "Decided without you", "Changed", "Open findings of the check"]);
	assert.match(part("Needs your say"), new RegExp(`Class A decisions that wait for you: 1\\n\\n- A ${shortId(a.id)} since \\d{4}-\\d\\d-\\d\\d: State 140 MHz as the clock rate of acc in the project table\\n {2}- not taken: state no clock rate\\n {2}- reverse: replace the number\\n {2}- evidence: notes/timing.md; results that rest on it: 0\\n {2}- answer: \`simra decision answer ${shortId(a.id)} confirmed\\|changed\\|reversed --by <name>\``));
	assert.match(part("Needs your say"), /Open questions: 1\n\n- ACC-005 \(agent test-model, 2026-11-13\): Is the slow corner the only corner of the hand-off rule\?/);
	const without = part("Decided without you");
	assert.match(without, new RegExp(`Class B decisions without your answer: 1 \\(the work continued\\)\\n\\n- B ${shortId(b.id)} \\d{4}-\\d\\d-\\d\\d: Keep the single-cycle multiplier of acc\\n {2}- reverse: add the register and the valid delay; results that rest on it: 0`));
	assert.ok(!without.includes("Use the slow corner as the hand-off corner"), "a class B decision that the owner confirmed is not in this part");
	assert.match(without, /Class C decisions: 1 logged/);
	assert.match(without, /Records that an agent set of-record: 1\n\n- ACC-003 \(agent test-model, 2026-11-12, simulated\): acc setup_ws = 0\.954 ns @ corner=slow; wires=none/);
	assert.match(part("Changed"), /Superseded records: 1\n\n- ACC-001 -> ACC-003 \(agent test-model, 2026-11-12\): acc setup_ws @ corner=slow; wires=none: was 3\.057 ns \(simulated, superseded\), now 0\.954 ns \(simulated, of-record\)/);
	assert.match(part("Changed"), /Withdrawn records: 1\n\n- ACC-002 withdrawn by ACC-004 \(agent test-model, 2026-11-12\): was "The margin of 3 ns covers the wires\."; reason: "The margin of 3 ns does not hold: the slack came from the typical library\."/);
	assert.match(part("Open findings of the check"), /ledger check: FAIL: 1 finding, 0 not run, 2 notes \(6 records, 4 decisions\)\n\n- FINDING quote ACC-003: the quote is not in notes\/timing\.md word for word: "0\.954 ns"\n\nNotes: 2 \(simra ledger check\)/);
	// The same records give the same page.
	assert.equal(buildOwnerPage(root).text, text);
	writeOwnerPage(root);
	assert.equal(readFileSync(ownerPagePath(root), "utf8"), text);
});

test("an empty part says 0; the commands write the page", (t) => {
	const root = design(t);
	assert.throws(() => writeOwnerPage(root), /the design root has no simra\/ledger\/topics/);
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, "ledger", ...args, "--root", root], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	const add = run("add", "--topic", "acc", "--type", "result", "--statement", "The slack is 0.954 ns.", "--level", "simulated", "--evidence", "notes/timing.md", "--quote", "0.954 ns", "--by", "owner");
	assert.equal(add.status, 0, add.stderr);
	const page = readFileSync(ownerPagePath(root), "utf8");
	assert.match(page, /Class A decisions that wait for you: 0\n\nOpen questions: 0\n\n## Decided without you\n\nClass B decisions without your answer: 0 \(the work continued\)\n\nClass C decisions: 0 logged\n\nRecords that an agent set of-record: 0\n\n## Changed\n\nSuperseded records: 0\n\nWithdrawn records: 0\n\n## Open findings of the check\n\nledger check: PASS: no finding, 0 notes \(1 record, 0 decisions\)\n$/);
	rmSync(ownerPagePath(root));
	const owner = run("owner");
	assert.equal(owner.status, 0, owner.stderr);
	assert.equal(owner.stdout, page);
	assert.equal(readFileSync(ownerPagePath(root), "utf8"), page);
	rmSync(ownerPagePath(root));
	assert.match(run("index").stdout, /owner page: simra\/ledger\/OWNER\.md/);
	assert.equal(readFileSync(ownerPagePath(root), "utf8"), page);
	// A list is cut, its count is not.
	for (let i = 0; i < 12; i++) run("add", "--topic", "acc", "--type", "open-question", "--statement", `Question ${i}?`, "--by", "owner");
	assert.match(readFileSync(ownerPagePath(root), "utf8"), /Open questions: 12\n\n(- ACC-\d+ [^\n]*\n){10}- \.\.\. 2 more \(simra ledger find open-question open\)/);
});
