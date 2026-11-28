// The reader and the index of the knowledge ledger (ledger.ts): a topic page gives its records, index.jsonl has one
// record a line, and a wrong block is a problem with its file and line, never a silent skip.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatProblems, indexPath, normalConditions, parsePage, readIndex, readLedger, writeIndex } from "../src/ledger.ts";

const cli = new URL("../src/cli.ts", import.meta.url).pathname;

export function design(t: { after: (fn: () => void) => void }, pages: Record<string, string> = {}): string {
	const root = mkdtempSync(join(tmpdir(), "simra-ledger-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), "{}");
	mkdirSync(join(root, "notes"), { recursive: true });
	writeFileSync(join(root, "notes", "timing.md"), "# Timing study\n\nWorst setup slack at the slow corner: 0.954 ns (simulated, no wires).\nThe first run gave 3.057 ns with the typical library.\n");
	if (Object.keys(pages).length) mkdirSync(join(root, "simra", "ledger", "topics"), { recursive: true });
	for (const [name, text] of Object.entries(pages)) writeFileSync(join(root, "simra", "ledger", "topics", name), text);
	return root;
}

const HASH = `sha256:${"ab".repeat(32)}`;
const block = (id: string, fields: Record<string, string | undefined>) =>
	`## ${id}\n\n${Object.entries({ type: "result", statement: `Statement of ${id}.`, level: "simulated", evidence: "notes/timing.md", "evidence-hash": HASH, quote: '"0.954 ns"', standing: "of-record", by: "agent test-model", date: "2026-11-20", ...fields })
		.filter(([, v]) => v !== undefined)
		.map(([k, v]) => `- ${k}: ${v}`)
		.join("\n")}\n`;
export const page = (topic: string, state: string[], blocks: string[]) => `# Ledger: ${topic}\n\n<!-- one record per claim\n## not a heading: this is a comment\n-->\n\n## State today\n\n${state.map((s) => `- ${s}`).join("\n")}\n\n${blocks.join("\n")}`;

test("a topic page gives its state lines and its records; the index has one record a line", (t) => {
	const root = design(t, {
		"acc.md": page(
			"acc",
			["The worst setup slack at the slow corner is 0.954 ns, simulated (ACC-002)."],
			[
				block("ACC-001", { entity: "acc", quantity: "setup_ws", value: "3.057", unit: "ns", conditions: "corner=slow; wires=none", standing: "superseded", "superseded-by": "ACC-002", quote: '"3.057 ns"' }),
				block("ACC-002", { type: "correction", entity: "acc", quantity: "setup_ws", value: "0.954", unit: "ns", conditions: "wires=none, corner = slow", supersedes: "ACC-001", "depends-on": "ACC-003; the wire load stays small" }),
				block("ACC-003", { type: "assumption", statement: "The flow uses the libraries of the PDK release.", level: "literature", standing: "candidate" }),
				block("ACC-004", { type: "open-question", statement: "Does the block need the fast corner for hold?", level: undefined, evidence: undefined, "evidence-hash": undefined, quote: undefined, standing: "open", by: "owner" }),
			],
		),
	});
	const ledger = readLedger(root);
	assert.equal(ledger.exists, true);
	assert.deepEqual(ledger.problems, []);
	assert.deepEqual(ledger.records.map((r) => r.id), ["ACC-001", "ACC-002", "ACC-003", "ACC-004"]);
	assert.deepEqual(ledger.pages[0].state.map((s) => s.ids), [["ACC-002"]]);
	const [old, now, , question] = ledger.records;
	assert.equal(old.value, 3.057);
	assert.deepEqual([old.standing, old.superseded_by], ["superseded", ["ACC-002"]]);
	assert.deepEqual([now.type, now.supersedes, now.depends_on, now.assumes], ["correction", ["ACC-001"], ["ACC-003"], ["the wire load stays small"]]);
	assert.deepEqual(now.evidence, { path: "notes/timing.md", sha256: "ab".repeat(32), quote: "0.954 ns" });
	assert.equal(now.source.file, "simra/ledger/topics/acc.md");
	assert.deepEqual([question.level, question.evidence, question.by], [null, null, "owner"]);
	// The same conditions in another order and with other blanks are the same conditions.
	assert.equal(normalConditions(old.conditions), normalConditions(now.conditions));

	writeIndex(root, ledger);
	const lines = readFileSync(indexPath(root), "utf8").trim().split("\n").map((l) => JSON.parse(l));
	assert.deepEqual(lines.map((l) => [l.schema, l.id, l.standing]), [["simra.ledger/1", "ACC-001", "superseded"], ["simra.ledger/1", "ACC-002", "of-record"], ["simra.ledger/1", "ACC-003", "candidate"], ["simra.ledger/1", "ACC-004", "open"]]);
	assert.deepEqual(readIndex(root)?.records, ledger.records);
});

test("a wrong block is a problem with its file and line, and it is not in the index", (t) => {
	const root = design(t, {
		"acc.md": page(
			"acc",
			["A state line.", "not a list line"].slice(0, 1),
			[
				block("ACC-001", {}),
				block("ACC-002", { level: "simulted" }),
				block("ACC-003", { evidence: undefined, "evidence-hash": undefined }),
				block("ACC-004", { value: "about 3", entity: "acc", quantity: "setup_ws" }),
				`${block("ACC-005", {})}Free text in a block.\n- note: an unknown field\n- level: measured\n`,
				block("ADC-001", {}),
				block("ACC-007", { type: "decision" }),
				block("ACC-008", { standing: "superseded" }),
				block("ACC-009", { type: "correction" }),
				block("ACC-010", { level: "not run", value: "1", entity: "acc", quantity: "x" }),
				block("ACC-011", { by: "somebody", date: "20 Nov" }),
				block("ACC-012", { standing: "open" }),
				block("ACC-001", { statement: "A second block with a used id." }),
				"## Notes\n\n- type: result\n",
			],
		),
		"Bad Name.md": "# x\n\n## State today\n",
		"empty.md": "# Ledger: empty\n",
	});
	const ledger = readLedger(root);
	const of = (id: string | null, file = "simra/ledger/topics/acc.md") => ledger.problems.filter((p) => p.id === id && p.file === file).map((p) => p.text).join(" | ");
	assert.deepEqual(ledger.records, [], "no block of this page is a record");
	assert.match(of("ACC-002"), /level is "simulted"; the levels are measured, simulated, arithmetic, literature, not run/);
	assert.match(of("ACC-003"), /evidence is required.*a record with "quote" needs "evidence"/);
	assert.match(of("ACC-004"), /value is "about 3": give one number/);
	assert.match(of("ACC-005"), /not a field line.*Free text in a block.*unknown field "note".*the field "level" is given two times/);
	assert.match(of("ADC-001"), /the id ADC-001 is not an id of the topic "acc"/);
	assert.match(of("ACC-007"), /a decision is not a block of a topic page: record it with simra decide/);
	assert.match(of("ACC-008"), /the standing "superseded" needs "superseded-by"/);
	assert.match(of("ACC-009"), /a correction names the record that it corrects/);
	assert.match(of("ACC-010"), /a record with the level "not run" has no value/);
	assert.match(of("ACC-011"), /by is "somebody".*date is "20 Nov"/);
	assert.match(of("ACC-012"), /the standing "open" is for an open question/);
	assert.match(of("ACC-001"), /the id ACC-001 is used two times \(also at simra\/ledger\/topics\/acc.md:\d+\)/);
	assert.match(of(null), /the heading "Notes" is not a record id/);
	assert.match(of(null, "simra/ledger/topics/Bad Name.md"), /is not the name of a topic page/);
	assert.match(of(null, "simra/ledger/topics/empty.md"), /the page has no "## State today" block/);
	assert.deepEqual(ledger.malformed, ["ACC-002", "ACC-003", "ACC-004", "ACC-005", "ADC-001", "ACC-007", "ACC-008", "ACC-009", "ACC-010", "ACC-011", "ACC-012", "ACC-001"]);
	// Each problem has a line of its page.
	const text = readFileSync(join(root, "simra/ledger/topics/acc.md"), "utf8").split("\n");
	const p = ledger.problems.find((x) => x.id === "ACC-002");
	assert.equal(text[(p?.line ?? 0) - 1], "- level: simulted");
	assert.match(formatProblems(ledger.problems), /^MALFORMED simra\/ledger\/topics\/acc\.md:\d+ ACC-002: level is/m);
	writeIndex(root, ledger);
	assert.equal(readFileSync(indexPath(root), "utf8"), "");
});

test("a state line must be a list line", () => {
	const parsed = parsePage("# Ledger: acc\n\n## State today\n\nThe slack is fine.\n- It is 0.954 ns (ACC-002, ACC-002).\n", "simra/ledger/topics/acc.md");
	assert.deepEqual(parsed.problems.map((p) => [p.line, p.text.slice(0, 40)]), [[5, 'a line of "State today" starts with "- "']]);
	assert.deepEqual(parsed.state.map((s) => [s.line, s.ids]), [[6, ["ACC-002"]]]);
});

test("a design root without a ledger: the reader says so, and the index is not written", (t) => {
	const root = design(t);
	assert.deepEqual([readLedger(root).exists, readLedger(root).records.length], [false, 0]);
	assert.throws(() => writeIndex(root), /the design root has no simra\/ledger\/topics/);
	assert.equal(readIndex(root), null);
});

test("simra ledger index writes the index and exits with 1 when a block is malformed", (t) => {
	const root = design(t, { "acc.md": page("acc", [], [block("ACC-001", {}), block("ACC-002", { standing: "current" })]) });
	const r = spawnSync(process.execPath, [cli, "ledger", "index", "--root", root], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	assert.equal(r.status, 1, r.stderr);
	assert.match(r.stdout, /ledger index: 1 record of 1 topic page written to simra\/ledger\/index\.jsonl/);
	assert.match(r.stdout, /1 block is not in the index; 1 problem:\nMALFORMED simra\/ledger\/topics\/acc\.md:\d+ ACC-002: standing is "current"/);
	assert.equal(readIndex(root)?.records.length, 1);
	// A wrong command prints the usage of the ledger commands and exits with 2.
	const bad = spawnSync(process.execPath, [cli, "ledger", "frobnicate", "--root", root], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	assert.equal(bad.status, 2);
	assert.match(bad.stderr, /usage: simra ledger index/);
});
