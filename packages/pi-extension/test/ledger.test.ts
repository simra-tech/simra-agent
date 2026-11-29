// The ledger tools of the extension against a fake pi API: ledger_add writes a record as the model of the session,
// ledger_find gives the record that holds for an old number, and ledger_check names a finding.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readLedger } from "@simra-tech/kernel";
import extension from "../index.ts";

function session(t: { after: (fn: () => void) => void }) {
	const root = mkdtempSync(join(tmpdir(), "simra-ledger-tools-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), "{}");
	mkdirSync(join(root, "notes"));
	writeFileSync(join(root, "notes", "timing.md"), "Worst setup slack at the slow corner: 0.954 ns (simulated, no wires).\nThe first run gave 3.057 ns with the typical library.\n");
	const tools = new Map<string, any>();
	extension({ registerTool: (tool: any) => tools.set(tool.name, tool), registerCommand: () => {}, on: () => {}, sendMessage: () => {} } as any);
	const ctx = { cwd: root, model: { id: "test-model", input: ["text"] }, ui: { notify: () => {} } };
	const call = async (tool: string, params: unknown) => await tools.get(tool).execute("c1", params, undefined, undefined, ctx);
	return { root, tools, call };
}
const slack = (value: number, more: Record<string, unknown> = {}) => ({ topic: "acc", type: "result", statement: `The worst setup slack of acc at the slow corner without wires is ${value} ns.`, entity: "acc", quantity: "setup_ws", value, unit: "ns", conditions: "corner=slow; wires=none", level: "simulated", evidence: "notes/timing.md", quote: `${value} ns`, standing: "of-record", ...more });

test("the extension registers the three ledger tools with their rules for the system prompt", (t) => {
	const s = session(t);
	for (const name of ["ledger_find", "ledger_add", "ledger_check"]) assert.ok(s.tools.get(name)?.promptSnippet, name);
	assert.match(s.tools.get("ledger_find").promptGuidelines[0], /before you use a number or a claim from a note, a README or a report, look it up with ledger_find/);
	assert.match(s.tools.get("ledger_add").promptGuidelines[0], /one record per claim, all records of a piece of work in one call, each with the evidence file/);
	// The agent has no field for who wrote the record.
	assert.ok(!("by" in s.tools.get("ledger_add").parameters.properties.records.items.properties));
});

test("ledger_add writes as the model of the session; ledger_find gives the record that holds; ledger_check names a finding", async (t) => {
	const s = session(t);
	const first = await s.call("ledger_add", { records: [slack(3.057)] });
	assert.match(first.content[0].text, /^ledger: ACC-001 written to simra\/ledger\/topics\/acc\.md:\d+ \(result, of-record, simulated, by agent test-model\)/);
	assert.deepEqual(first.details, { ids: ["ACC-001"], superseded: [], withdrawn: [], suspects: 0 });
	const second = await s.call("ledger_add", { records: [slack(0.954, { type: "correction", supersedes: ["ACC-001"] })] });
	assert.match(second.content[0].text, /ACC-001 is now superseded by ACC-002\.\nSUSPECT: none\./);
	assert.deepEqual(readLedger(s.root).records.map((r) => [r.id, r.standing, r.by]), [["ACC-001", "superseded", "agent test-model"], ["ACC-002", "of-record", "agent test-model"]]);
	assert.match(readFileSync(join(s.root, "simra", "ledger", "OWNER.md"), "utf8"), /Superseded records: 1\n\n- ACC-001 -> ACC-002/);
	// A refusal is the text of the tool result, with every problem.
	const refused = await s.call("ledger_add", { records: [slack(0.954, { quote: "0.954 ns at every corner" })] });
	assert.match(refused.content[0].text, /^ledger add: nothing was written\.\n- the quote is not in notes\/timing\.md word for word/);
	assert.deepEqual(refused.details, { ids: [], superseded: [], withdrawn: [], suspects: 0, error: true, refused_entry: 1, not_tried: 0 });
	assert.equal((await s.call("ledger_add", { records: [] })).details.error, true);

	const found = await s.call("ledger_find", { query: "3.057" });
	assert.match(found.content[0].text, /^ledger find "3\.057": 1 of 2 records matches\nACC-002 of-record, simulated, correction: .* 0\.954 ns\.\n.*\n {2}replaces ACC-001 \(superseded, do not use\): acc setup_ws = 3\.057 ns/);
	assert.deepEqual(found.details, { matched: 1, records: 2, hits: ["ACC-002"] });
	assert.equal((await s.call("ledger_find", {})).details.matched, 2);

	assert.deepEqual((await s.call("ledger_check", {})).details, { status: "pass", counts: { finding: 0, note: 0, not_run: 0 } });
	writeFileSync(join(s.root, "notes", "timing.md"), "The slack changed.\n");
	const check = await s.call("ledger_check", {});
	assert.match(check.content[0].text, /^ledger check: FAIL: 1 finding, 0 not run, 0 notes \(2 records, 0 decisions\)\nFINDING quote ACC-002: the quote is not in notes\/timing\.md/);
});

test("ledger_add writes a list of records in one call, and says which entries are written when one is refused", async (t) => {
	const s = session(t);
	const done = await s.call("ledger_add", { records: [slack(3.057), slack(0.954, { type: "correction", supersedes: ["#1"] }), { topic: "acc", type: "assumption", statement: "The study sets no input delay.", level: "literature", evidence: "notes/timing.md", quote: "simulated, no wires", depends_on: ["#2"] }] });
	assert.deepEqual(done.details, { ids: ["ACC-001", "ACC-002", "ACC-003"], superseded: ["ACC-001"], withdrawn: [], suspects: 0 });
	assert.deepEqual(readLedger(s.root).records.map((r) => [r.id, r.standing, r.depends_on]), [["ACC-001", "superseded", []], ["ACC-002", "of-record", []], ["ACC-003", "candidate", ["ACC-002"]]]);
	assert.equal(done.content[0].text.split("\n").filter((l: string) => l.startsWith("ledger: ACC-")).length, 3);
	const part = await s.call("ledger_add", { records: [{ topic: "acc", type: "open-question", statement: "Is the fast corner needed for hold?" }, slack(0.954, { standing: "candidate", quote: "0.954 ns at every corner" }), slack(0.954)] });
	assert.deepEqual(part.details, { ids: ["ACC-004"], superseded: [], withdrawn: [], suspects: 0, error: true, refused_entry: 2, not_tried: 1 });
	assert.match(part.content[0].text, /ledger add: entry 2 of 3 was refused: entry 1 is written; entry 3 was not tried\. Give entries 2 to 3 again/);
	assert.match(readFileSync(join(s.root, "simra", "ledger", "OWNER.md"), "utf8"), /ACC-004/);
});

test("the ledger tools on a design root without a ledger say so", async (t) => {
	const s = session(t);
	assert.match((await s.call("ledger_find", { query: "slack" })).content[0].text, /the design root has no ledger/);
	assert.match((await s.call("ledger_check", {})).content[0].text, /^ledger check: NOT RUN/);
});
