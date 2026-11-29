// The vector gate (gates.vectors): the regression of a block on its vectors of record, as rows of a check. A vector of
// record without a row in the run, a block without a vector, a clause without a vector and a vector that waits for a
// ruling keep the check from a pass. On the test adapter vectors-fake (a saturating adder that the adapter computes).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { buildDigest, recordDecision, formatVerdict, runCheck, validateRequirements, type RequirementsFile, type VectorRecord, type VerdictRow } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const SHA = "a".repeat(64);

const put = (root: string, path: string, value: unknown) => {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value, null, 2));
};
const vector = (id: string, clause: string, a: number, b: number, y: number, extra: Partial<VectorRecord> = {}): VectorRecord => ({
	schema: "simra.vector/0", id, block: "sat", clause, stimulus: { cycles: [{ a, b }] }, expected: { cycles: [{ y }] }, found_by: null,
	created_at: "2026-11-29T10:00:00.000Z", status: "not proven", claim: null, experiment: null, failed_at: null, ruling: null, decision: null, passes_at: null, ...extra,
});
const requirements = (extra: Record<string, unknown> = {}): RequirementsFile => ({
	schema: "simra.requirements/0",
	conditions: {},
	experiments: {
		vec_ref: { adapter: "vectors-fake", operation: "vectors", inputs: { bench: "sat/reference/bench.json", vectors: "sat/vectors" } },
		vec_net: { adapter: "vectors-fake", operation: "vectors", inputs: { bench: "sat/reference/bench.json", vectors: "sat/vectors", sources: ["sat/netlist/sat.nl.v"], model: "netlist" } },
	},
	requirements: [
		{ id: "vectors_reference", experiment: "vec_ref", measurement: "vectors_failed", op: "<=", limit: 0 },
		{ id: "vectors_netlist", experiment: "vec_net", measurement: "vectors_failed", op: "<=", limit: 0 },
	],
	gates: { vectors: { block: "sat", experiments: { reference: "vec_ref", netlist: "vec_net" } } },
	...extra,
} as RequirementsFile);

