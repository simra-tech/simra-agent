// Vector records (simra.vector/0): the record rule (the status follows from the other fields), the list of a block,
// the count of vectors for each clause of a clause list (a clause without a vector is not run, never left out), and
// the command `simra vectors`. No tool runs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { clausesFromIds, clauseTable, formatVectors, loadClauses, readVectors, type VectorRecord, vectorProblems } from "../src/index.ts";

const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const SHA = "a".repeat(64);
const EXP = "20261129-100000-aaaaaa";

function designRoot(t: { after: (fn: () => void) => void }): string {
	const root = mkdtempSync(join(tmpdir(), "simra-vectors-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), "{}");
	return root;
}
const put = (root: string, path: string, value: unknown) => {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value, null, 2));
};
/** A result record, so that a vector has a recorded run. */
const ran = (root: string, id = EXP) => put(root, `simra/experiments/${id}/result.json`, { schema: "simra.result/0", experiment: id, status: "completed" });

const base = (id: string, clause: string, extra: Partial<VectorRecord> = {}): VectorRecord => ({
	schema: "simra.vector/0",
	id,
	block: "sat",
	clause,
	stimulus: { cycles: [{ a: 1, b: 2 }] },
	expected: { cycles: [{ y: 3 }] },
	found_by: "attacker",
	created_at: "2026-11-29T10:00:00.000Z",
	status: "not proven",
	claim: null,
	experiment: EXP,
	failed_at: null,
	ruling: null,
	decision: null,
	passes_at: null,
	...extra,
});
const failed = { experiment: EXP, failed_at: [{ path: "sat/reference/sat.v", sha256: SHA }] };
const proven = (id: string, clause: string) => base(id, clause, { ...failed, status: "proven", ruling: { outcome: "proven", basis: "judge", by: "owner", at: "2026-11-29T11:00:00.000Z" } });

test("vector record: the status must follow from the other fields", () => {
	assert.deepEqual(vectorProblems(base("v1", "C1"), "v1", "sat"), []);
	assert.deepEqual(vectorProblems(proven("v2", "C2"), "v2", "sat"), []);
	assert.deepEqual(vectorProblems(base("v3", "C2", { ...failed, status: "difference open" }), "v3", "sat"), []);
	assert.deepEqual(vectorProblems(base("v4", "C2", { ...failed, status: "waiting for owner", decision: "20261129-100500-bbbbbb" }), "v4", "sat"), []);
	// "proven" without a ruling, and without a recorded difference: not a proof.
	assert.match(vectorProblems(base("v5", "C2", { ...failed, status: "proven" }), "v5", "sat").join("\n"), /status proven needs failed_at .* and a ruling/);
	assert.match(vectorProblems(base("v6", "C2", { status: "proven", ruling: { outcome: "proven", basis: "judge", by: "owner", at: "2026-11-29T11:00:00.000Z" } }), "v6", "sat").join("\n"), /status proven needs failed_at/);
	// A difference without a run, a difference that says "not proven" without a ruling, a vector without an expected output.
	assert.match(vectorProblems(base("v7", "C2", { failed_at: failed.failed_at, experiment: null, status: "difference open" }), "v7", "sat").join("\n"), /needs the recorded run/);
	assert.match(vectorProblems(base("v8", "C2", { ...failed }), "v8", "sat").join("\n"), /not proven with failed_at needs a ruling/);
	assert.match(vectorProblems({ ...base("v9", "C2"), expected: null }, "v9", "sat").join("\n"), /expected is required/);
	assert.match(vectorProblems(base("v10", "C2"), "other", "sat").join("\n"), /the file name gives other/);
	assert.match(vectorProblems(base("v11", "C2"), "v11", "fir").join("\n"), /the directory gives fir/);
	assert.match(vectorProblems({ ...base("v12", "C2"), status: "passed" as never }, "v12", "sat").join("\n"), /status is "passed"/);
	assert.match(vectorProblems(base("v13", "C2", { passes_at: { files: [], experiment: EXP, at: "2026-11-29T12:00:00.000Z" } }), "v13", "sat").join("\n"), /passes_at is for a proven vector/);
});

test("vectors of a block: status, recorded run, changed reference, rejected claims and unreadable records", (t) => {
	const root = designRoot(t);
	ran(root);
	put(root, "sat/reference/sat.v", "module sat; endmodule\n");
	put(root, "sat/vectors/add.json", base("add", "C1"));
	put(root, "sat/vectors/upper.json", proven("upper", "C2"));
	put(root, "sat/vectors/lower.json", base("lower", "C2", { ...failed, status: "difference open" }));
	put(root, "sat/vectors/hand.json", base("hand", "C3", { experiment: null }));
	put(root, "sat/vectors/bad.json", base("bad", "C3", { ...failed, status: "proven" }));
	put(root, "sat/vectors/broken.json", "{ not json");
	put(root, "sat/vectors/rejected/wrap.json", base("wrap", "C2", { ...failed, ruling: { outcome: "not proven", basis: "judge", by: "owner", at: "2026-11-29T11:00:00.000Z" } }));
	const v = readVectors(root, "sat");
	assert.deepEqual(v.entries.map((e) => [e.vector.id, e.vector.status, e.rejected, e.ran]), [["add", "not proven", false, true], ["hand", "not proven", false, false], ["lower", "difference open", false, true], ["upper", "proven", false, true], ["wrap", "not proven", true, true]]);
	// The file of failed_at has another hash now: the reference changed after the failure.
	assert.equal(v.entries.find((e) => e.vector.id === "upper")?.reference_changed, true);
	assert.deepEqual(v.unreadable.map((u) => u.file).sort(), ["sat/vectors/bad.json", "sat/vectors/broken.json"]);
	const text = formatVectors(v, null);
	assert.match(text, /^vectors of sat: 4 \(1 proven, 1 difference open, 0 waiting for owner, 2 not proven\)/);
	assert.match(text, /not proven\s+hand {2}clause C3: not run \(no recorded run\)/);
	assert.match(text, /proven\s+upper {2}clause C2: .*ruling proven by owner \(judge\); the reference changed after the failure; no recorded pass yet/);
	assert.match(text, /rejected claims \(not part of the regression\): 1/);
	assert.match(text, /VECTOR RECORD NOT READ: sat\/vectors\/bad.json: status proven needs/);
	assert.match(text, /clauses: no clause list .*did not run/);
});

