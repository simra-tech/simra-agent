// The red-team step on a reference model: the claim flow. A claim file is the pass rule of a run of the reference; the
// kernel writes the vector record; a ruling of the judge, or a known answer of the clause list, makes a difference a
// proven fault; a proven fault reverses the adoption of the reference and marks the results that used it. On the test
// adapter vectors-fake (a saturating adder that the adapter computes; the reference with the word "wrap" has a fault at
// the lower bound).

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { adoptReference, attackerProtocol, claimVector, experimentDecisionFlags, formatClaim, formatVerdict, listDecisions, loadExperiment, readVectors, recordRepair, ruleVector, runCheck, runExperiment, type RequirementsFile, type VectorClaim, type VectorRecord } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

const put = (root: string, path: string, value: unknown) => {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value, null, 2));
};
const read = <T>(root: string, path: string): T => JSON.parse(readFileSync(join(root, path), "utf8"));
const claim = (id: string, clause: string, a: number, b: number, y: number, extra: Partial<VectorClaim> = {}): VectorClaim => ({ id, block: "sat", clause, stimulus: { cycles: [{ a, b }] }, expected: { cycles: [{ y }] }, ...extra });

const requirements: RequirementsFile = {
	schema: "simra.requirements/0",
	conditions: {},
	experiments: { vec_ref: { adapter: "vectors-fake", operation: "vectors", inputs: { bench: "sat/reference/bench.json", vectors: "sat/vectors" } } },
	requirements: [{ id: "vectors_reference", experiment: "vec_ref", measurement: "vectors_failed", op: "<=", limit: 0 }],
	gates: { vectors: { block: "sat", experiments: { reference: "vec_ref" } } },
} as RequirementsFile;

/** A design root with the block sat. The reference has the fault at the lower bound unless fault is false. */
function designRoot(t: { after: (fn: () => void) => void }, fault = true): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "simra-vectorclaim-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	put(root, "simra.config.json", { adapter_dirs: [join(fixtures, "adapters")] });
	put(root, "requirements.json", requirements);
	put(root, "sat/reference/bench.json", { adapter: "vectors-fake", top: "sat", sources: ["sat/reference/sat.v"] });
	put(root, "sat/reference/sat.v", fault ? "// saturating adder: the sum is allowed to wrap at the lower bound\n" : "// saturating adder\n");
	put(root, "sat/clauses.json", {
		schema: "simra.clauses/0",
		clauses: [
			{ id: "C1", text: "y = a + b when the sum is in -128..127" },
			{ id: "C2", text: "y = -128 when the sum is below -128", known_answers: [{ stimulus: { cycles: [{ a: -100, b: -100 }] }, expected: { cycles: [{ y: -128 }] }, source: "table 1 of the specification" }] },
			{ id: "N1", text: "a note", normative: false },
		],
	});
	return root;
}

test("claim: the reference gives the expected output; the vector is recorded as not proven and joins the regression", async (t) => {
	const root = designRoot(t);
	put(root, "sat/claims/add.json", claim("add", "C1", 3, 4, 7, { reading: "3 + 4 is in the range" }));
	const o = await claimVector({ root, claim: "sat/claims/add.json", by: "attacker-1" });
	assert.equal(o.status, "not proven", formatClaim(o));
	assert.equal(o.file, "sat/vectors/add.json");
	const v = read<VectorRecord>(root, "sat/vectors/add.json");
	assert.deepEqual([v.status, v.found_by, v.failed_at, v.ruling, v.experiment], ["not proven", "attacker-1", null, null, o.experiment?.id]);
	// The expected output was recorded before the run: the claim file is the pass rule, with its hash.
	const { experiment, result } = loadExperiment(root, v.experiment as string);
	assert.equal(experiment.pass_rule?.file, "sat/claims/add.json");
	assert.equal(experiment.pass_rule?.key, "vector:sat/add");
	assert.equal(experiment.pass_rule?.sha256, v.claim?.sha256);
	assert.ok(Date.parse(experiment.pass_rule?.recorded_at as string) <= Date.parse(result?.started_at as string));
	assert.match(formatClaim(o), /shows no fault/);
	// The id of a vector record is not used again.
	await assert.rejects(claimVector({ root, claim: "sat/claims/add.json", by: "attacker-1" }), /has a vector add already/);
});