function designRoot(t: { after: (fn: () => void) => void }, file: unknown = requirements()): string {
	const root = mkdtempSync(join(tmpdir(), "simra-vectorgate-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	put(root, "simra.config.json", { adapter_dirs: [join(fixtures, "adapters")] });
	put(root, "requirements.json", file);
	put(root, "sat/reference/bench.json", { top: "sat", sources: ["sat/reference/sat.v"] });
	put(root, "sat/reference/sat.v", "// saturating adder\n");
	put(root, "sat/netlist/sat.nl.v", "// netlist of the saturating adder\n");
	put(root, "sat/clauses.json", { schema: "simra.clauses/0", clauses: [{ id: "C1" }, { id: "C2" }, { id: "N1", normative: false }] });
	put(root, "sat/vectors/add.json", vector("add", "C1", 3, 4, 7));
	put(root, "sat/vectors/lower.json", vector("lower", "C2", -100, -100, -128));
	return root;
}
const gateRows = (rows: VerdictRow[]) => Object.fromEntries(rows.filter((r) => r.gate?.name === "vectors").map((r) => [r.requirement, r]));

test("vector gate: every vector of record passes on both models, and each normative clause has a vector", async (t) => {
	const root = designRoot(t);
	const { verdict } = await runCheck({ root });
	assert.equal(verdict.status, "pass", formatVerdict(root, verdict));
	const g = gateRows(verdict.rows);
	assert.deepEqual(Object.keys(g), ["gate vectors reference", "gate vectors netlist", "gate vectors clause C1", "gate vectors clause C2"]);
	assert.deepEqual([g["gate vectors reference"].status, g["gate vectors reference"].value, g["gate vectors reference"].reason], ["pass", 0, "2 vectors of record pass"]);
	assert.deepEqual(g["gate vectors reference"].gate?.covered_by, ["vectors_reference"]);
	assert.deepEqual([g["gate vectors clause C2"].status, g["gate vectors clause C2"].value, g["gate vectors clause C2"].reason], ["pass", 1, "lower"]);
});

test("vector gate: a fault in the netlist fails its row and names the vector", async (t) => {
	const root = designRoot(t);
	put(root, "sat/netlist/sat.nl.v", "// netlist: wrap at the lower bound\n");
	const { verdict } = await runCheck({ root });
	assert.equal(verdict.status, "fail");
	const g = gateRows(verdict.rows);
	assert.equal(g["gate vectors reference"].status, "pass");
	assert.equal(g["gate vectors netlist"].status, "fail");
	assert.match(String(g["gate vectors netlist"].reason), /1 of 2 vectors fail: lower \(it passed when it was recorded: cycle 0 y expected -128 got 56\)/);
	assert.match(formatVerdict(root, verdict), /FAIL\s+gate vectors netlist: 1, limit <= 0/);
});

test("vector gate: a proven fault that is not repaired fails; a vector that waits for a ruling is not a pass", async (t) => {
	const root = designRoot(t);
	const failed = { experiment: "20261129-100000-aaaaaa", failed_at: [{ path: "sat/reference/sat.v", sha256: SHA }] };
	// The reference has the fault; the vector of the lower bound is proven.
	put(root, "sat/reference/sat.v", "// wrap\n");
	put(root, "sat/netlist/sat.nl.v", "// wrap\n");
	put(root, "sat/vectors/lower.json", vector("lower", "C2", -100, -100, -128, { ...failed, status: "proven", ruling: { outcome: "proven", basis: "judge", by: "owner", at: "2026-11-29T11:00:00.000Z" } }));
	let g = gateRows((await runCheck({ root })).verdict.rows);
	assert.equal(g["gate vectors reference"].status, "fail");
	assert.match(String(g["gate vectors reference"].reason), /lower \(a proven fault, not repaired: cycle 0 y expected -128 got 56\)/);
	// After the repair the proven vector passes and stays in the regression.
	put(root, "sat/reference/sat.v", "// repaired\n");
	put(root, "sat/netlist/sat.nl.v", "// repaired\n");
	assert.equal((await runCheck({ root })).verdict.status, "pass");
	// A claim without a ruling: the reference gives its expected output, and still the row is not a pass.
	put(root, "sat/vectors/open.json", vector("open", "C2", 100, 100, 127, { ...failed, status: "difference open" }));
	const { verdict } = await runCheck({ root });
	g = gateRows(verdict.rows);
	assert.equal(verdict.status, "incomplete");
	assert.equal(g["gate vectors reference"].status, "not_run");
	assert.match(String(g["gate vectors reference"].reason), /1 vector waits for a ruling \(open\)/);
});

test("vector gate: a vector of record without a row, a vector that did not run, and a block without a vector are not run", async (t) => {
	// The experiment of the netlist reads one vector file only: the other vector of record has no row.
	const file = requirements();
	file.experiments.vec_net.inputs.vectors = ["sat/vectors/add.json"];
	const root = designRoot(t, file);
	let { verdict } = await runCheck({ root });
	let g = gateRows(verdict.rows);
	assert.equal(verdict.status, "incomplete");
	// The count of the adapter alone passes: the gate does not.
	assert.equal(verdict.rows.find((r) => r.requirement === "vectors_netlist")?.status, "pass");
	assert.equal(g["gate vectors netlist"].status, "not_run");
	assert.match(String(g["gate vectors netlist"].reason), /1 vector of record without a row in experiment \S+ on the record file as it is now \(lower\)/);
	// A vector outside the input domain did not run: not run, with the reason of the adapter.
	put(root, "requirements.json", requirements());
	put(root, "sat/vectors/outside.json", vector("outside", "C1", 101, 0, 101));
	({ verdict } = await runCheck({ root }));
	g = gateRows(verdict.rows);
	assert.equal(g["gate vectors reference"].status, "not_run");
	assert.match(String(g["gate vectors reference"].reason), /1 not run: outside \(outside the input domain/);
	assert.equal(verdict.rows.find((r) => r.requirement === "vectors_reference")?.status, "not_measured");
	// A record that cannot be read.
	rmSync(join(root, "sat/vectors/outside.json"));
	put(root, "sat/vectors/damaged.json", { ...vector("damaged", "C1", 1, 1, 2), status: "proven" });
	({ verdict } = await runCheck({ root }));
	assert.match(String(gateRows(verdict.rows)["gate vectors reference"].reason), /1 vector record cannot be read \(sat\/vectors\/damaged.json\)/);
	// No vector at all: the regression shows nothing.
	rmSync(join(root, "sat/vectors"), { recursive: true });
	mkdirSync(join(root, "sat/vectors"));
	({ verdict } = await runCheck({ root }));
	g = gateRows(verdict.rows);
	assert.equal(verdict.status, "incomplete");
	assert.equal(g["gate vectors reference"].status, "not_run");
	assert.match(String(g["gate vectors reference"].reason), /has no vector record: a regression on zero vectors shows nothing/);
	assert.equal(g["gate vectors clause C1"].status, "not_run");
});

test("vector gate: a normative clause without a vector is a row that is not run", async (t) => {
	const root = designRoot(t);
	put(root, "sat/clauses.json", { schema: "simra.clauses/0", clauses: [{ id: "C1" }, { id: "C2" }, { id: "C3" }, { id: "N1", normative: false }] });
	put(root, "sat/vectors/extra.json", vector("extra", "C9", 1, 1, 2));
	const { verdict } = await runCheck({ root });
	const g = gateRows(verdict.rows);
	assert.equal(verdict.status, "incomplete");
	assert.equal(g["gate vectors reference"].status, "pass");
	assert.deepEqual([g["gate vectors clause C3"].status, g["gate vectors clause C3"].value], ["not_run", 0]);
	assert.match(String(g["gate vectors clause C3"].reason), /no vector of clause C3 has a result on the reference: the clause is not run/);
	assert.equal(g["gate vectors clause N1"], undefined);
	assert.match(String(g["gate vectors clause C9"].reason), /cites clause C9, which sat\/clauses.json does not have/);
	assert.match(formatVerdict(root, verdict), /NOT_RUN\s+gate vectors clause C3/);
	// A check of a selection does not run the experiment of the netlist: its gate row is not run.
	const part = await runCheck({ root, requirements: ["vectors_reference"] });
	assert.match(String(gateRows(part.verdict.rows)["gate vectors netlist"].reason), /experiment "vec_net" did not run in this check/);
});

test("vector gate: the file is checked", () => {
	assert.deepEqual(validateRequirements(requirements()), []);
	const noRequirement = requirements();
	noRequirement.requirements = noRequirement.requirements.filter((r) => r.id !== "vectors_netlist");
	assert.match(validateRequirements(noRequirement).join("\n"), /gates.vectors.experiments.netlist: no requirement without conditions reads experiment "vec_net"/);
	assert.match(validateRequirements(requirements({ gates: { vectors: { block: "sat", experiments: { reference: "none" } } } })).join("\n"), /experiment "none" is not defined/);
	assert.match(validateRequirements(requirements({ gates: { vectors: { block: "sat", experiments: {} } } })).join("\n"), /experiments must name at least one model/);
	assert.match(validateRequirements(requirements({ gates: { vectors: { experiments: { reference: "vec_ref" }, level: 1 } } })).join("\n"), /gates.vectors.level: unknown field[\s\S]*block is required/);
});

test("a clause file waiting for the owner holds the check and counts in the digest", (t) => {
	for (const clauses of ["sat/spec.json", undefined, false] as const) {
		const file = requirements();
		file.gates!.vectors!.clauses = clauses;
		const root = designRoot(t, file);
		const path = clauses || "sat/clauses.json";
		if (clauses) put(root, path, { schema: "simra.clauses/0", clauses: [{ id: "C1" }, { id: "C2" }] });
		recordDecision(root, { class: "A", statement: "Adopt the clause list", alternative: "Keep the old list",
			why: "The specification changed", reverse: "Restore the old list and rerun", affects: [`file:${path}`] });
		const check = spawnSync(process.execPath, [new URL("../src/cli.ts", import.meta.url).pathname, "check"], { cwd: root, encoding: "utf8" });
		const digest = buildDigest(root, new Date(0));
		if (clauses === false) {
			assert.equal(check.status, 0, check.stderr);
			assert.equal(digest.waiting[0].dependents, 0);
		} else {
			assert.notEqual(check.status, 0);
			assert.match(check.stderr, /the check did not start: .*waits for the owner/);
			assert.equal(digest.waiting[0].dependents, 1);
			assert.equal(existsSync(join(root, "simra/experiments")), false);
		}
	}
});
