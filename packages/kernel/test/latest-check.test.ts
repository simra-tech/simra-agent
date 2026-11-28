// The newest check of a design root: the check that started last. The id of a check starts with the second of its
// start and ends with a random part, so the id alone does not order two checks of one second.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answerConsistency, latestVerdict, listChecks, listVerdicts, queryRecords, runCheck, sha256File, type VerdictRecord } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

// The fake adapter gives x = 1.5 V. The check passes with the limit 1 and fails with the limit 2.
const requirements = (limit: number) => ({
	schema: "simra.requirements/0",
	conditions: {},
	experiments: { bench: { adapter: "fake", operation: "run", inputs: { mode: "ok" } } },
	requirements: [{ id: "output", experiment: "bench", measurement: "x", unit: "V", op: ">=", limit }],
});

function designRoot(t: { after: (fn: () => void) => void }): string {
	const root = mkdtempSync(join(tmpdir(), "simra-latest-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")] }));
	return root;
}

/** Run a real check, then give its record the id and the time of the case. */
async function checkAs(root: string, limit: number, id: string, createdAt: string): Promise<VerdictRecord> {
	writeFileSync(join(root, "requirements.json"), JSON.stringify(requirements(limit)));
	const { verdict } = await runCheck({ root });
	const dir = join(root, "simra", "checks");
	renameSync(join(dir, verdict.id), join(dir, id));
	const moved = { ...verdict, id, created_at: createdAt };
	writeFileSync(join(dir, id, "verdict.json"), JSON.stringify(moved));
	return moved;
}

test("the newest check of two checks of one second is the one whose verdict was written last, not the last id", async (t) => {
	const root = designRoot(t);
	// One second. The pass has the id that sorts last, and the fail was written 76 ms after it.
	const pass = await checkAs(root, 1, "20261128-224257-d69cd8", "2026-11-28T22:42:57.337Z");
	const fail = await checkAs(root, 2, "20261128-224257-c34baa", "2026-11-28T22:42:57.413Z");
	assert.equal(pass.status, "pass");
	assert.equal(fail.status, "fail");

	assert.equal(latestVerdict(root)?.id, fail.id, "the fail is the newest check");
	assert.deepEqual(listChecks(root).map((c) => c.id), [pass.id, fail.id], "oldest first");
	assert.deepEqual(listVerdicts(root).map((v) => v.id), [pass.id, fail.id], "the list of the digest has the same order");
	for (const check of [undefined, "latest"]) {
		const q = queryRecords(root, { source: "checks", check });
		assert.equal(q.check, fail.id);
		assert.equal(q.rows[0].status, "fail");
	}
	const out = spawnSync(process.execPath, [cli, "--root", root, "query", "--source", "checks"], { encoding: "utf8" });
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, new RegExp(`^check ${fail.id}: 1 rows`));

	// The answer of a task is compared with the newest check of the final design file: meets_spec true does not agree.
	writeFileSync(join(root, "design.spice"), "* the design\n");
	const design = { path: "design.spice", sha256: sha256File(join(root, "design.spice")) };
	for (const v of [pass, fail]) writeFileSync(join(root, "simra", "checks", v.id, "verdict.json"), JSON.stringify({ ...v, design_file: design }));
	writeFileSync(join(root, "answer.json"), JSON.stringify({ meets_spec: true, rows: [{ requirement: "output", condition: null, value: 1.5 }] }));
	const answer = answerConsistency(root, "answer.json", "design.spice");
	assert.equal(answer.check, fail.id);
	assert.equal(answer.consistent, false);
	assert.match(answer.items.join("\n"), /meets_spec is true in answer\.json; in the check of the final design \(20261128-224257-c34baa\) not every row passes/);

	// An id still selects its check.
	assert.equal(queryRecords(root, { check: pass.id }).rows[0].status, "pass");
	assert.equal(queryRecords(root, { check: "20261128-224257-d6" }).check, pass.id, "the start of an id");
});

test("the newest check of two checks of different seconds is the later one (control)", async (t) => {
	const root = designRoot(t);
	const fail = await checkAs(root, 2, "20261128-224257-ffffff", "2026-11-28T22:42:57.900Z");
	const pass = await checkAs(root, 1, "20261128-224258-000000", "2026-11-28T22:42:58.100Z");
	assert.equal(latestVerdict(root)?.id, pass.id);
	assert.equal(queryRecords(root, { source: "checks" }).check, pass.id);
	assert.equal(queryRecords(root, { source: "checks" }).rows[0].status, "pass");

	// A check that started before and ended after another check is not the newest: the other check started on a
	// later state of the design.
	const long = await checkAs(root, 1, "20261128-224250-aaaaaa", "2026-11-28T22:43:30.000Z");
	assert.equal(latestVerdict(root)?.id, pass.id);
	assert.deepEqual(listChecks(root).map((c) => c.id), [long.id, fail.id, pass.id]);
});

test("a newest check that cannot be read is named; an older check is not given in its place", async (t) => {
	const root = designRoot(t);
	const pass = await checkAs(root, 1, "20261128-224257-d69cd8", "2026-11-28T22:42:57.337Z");
	// An older record that cannot be read does not hide the newest check.
	mkdirSync(join(root, "simra", "checks", "20261128-224200-0000aa"));
	writeFileSync(join(root, "simra", "checks", "20261128-224200-0000aa", "verdict.json"), "{");
	assert.equal(latestVerdict(root)?.id, pass.id);
	// The damaged record of the same second can be the newest one.
	mkdirSync(join(root, "simra", "checks", "20261128-224257-0000aa"));
	writeFileSync(join(root, "simra", "checks", "20261128-224257-0000aa", "verdict.json"), "{");
	assert.throws(() => latestVerdict(root), /the newest check 20261128-224257-0000aa cannot be read \(simra\/checks\/20261128-224257-0000aa\/verdict\.json\)/);
	assert.throws(() => queryRecords(root, { source: "checks" }), /the newest check 20261128-224257-0000aa cannot be read/);
	assert.equal(queryRecords(root, { check: pass.id }).check, pass.id, "an id still reads its check");
});