test("clause table: a clause without a vector with a recorded run is not run, never left out", (t) => {
	const root = designRoot(t);
	ran(root);
	put(root, "sat/vectors/add.json", base("add", "C1"));
	put(root, "sat/vectors/add2.json", base("add2", "C1"));
	put(root, "sat/vectors/upper.json", proven("upper", "C2"));
	put(root, "sat/vectors/hand.json", base("hand", "C3", { experiment: null }));
	put(root, "sat/vectors/extra.json", base("extra", "C9"));
	put(root, "sat/vectors/rejected/wrap.json", base("wrap", "C4", { ...failed, ruling: { outcome: "not proven", basis: "judge", by: "owner", at: "2026-11-29T11:00:00.000Z" } }));
	put(root, "sat/clauses.json", { schema: "simra.clauses/0", specification: "sat/spec.md", clauses: [{ id: "C1" }, { id: "C2" }, { id: "C3" }, { id: "C4" }, { id: "N1", normative: false }] });
	const v = readVectors(root, "sat");
	const clauses = loadClauses(root, "sat");
	assert.ok(clauses);
	const table = clauseTable(clauses.list, v);
	assert.deepEqual(table.rows.map((r) => [r.clause, r.vectors, r.without_run]), [["C1", 2, 0], ["C2", 1, 0], ["C3", 0, 1], ["C4", 0, 0], ["N1", 0, 0]]);
	assert.equal(table.rows[1].by_status.proven, 1);
	assert.deepEqual(table.unknown, [{ vector: "extra", clause: "C9" }]);
	const text = formatVectors(v, clauses);
	assert.match(text, /clauses of sat\/clauses.json: 4 normative, 2 not run/);
	assert.match(text, /C1\s+2 vectors \(2 not proven\): add, add2/);
	// A vector without a run does not count, and a rejected claim does not count.
	assert.match(text, /C3\s+not run \(no vector with a recorded run; 1 more without a recorded run\)/);
	assert.match(text, /C4\s+not run \(no vector with a recorded run\)/);
	assert.match(text, /vector extra cites clause C9, which the clause list does not have/);
	// Ids alone are a clause list too.
	assert.deepEqual(clauseTable(clausesFromIds(["C1", " C7 "]), v).rows.map((r) => [r.clause, r.vectors]), [["C1", 2], ["C7", 0]]);
	// An invalid clause list is an error, not an empty table.
	put(root, "sat/clauses.json", { schema: "simra.clauses/0", clauses: [{ id: "C1" }, { id: "C1" }] });
	assert.throws(() => loadClauses(root, "sat"), /the id is used more than once/);
});

test("simra vectors: the list and the clause counts from the command line", (t) => {
	const root = designRoot(t);
	ran(root);
	put(root, "sat/vectors/add.json", base("add", "C1"));
	put(root, "sat/clauses.json", { schema: "simra.clauses/0", clauses: [{ id: "C1" }, { id: "C2" }] });
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--root", root], { cwd: root, encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	const list = run("vectors", "sat");
	assert.equal(list.status, 0, list.stderr);
	assert.match(list.stdout, /vectors of sat: 1 \(0 proven/);
	assert.match(list.stdout, /C2\s+not run/);
	const ids = run("vectors", "sat", "--clauses", "C1,C5");
	assert.match(ids.stdout, /C5\s+not run/);
	const json = JSON.parse(run("vectors", "sat", "--json").stdout);
	assert.deepEqual(json.clauses.rows.map((r: { clause: string; vectors: number }) => [r.clause, r.vectors]), [["C1", 1], ["C2", 0]]);
	// A block without vectors says so, and a record that cannot be read gives exit code 1.
	assert.match(run("vectors", "none").stdout, /no vector record in none\/vectors/);
	put(root, "sat/vectors/broken.json", "{");
	const broken = run("vectors", "sat");
	assert.equal(broken.status, 1);
	assert.match(broken.stdout, /VECTOR RECORD NOT READ: sat\/vectors\/broken.json/);
	assert.equal(run("vectors").status, 1);
});

test("general help lists every vector command with its subcommand options", () => {
	const help = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" }).stderr;
	const general = help();
	const detailed = help("vector", "help");
	const signatures = detailed.slice(detailed.indexOf("simra vectors ")).trim().split(" | ");
	assert.equal(signatures.length, 6);
	for (const signature of signatures) assert.ok(general.includes(signature.trim()), signature);
});