test("claim: another output is a difference that waits for the ruling; the check does not pass on it", async (t) => {
	const root = designRoot(t);
	adoptReference(root, "sat", { by: "author-1" });
	put(root, "sat/claims/low.json", claim("low", "C2", -90, -90, -128));
	const o = await claimVector({ root, claim: "sat/claims/low.json", by: "attacker-1" });
	assert.equal(o.status, "difference open", formatClaim(o));
	assert.deepEqual(o.row?.first_difference, { cycle: 0, output: "y", expected: -128, got: 76 });
	const v = read<VectorRecord>(root, "sat/vectors/low.json");
	assert.deepEqual(v.failed_at?.map((f) => f.path).sort(), ["sat/reference/bench.json", "sat/reference/sat.v"]);
	assert.equal(v.ruling, null);
	// No ruling: the adoption holds.
	assert.equal(o.reversal, null);
	assert.equal(listDecisions(root)[0].status, "adopted");
	assert.match(formatClaim(o), /not yet a proven fault[\s\S]*simra vector rule sat low proven\|not-proven\|unclear --by <name>/);
	const { verdict } = await runCheck({ root });
	assert.equal(verdict.status, "fail", formatVerdict(root, verdict));
});

test("claim: a known answer of the clause list is a ruling by rule; the adoption is reversed and the results are marked", async (t) => {
	const root = designRoot(t);
	const { decision } = adoptReference(root, "sat", { by: "author-1" });
	assert.equal(decision.class, "B");
	assert.deepEqual(decision.affects, [{ kind: "file", ref: "sat/reference/sat.v" }, { kind: "file", ref: "sat/reference/bench.json" }]);
	// A result that rests on the reference: a run of the reference before the attack.
	put(root, "sat/claims/add.json", claim("add", "C1", 3, 4, 7));
	const before = await claimVector({ root, claim: "sat/claims/add.json", by: "attacker-1" });
	const { verdict } = await runCheck({ root });
	put(root, "sat/claims/known.json", claim("known", "C2", -100, -100, -128));
	const o = await claimVector({ root, claim: "sat/claims/known.json", by: "attacker-1" });
	assert.equal(o.status, "proven", formatClaim(o));
	const v = read<VectorRecord>(root, "sat/vectors/known.json");
	assert.deepEqual([v.ruling?.outcome, v.ruling?.basis, v.ruling?.by], ["proven", "rule", "known answer of clause C2 (table 1 of the specification)"]);
	const d = listDecisions(root).find((x) => x.id === decision.id);
	assert.equal(d?.status, "reversed");
	const marked = d?.answers[0].marked ?? [];
	assert.ok(marked.some((m) => m.kind === "experiment" && m.id === before.experiment?.id), JSON.stringify(marked));
	assert.ok(marked.some((m) => m.kind === "check" && m.id === verdict.id), JSON.stringify(marked));
	const e = loadExperiment(root, before.experiment?.id as string);
	assert.match(experimentDecisionFlags(root, e.experiment, e.result).join("\n"), /DECISION REVERSED/);
	assert.match(formatClaim(o), /PROVEN[\s\S]*ADOPTION REVERSED[\s\S]*DECISION REVERSED/);
	// A proven vector with the wrong expected value is not a known answer: the stimulus alone does not rule.
	put(root, "sat/claims/known2.json", claim("known2", "C2", -100, -100, -127));
	assert.equal((await claimVector({ root, claim: "sat/claims/known2.json", by: "attacker-1" })).status, "difference open");
});

test("claim: what is not a proof writes no vector record", async (t) => {
	const root = designRoot(t);
	// A vector outside the input domain: the adapter does not run it.
	put(root, "sat/claims/far.json", claim("far", "C2", -120, -120, -128));
	const far = await claimVector({ root, claim: "sat/claims/far.json", by: "attacker-1" });
	assert.equal(far.status, "not run");
	assert.match(far.reason ?? "", /outside the input domain/);
	assert.match(formatClaim(far), /NOT RUN[\s\S]*not a proof/);
	// A property that the specification does not state, and a clause that is not normative.
	put(root, "sat/claims/speed.json", claim("speed", "C9", 1, 1, 2));
	await assert.rejects(claimVector({ root, claim: "sat/claims/speed.json" }), /C9 is not a clause of sat\/clauses.json[\s\S]*does not state/);
	put(root, "sat/claims/note.json", claim("note", "N1", 1, 1, 2));
	await assert.rejects(claimVector({ root, claim: "sat/claims/note.json" }), /not normative/);
	// An argument without a vector, or without an expected output.
	put(root, "sat/claims/words.json", { id: "words", block: "sat", clause: "C2", reading: "the code has no lower limit" });
	await assert.rejects(claimVector({ root, claim: "sat/claims/words.json" }), /stimulus is required: an argument without a vector is not a proof[\s\S]*expected is required/);
	// The attacker does not write into the vectors or the reference of the block.
	put(root, "sat/vectors/direct.json", claim("direct", "C2", -90, -90, -128));
	await assert.rejects(claimVector({ root, claim: "sat/vectors/direct.json" }), /The kernel writes the vector record/);
	rmSync(join(root, "sat/vectors/direct.json"));
	// A reference that does not compile: no result, no record.
	put(root, "sat/reference/sat.v", "broken\n");
	put(root, "sat/claims/low.json", claim("low", "C2", -90, -90, -128));
	const broken = await claimVector({ root, claim: "sat/claims/low.json" });
	assert.equal(broken.status, "not run");
	assert.equal(readVectors(root, "sat").entries.length, 0);
});

test("ruling: the judge rules proven, the adoption is reversed; then the repair is recorded and the check passes", async (t) => {
	const root = designRoot(t);
	const { decision } = adoptReference(root, "sat", { by: "author-1" });
	put(root, "sat/claims/low.json", claim("low", "C2", -90, -90, -128));
	await claimVector({ root, claim: "sat/claims/low.json", by: "attacker-1" });
	// One party never has two roles for the same block.
	assert.throws(() => ruleVector(root, "sat", "low", { outcome: "proven", by: "attacker-1" }), /the attacker does not judge/);
	assert.throws(() => ruleVector(root, "sat", "low", { outcome: "proven", by: "author-1" }), /the author does not judge/);
	await assert.rejects(claimVector({ root, claim: "sat/claims/low.json", by: "author-1" }), /the author does not attack/);
	const o = ruleVector(root, "sat", "low", { outcome: "proven", by: "owner-1", note: "clause C2 gives -128" });
	assert.deepEqual([o.vector.status, o.vector.ruling?.basis, o.vector.ruling?.by], ["proven", "judge", "owner-1"]);
	assert.equal(o.reversal?.decision.id, decision.id);
	assert.equal(listDecisions(root).find((d) => d.id === decision.id)?.status, "reversed");
	assert.throws(() => ruleVector(root, "sat", "low", { outcome: "not proven", by: "owner-1" }), /has the status "proven"/);
	// The fault is not repaired: the check fails on the proven vector.
	let check = await runCheck({ root });
	assert.equal(check.verdict.status, "fail");
	assert.match(check.verdict.rows.find((r) => r.requirement === "gate vectors reference")?.reason ?? "", /low \(a proven fault, not repaired/);
	// A run on the same reference does not record a repair.
	const same = await runExperiment({ root, adapter: "vectors-fake", operation: "vectors", inputs: { bench: "sat/reference/bench.json", vectors: "sat/vectors" } });
	assert.deepEqual(recordRepair(root, "sat", same.id).recorded, []);
	// The author repairs the reference and adopts the new version; the proven vector stays, and it passes.
	put(root, "sat/reference/sat.v", "// saturating adder, limited at both bounds\n");
	const again = adoptReference(root, "sat", { by: "author-1" });
	assert.notEqual(again.decision.id, decision.id);
	const run = await runExperiment({ root, adapter: "vectors-fake", operation: "vectors", inputs: { bench: "sat/reference/bench.json", vectors: "sat/vectors" } });
	assert.deepEqual(recordRepair(root, "sat", run.id), { recorded: ["low"], skipped: [] });
	const v = read<VectorRecord>(root, "sat/vectors/low.json");
	assert.equal(v.status, "proven");
	assert.equal(v.passes_at?.experiment, run.id);
	assert.notEqual(v.passes_at?.files.find((f) => f.path === "sat/reference/sat.v")?.sha256, v.failed_at?.find((f) => f.path === "sat/reference/sat.v")?.sha256);
	check = await runCheck({ root });
	assert.equal(check.verdict.rows.find((r) => r.requirement === "gate vectors reference")?.status, "pass", formatVerdict(root, check.verdict));
});

test("ruling: not proven moves the claim out of the regression; unclear waits for the owner with a class A decision", async (t) => {
	const root = designRoot(t);
	adoptReference(root, "sat", { by: "author-1" });
	put(root, "sat/claims/low.json", claim("low", "C2", -90, -90, -127));
	put(root, "sat/claims/low2.json", claim("low2", "C2", -90, -91, -128));
	put(root, "sat/claims/low3.json", claim("low3", "C2", -91, -91, -128, { unclear: "the lower bound is -128 (two's complement) or -127 (a symmetric range)" }));
	for (const id of ["low", "low2", "low3"]) await claimVector({ root, claim: `sat/claims/${id}.json`, by: "attacker-1" });
	// not proven: the record is kept in vectors/rejected, and it does not count for a clause.
	const rejected = ruleVector(root, "sat", "low", { outcome: "not proven", by: "owner-1", note: "the clause gives -128, not -127" });
	assert.equal(rejected.file, "sat/vectors/rejected/low.json");
	assert.equal(existsSync(join(root, "sat/vectors/low.json")), false);
	assert.equal(read<VectorRecord>(root, rejected.file).ruling?.outcome, "not proven");
	assert.equal(rejected.reversal, null);
	// unclear by the judge: a class A decision, and the vector waits. No ruling before the answer of the owner.
	assert.throws(() => ruleVector(root, "sat", "low2", { outcome: "unclear", by: "owner-1" }), /give the two readings/);
	const unclear = ruleVector(root, "sat", "low2", { outcome: "unclear", by: "judge-1", statement: "the lower bound is -128 or -127" });
	assert.deepEqual([unclear.vector.status, unclear.decision?.class, unclear.decision?.status], ["waiting for owner", "A", "waiting for owner"]);
	assert.deepEqual(unclear.decision?.affects.filter((a) => a.kind === "file").map((a) => a.ref).sort(), ["sat/reference/bench.json", "sat/reference/sat.v"]);
	assert.throws(() => ruleVector(root, "sat", "low2", { outcome: "proven", by: "owner-1" }), /waits for the owner: class A decision/);
	// unclear by the attacker (the field of the claim): the same record at the time of the claim.
	const low3 = read<VectorRecord>(root, "sat/vectors/low3.json");
	assert.equal(low3.status, "waiting for owner");
	const waiting = listDecisions(root).filter((d) => d.class === "A");
	assert.equal(waiting.length, 2);
	assert.ok(waiting.some((d) => d.id === low3.decision && /two's complement/.test(d.statement)));
	// The adoption holds while the vectors wait, and the check does not pass.
	assert.equal(listDecisions(root).find((d) => d.class === "B")?.status, "adopted");
	// A check that reads a file under a waiting class A decision does not start. Without that rule it runs and does not pass.
	const outcome = await runCheck({ root }).then((r) => r.verdict.status, (e: Error) => e.message);
	assert.ok(outcome !== "pass" && (["fail", "incomplete", "not_run"].includes(outcome) || /class A\) waits for the owner/.test(outcome)), outcome);
});

test("simra vector: adopt, claim, rule, repaired and protocol on the command line", async (t) => {
	const root = designRoot(t);
	const simra = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
	const adopt = simra("vector", "adopt", "sat", "--by", "author-1");
	assert.equal(adopt.status, 0, adopt.stderr);
	assert.match(adopt.stdout, /The reference of sat is adopted: class B decision/);
	put(root, "sat/claims/low.json", claim("low", "C2", -90, -90, -128));
	const claimed = simra("vector", "claim", "sat/claims/low.json", "--by", "attacker-1");
	assert.equal(claimed.status, 0, claimed.stderr);
	assert.match(claimed.stdout, /vector low of sat, clause C2: difference open[\s\S]*difference: cycle 0 y: expected -128, the reference gave 76/);
	put(root, "sat/claims/far.json", claim("far", "C2", -120, -120, -128));
	const far = simra("vector", "claim", "sat/claims/far.json", "--by", "attacker-1");
	assert.equal(far.status, 1);
	assert.match(far.stdout, /NOT RUN/);
	assert.notEqual(simra("vector", "rule", "sat", "low", "proven").status, 0);
	const ruled = simra("vector", "rule", "sat", "low", "proven", "--by", "owner-1");
	assert.equal(ruled.status, 0, ruled.stderr);
	assert.match(ruled.stdout, /proven \(ruling proven by owner-1\)[\s\S]*ADOPTION REVERSED/);
	// The ruling came from a process without a terminal: the record says so.
	assert.equal(read<VectorRecord>(root, "sat/vectors/low.json").ruling?.terminal, false);
	const list = execFileSync(process.execPath, [cli, "vectors", "sat"], { cwd: root, encoding: "utf8" });
	assert.match(list, /low[\s\S]*proven/);
	assert.match(list, /C1[\s\S]*not run/);
	const repaired = simra("vector", "repaired", "sat", "--experiment", read<VectorRecord>(root, "sat/vectors/low.json").experiment as string);
	assert.equal(repaired.status, 1);
	assert.match(repaired.stdout, /low: not recorded/);
	const protocol = simra("vector", "protocol", "sat");
	assert.equal(protocol.status, 0);
	assert.equal(protocol.stdout.trim(), attackerProtocol("sat"));
	assert.match(protocol.stdout, /before the reference runs[\s\S]*Not a proof[\s\S]*or "not run"/);
});
