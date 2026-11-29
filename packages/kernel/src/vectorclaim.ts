// The red-team step on the reference model of a block: the claim flow. It joins records that exist: the pass rule of a
// run (passrule.ts), the experiment record (runner.ts), the vector record (vectors.ts) and the decision record
// (decisions.ts).
//
// Three roles; one party never has two of them for the same block:
//   author     writes and repairs the reference, and adopts a version of it (adoptReference: a class B decision).
//   attacker   reads the specification and the reference, and writes claims. A claim is a file with a vector, the
//              expected output and the clause that gives it. The attacker changes no file of record.
//   judge      the owner of the specification, or a rule (a known answer of the clause list): rules on a difference.
//
// A fault of the reference is proven when all of this is on record:
//   1. a vector inside the input domain, as a file;
//   2. the expected output with its clause, recorded before the run: the claim file is the pass rule of the run;
//   3. a run of the reference on the vector (an experiment with the hash of the reference and of the claim);
//   4. a difference between the output and the expected output (the row of the adapter);
//   5. a ruling: the clause gives the expected output (a known answer, or the word of the judge).
// A proven fault reverses the adoption of the reference, which marks every result that used the reference.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { answerDecision, type DecisionMark, type DecisionRecord, listDecisions, recordDecision, shortId, waitsForOwner } from "./decisions.ts";
import { type ExperimentRecord, loadExperiment, readJson, type ResultRecord, writeJsonAtomic } from "./records.ts";
import { runExperiment } from "./runner.ts";
import { blockPath, type Clause, type FileRef, hashFiles, loadClauses, readVectors, rejectedPath, VALID_VECTOR_ID, VECTOR_SCHEMA, type VectorRecord, vectorPath, vectorProblems, VECTORS_DIR } from "./vectors.ts";

export const ADOPTION_SCHEMA = "simra.reference_adoption/0";
/** The bench of a block (how a model is driven, and the files of the reference), and the adoption record, in <block>/reference. */
export const BENCH_FILE = join("reference", "bench.json");
export const ADOPTION_FILE = join("reference", "adopted.json");

/** The adoption of a reference version: the class B decision, and the files with their hashes at that time. */
export interface AdoptionRecord {
	schema: typeof ADOPTION_SCHEMA;
	block: string;
	decision: string;
	files: FileRef[];
	by: string;
	at: string;
}

/** What an attacker writes: a vector, the expected output and the clause that gives it. */
export interface VectorClaim {
	id: string;
	block: string;
	clause: string;
	stimulus: unknown;
	expected: unknown;
	/** How the clause gives the expected output. */
	reading?: string;
	/** The clause has two readings and the documents do not decide: the two readings, as a text. The vector then waits for the owner. */
	unclear?: string;
}

const text = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
const under = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`);
const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

/** A value as text with its object keys in order, to compare two stimuli or two expected outputs. */
function stable(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
	if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(",")}}`;
	return JSON.stringify(value) ?? "null";
}

interface Bench {
	adapter?: string;
	sources?: string[];
}

/** The bench of a block: the adapter that runs the reference (default iverilog) and the files of the reference. */
function readBench(root: string, block: string): { path: string; adapter: string; sources: string[] } {
	const path = join(block, BENCH_FILE);
	if (!existsSync(join(root, path))) throw new Error(`the block ${block} has no bench (${path}): the bench says how the reference is run`);
	const bench = readJson<Bench>(join(root, path));
	const sources = Array.isArray(bench.sources) ? bench.sources.filter(text).map((s) => normalize(s)) : [];
	if (!sources.length) throw new Error(`${path}: sources must list the files of the reference model`);
	return { path, adapter: text(bench.adapter) ? bench.adapter : "iverilog", sources };
}

/** The adoption record of a block, or null. */
export function readAdoption(root: string, block: string): AdoptionRecord | null {
	const path = join(root, block, ADOPTION_FILE);
	if (!existsSync(path)) return null;
	const a = readJson<AdoptionRecord>(path);
	if (a?.schema !== ADOPTION_SCHEMA || !text(a.decision) || !Array.isArray(a.files)) throw new Error(`the adoption record ${join(block, ADOPTION_FILE)} cannot be read`);
	return a;
}

/**
 * Adopt the reference of a block as it is now: a class B decision with the files of the reference as evidence (their
 * hashes) and in affects, and the adoption record <block>/reference/adopted.json that names the decision. Every result
 * that reads a file of the reference rests on this decision.
 */
export function adoptReference(root: string, blockDir: string, input: { by: string; why?: string }, now = new Date()): { adoption: AdoptionRecord; decision: DecisionRecord } {
	if (!text(input.by)) throw new Error("adopt: give the author who adopts the reference (by)");
	const block = blockPath(root, blockDir);
	const bench = readBench(root, block);
	const paths = [...bench.sources, bench.path];
	const files = hashFiles(root, paths);
	const decision = recordDecision(root, {
		class: "B",
		statement: `Adopt ${bench.sources.join(", ")} as the reference of block ${block}`,
		alternative: "no adopted reference: the netlist of the block has no model to be checked against",
		why: input.why?.trim() || "the block needs one reference version that the checks name",
		reverse: "a proven fault of the reference (simra vector claim, simra vector rule) reverses this decision; every result that used the reference is then marked and must run again on the repaired reference",
		evidence: paths,
		affects: paths.map((ref) => ({ kind: "file" as const, ref })),
		decided_by: input.by.trim(),
	}, now);
	const adoption: AdoptionRecord = { schema: ADOPTION_SCHEMA, block, decision: decision.id, files, by: input.by.trim(), at: now.toISOString() };
	writeJsonAtomic(join(root, block, ADOPTION_FILE), adoption);
	return { adoption, decision };
}

export interface Reversal {
	decision: DecisionRecord;
	marked: DecisionMark[];
}

/**
 * A proven fault reverses the adoption of the reference. The answer is added to the decision record with the name of
 * who ruled; it lists the results that depended on the reference. null: the block has no adoption record, or the
 * adoption is reversed already.
 */
function reverseAdoption(root: string, block: string, vector: string, by: string, terminal: boolean, now: Date): Reversal | null {
	const adoption = readAdoption(root, block);
	if (!adoption) return null;
	const before = listDecisions(root).find((d) => d.id === adoption.decision);
	if (!before || before.status === "reversed") return null;
	const decision = answerDecision(root, adoption.decision, { answer: "reversed", by, via: "cli", terminal, note: `proven fault of the reference: vector ${join(block, VECTORS_DIR, vector)}` }, now);
	return { decision, marked: decision.answers[decision.answers.length - 1].marked };
}

export interface ClaimOptions {
	root: string;
	/** The claim file, relative to the design root. */
	claim: string;
	/** Who makes the claim (the attacker), as the caller gives it. */
	by?: string;
	environment?: string;
	signal?: AbortSignal;
}

export interface ClaimOutcome {
	/** "not run": the claim gave no result, and no vector record was written. Else the status of the vector record. */
	status: VectorRecord["status"] | "not run";
	reason: string | null;
	vector: VectorRecord | null;
	/** The vector record, relative to the design root. */
	file: string | null;
	experiment: ExperimentRecord | null;
	result: ResultRecord | null;
	/** The row of the adapter for the vector. */
	row: ClaimRow | null;
	reversal: Reversal | null;
	/** The class A decision of an unclear clause. */
	decision: DecisionRecord | null;
	notes: string[];
}

interface ClaimRow {
	id: string;
	file: string;
	sha256: string | null;
	status: "pass" | "fail" | "not_run";
	reason?: string | null;
	first_difference?: { cycle: number; output: string; expected: unknown; got: unknown } | null;
}

const CLAIM_FIELDS = ["schema", "id", "block", "clause", "stimulus", "expected", "reading", "unclear"];

/** Read and check a claim file. It throws with every problem. */
export function readClaim(root: string, file: string): { path: string; claim: VectorClaim; block: string; clause: Clause | null } {
	const path = normalize(relative(resolve(root), resolve(root, file)));
	if (path.startsWith("..")) throw new Error(`claim: the file ${file} is not in the design root`);
	if (!existsSync(join(root, path))) throw new Error(`claim: the file ${file} is not there. Write the vector, the expected output and the clause before the run.`);
	let claim: VectorClaim;
	try {
		claim = readJson<VectorClaim>(join(root, path));
	} catch (e) {
		throw new Error(`claim: ${path} is not valid JSON: ${(e as Error).message}`);
	}
	const errors: string[] = [];
	if (!claim || typeof claim !== "object" || Array.isArray(claim)) throw new Error(`claim: ${path} must be an object with id, block, clause, stimulus and expected`);
	for (const k of Object.keys(claim)) if (!CLAIM_FIELDS.includes(k)) errors.push(`${k}: unknown field; the fields are ${CLAIM_FIELDS.slice(1).join(", ")}`);
	if (!text(claim.id) || !VALID_VECTOR_ID.test(claim.id)) errors.push("id is required (letters, digits, \"_\", \".\" and \"-\")");
	if (!text(claim.block)) errors.push("block is required: the block directory, relative to the design root");
	if (!text(claim.clause)) errors.push("clause is required: the clause of the specification that gives the expected output. An argument without a clause is not a claim.");
	if (claim.stimulus === undefined || claim.stimulus === null) errors.push("stimulus is required: an argument without a vector is not a proof");
	if (claim.expected === undefined || claim.expected === null) errors.push("expected is required: the output that the clause gives, written before the run");
	if (claim.reading !== undefined && !text(claim.reading)) errors.push("reading must be a text");
	if (claim.unclear !== undefined && !text(claim.unclear)) errors.push("unclear must be a text: the two readings of the clause");
	if (errors.length) throw new Error(`invalid claim ${path}:\n- ${errors.join("\n- ")}`);
	const block = blockPath(root, claim.block);
	// A claim is not a file of record: the attacker does not write into the vectors or the reference of the block.
	if (under(path, join(block, VECTORS_DIR)) || under(path, join(block, "reference"))) throw new Error(`claim: ${path} is in the vectors or the reference of the block. Write a claim file in another directory, for example ${join(block, "claims", `${claim.id}.json`)}. The kernel writes the vector record.`);
	const clauses = loadClauses(root, block);
	let clause: Clause | null = null;
	if (clauses) {
		clause = clauses.list.clauses.find((c) => c.id === claim.clause) ?? null;
		if (!clause) throw new Error(`claim: ${claim.clause} is not a clause of ${clauses.path} (the clauses are ${clauses.list.clauses.map((c) => c.id).join(", ")}). A property that the specification does not state is not a fault of the reference.`);
		if (clause.normative === false) throw new Error(`claim: clause ${claim.clause} of ${clauses.path} is not normative: the reference does not have to do what it says`);
	}
	return { path, claim, block, clause };
}

/**
 * Run a claim: record the claim file as the pass rule, run the reference on its vector, and write the vector record.
 * The status of the record follows from the run and the clause list: "not proven" (the reference gave the expected
 * output), "difference open" (another output; no ruling yet), "proven" (another output, and the claim is a known answer
 * of its clause) or "waiting for owner" (another output, and the claim says that the clause has two readings: a class A
 * decision is recorded). A claim without a result writes no record: its status is "not run".
 */
export async function claimVector(opts: ClaimOptions, now = new Date()): Promise<ClaimOutcome> {
	const root = resolve(opts.root);
	const { path, claim, block, clause } = readClaim(root, opts.claim);
	const bench = readBench(root, block);
	const by = opts.by?.trim() || null;
	const adoption = readAdoption(root, block);
	if (by && adoption && adoption.by === by) throw new Error(`claim: ${by} adopted the reference of ${block} (decision ${adoption.decision}). One party never has two roles for the same block: the author does not attack the reference.`);
	if (existsSync(vectorPath(root, block, claim.id)) || existsSync(rejectedPath(root, block, claim.id))) throw new Error(`claim: the block ${block} has a vector ${claim.id} already. A vector record is not written again: give the claim another id.`);
	const out: ClaimOutcome = { status: "not run", reason: null, vector: null, file: null, experiment: null, result: null, row: null, reversal: null, decision: null, notes: [] };
	const outcome = await runExperiment({
		root,
		adapter: bench.adapter,
		operation: "vectors",
		inputs: { bench: bench.path, vectors: [path] },
		environment: opts.environment,
		purpose: `claim ${claim.id} against clause ${claim.clause} of ${block}`,
		passRule: { file: path, id: `vector:${block}/${claim.id}` },
		signal: opts.signal,
	});
	out.experiment = outcome.experiment;
	out.result = outcome.result;
	const result = outcome.result;
	if (result.status !== "completed") return { ...out, reason: `experiment ${outcome.id} ended with status ${result.status}: ${[...result.errors, ...result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message)].slice(0, 3).join("; ") || "no message"}` };
	const table = result.outputs.find((f) => f.role === "vectors");
	let rows: ClaimRow[] = [];
	try {
		if (table) rows = readJson<{ rows: ClaimRow[] }>(resolve(root, table.path)).rows ?? [];
	} catch {}
	const row = rows.find((r) => r.file === path) ?? null;
	out.row = row;
	if (!row) return { ...out, reason: `experiment ${outcome.id} has no row for ${path}` };
	if (row.status === "not_run") return { ...out, reason: row.reason ?? "the vector did not run" };
	// The expected output that the adapter compared is the one that was recorded before the run.
	const rule = outcome.experiment.pass_rule;
	if (!rule || rule.sha256 !== row.sha256 || result.pass_rule_sha256 !== rule.sha256) return { ...out, reason: `the claim file ${path} changed between the record of the pass rule and the run: the expected output was not fixed before the run` };
	const reference = (result.input_files?.files ?? []).filter((f) => f.role === "reference" || f.role === "bench").map((f) => ({ path: f.path, sha256: f.sha256 }));
	if (!reference.some((f) => bench.sources.includes(normalize(f.path)))) return { ...out, reason: `experiment ${outcome.id} did not record the files of the reference` };
	if (adoption) {
		const changed = reference.filter((f) => adoption.files.some((a) => a.path === f.path && a.sha256 !== f.sha256)).map((f) => f.path);
		if (changed.length) out.notes.push(`The reference of this run is not the adopted version: ${changed.join(", ")} changed after decision ${adoption.decision}.`);
	} else out.notes.push(`The reference of ${block} has no adoption record (simra vector adopt): no decision names the version under attack.`);

	const vector: VectorRecord = {
		schema: VECTOR_SCHEMA,
		id: claim.id,
		block,
		clause: claim.clause,
		stimulus: claim.stimulus,
		expected: claim.expected,
		...(claim.reading ? { reading: claim.reading.trim() } : {}),
		found_by: by,
		created_at: now.toISOString(),
		status: "not proven",
		claim: { path, sha256: rule.sha256 },
		experiment: outcome.id,
		failed_at: null,
		ruling: null,
		decision: null,
		passes_at: null,
	};
	const file = relative(root, vectorPath(root, block, claim.id));
	const write = () => {
		const problems = vectorProblems(vector, claim.id, block);
		if (problems.length) throw new Error(`claim: the vector record is not complete: ${problems.join("; ")}`);
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeJsonAtomic(join(root, file), vector);
	};
	if (row.status === "pass") {
		write();
		return { ...out, status: "not proven", vector, file };
	}
	vector.failed_at = reference;
	const known = clause?.known_answers?.find((k) => stable(k.stimulus) === stable(claim.stimulus) && stable(k.expected) === stable(claim.expected));
	if (known) {
		const rulingBy = `known answer of clause ${claim.clause}${known.source ? ` (${known.source})` : ""}`;
		vector.status = "proven";
		vector.ruling = { outcome: "proven", basis: "rule", by: rulingBy, at: now.toISOString() };
		write();
		return { ...out, status: "proven", vector, file, reversal: reverseAdoption(root, block, claim.id, rulingBy, false, now) };
	}
	if (claim.unclear) {
		const decision = unclearDecision(root, vector, row, claim.unclear, by, now);
		vector.status = "waiting for owner";
		vector.decision = decision.id;
		write();
		return { ...out, status: "waiting for owner", vector, file, decision };
	}
	vector.status = "difference open";
	write();
	return { ...out, status: "difference open", vector, file };
}

/** The class A decision of a clause with two readings. It names the files of the reference: the results on it are not confirmed. */
function unclearDecision(root: string, v: VectorRecord, row: ClaimRow | null, readings: string, by: string | null, now: Date): DecisionRecord {
	const d = row?.first_difference;
	const seen = d ? `cycle ${d.cycle} ${d.output}: the claim expects ${JSON.stringify(d.expected)}, the reference gives ${JSON.stringify(d.got)}` : "the reference gives another output than the claim expects";
	const sources = (v.failed_at ?? []).map((f) => f.path);
	return recordDecision(root, {
		class: "A",
		statement: `Clause ${v.clause} of ${v.block} has two readings, and the documents do not decide: ${readings.trim()}`,
		alternative: "the reading of the reference model as it is",
		why: `vector ${v.id} (experiment ${v.experiment}): ${seen}`,
		reverse: `rule the vector again (simra vector rule ${v.block} ${v.id} proven|not-proven); a result on the reference is judged again after the ruling`,
		evidence: v.experiment ? [v.experiment] : [],
		affects: [...sources.map((ref) => ({ kind: "file" as const, ref })), { kind: "claim" as const, ref: `the reference of ${v.block} does what clause ${v.clause} says` }],
		...(by ? { decided_by: by } : {}),
	}, now);
}

export interface RulingInput {
	outcome: "proven" | "not proven" | "unclear";
	by: string;
	note?: string;
	/** unclear: the two readings of the clause. */
	statement?: string;
	terminal?: boolean;
}

export interface RulingOutcome {
	vector: VectorRecord;
	file: string;
	reversal: Reversal | null;
	decision: DecisionRecord | null;
}

/**
 * The ruling of the judge on a vector with a recorded difference. proven: the clause gives the expected output; the
 * adoption of the reference is reversed. not proven: it does not; the record moves to vectors/rejected. unclear: the
 * clause has two readings; a class A decision waits for the owner. The judge is not the attacker and not the author.
 */
export function ruleVector(root: string, blockDir: string, id: string, input: RulingInput, now = new Date()): RulingOutcome {
	if (!["proven", "not proven", "unclear"].includes(input.outcome)) throw new Error(`ruling is ${JSON.stringify(input.outcome)}, expected proven, not-proven or unclear`);
	if (!text(input.by)) throw new Error("rule: give who rules (by): the owner of the specification");
	if (input.outcome === "unclear" && !text(input.statement)) throw new Error("rule unclear: give the two readings of the clause (statement)");
	const block = blockPath(root, blockDir);
	const entry = readVectors(root, block).entries.find((e) => e.vector.id === id && !e.rejected);
	if (!entry) throw new Error(`rule: the block ${block} has no vector ${id} in ${join(block, VECTORS_DIR)}`);
	const v = entry.vector;
	if (v.status !== "difference open" && v.status !== "waiting for owner") {
		throw new Error(`rule: vector ${id} has the status "${v.status}". A ruling needs a recorded difference without a ruling (difference open, waiting for owner)${v.status === "not proven" ? ": the reference gave the expected output of this vector, so there is nothing to rule on" : ""}.`);
	}
	const by = input.by.trim();
	// A vector that waits for the owner is ruled after the answer of the owner, not before.
	const waits = v.status === "waiting for owner" && v.decision ? listDecisions(root).find((d) => d.id === v.decision) : undefined;
	if (waits && waitsForOwner(waits)) throw new Error(`rule: vector ${id} waits for the owner: class A decision ${waits.id} has no answer. The owner answers first (simra decision answer ${shortId(waits.id)} confirmed|changed|reversed --by <name>).`);
	if (v.found_by && v.found_by === by) throw new Error(`rule: ${by} wrote vector ${id}. One party never has two roles for the same block: the attacker does not judge.`);
	const adoption = readAdoption(root, block);
	if (adoption && adoption.by === by) throw new Error(`rule: ${by} adopted the reference of ${block}. One party never has two roles for the same block: the author does not judge.`);
	const ruling = { basis: "judge" as const, by, at: now.toISOString(), terminal: input.terminal === true, ...(input.note ? { note: input.note.trim() } : {}) };
	const file = entry.file;
	const save = (next: VectorRecord, path = join(root, file)) => {
		const problems = vectorProblems(next, id, block);
		if (problems.length) throw new Error(`rule: the vector record is not complete: ${problems.join("; ")}`);
		mkdirSync(dirname(path), { recursive: true });
		writeJsonAtomic(path, next);
	};
	if (input.outcome === "proven") {
		const next: VectorRecord = { ...v, status: "proven", ruling: { outcome: "proven", ...ruling } };
		save(next);
		return { vector: next, file, reversal: reverseAdoption(root, block, id, by, input.terminal === true, now), decision: null };
	}
	if (input.outcome === "not proven") {
		// The expected output does not follow from the clause: the claim is kept, and it leaves the regression.
		const next: VectorRecord = { ...v, status: "not proven", ruling: { outcome: "not proven", ...ruling } };
		const target = rejectedPath(root, block, id);
		save(next, target);
		unlinkSync(join(root, file));
		return { vector: next, file: relative(root, target), reversal: null, decision: null };
	}
	const decision = unclearDecision(root, v, null, input.statement as string, by, now);
	const next: VectorRecord = { ...v, status: "waiting for owner", decision: decision.id, ruling: { outcome: "specification unclear", ...ruling } };
	save(next);
	return { vector: next, file, reversal: null, decision };
}

/**
 * After a repair: record, for each proven vector that passes in a run of the reference, the files of the reference at
 * which it passes. The run must be a run of the reference on the vector record as it is now, and the reference must
 * differ from the one that failed. It returns the ids of the vectors that got the record, and why the others did not.
 */
export function recordRepair(root: string, blockDir: string, experimentId: string, now = new Date()): { recorded: string[]; skipped: { id: string; reason: string }[] } {
	const block = blockPath(root, blockDir);
	const { experiment, result } = loadExperiment(root, experimentId);
	if (!result || result.status !== "completed") throw new Error(`repaired: experiment ${experimentId} has no completed result`);
	const table = result.outputs.find((f) => f.role === "vectors");
	if (!table) throw new Error(`repaired: experiment ${experimentId} has no table of role vectors`);
	const data = readFileSync(resolve(root, table.path));
	if (sha256(data) !== table.sha256) throw new Error(`repaired: ${table.path} changed after experiment ${experimentId}`);
	const parsed = JSON.parse(data.toString("utf8")) as { model?: string; rows?: ClaimRow[] };
	if (parsed.model !== "reference") throw new Error(`repaired: experiment ${experimentId} (${experiment.adapter.name} ${experiment.operation}) ran the model "${parsed.model}", not the reference`);
	const reference = (result.input_files?.files ?? []).filter((f) => f.role === "reference" || f.role === "bench").map((f) => ({ path: f.path, sha256: f.sha256 }));
	const recorded: string[] = [];
	const skipped: { id: string; reason: string }[] = [];
	for (const e of readVectors(root, block).entries.filter((e) => !e.rejected && e.vector.status === "proven")) {
		const v = e.vector;
		const now256 = sha256(readFileSync(join(root, e.file)));
		const row = (parsed.rows ?? []).find((r) => r.file === e.file && r.sha256 === now256);
		if (!row) skipped.push({ id: v.id, reason: `no row in experiment ${experimentId} on the record as it is now` });
		else if (row.status !== "pass") skipped.push({ id: v.id, reason: `the row is ${row.status.replace("_", " ")}: the reference is not repaired` });
		else if (!reference.some((f) => (v.failed_at ?? []).some((old) => old.path === f.path && old.sha256 !== f.sha256))) skipped.push({ id: v.id, reason: "the reference of the run is the one that failed: no file of it changed" });
		else if (reference.some((f) => hashFiles(root, [f.path])[0].sha256 !== f.sha256)) skipped.push({ id: v.id, reason: "the reference changed after the run" });
		else {
			writeJsonAtomic(join(root, e.file), { ...v, passes_at: { files: reference, experiment: experimentId, at: now.toISOString() } });
			recorded.push(v.id);
		}
	}
	return { recorded, skipped };
}

const marks = (r: Reversal | null, block: string): string[] => {
	if (!r) return [`NOT MARKED: the reference of ${block} has no adoption decision that holds (simra vector adopt), so no result that used the reference is marked. Do not use such a result for a claim.`];
	const results = r.marked.filter((m) => !m.no_result);
	return [
		`ADOPTION REVERSED: decision ${r.decision.id} (the adoption of the reference of ${block}) is reversed. ${results.length} result${results.length === 1 ? "" : "s"} that used the reference ${results.length === 1 ? "is" : "are"} marked DECISION REVERSED:`,
		...results.slice(0, 8).map((m) => `  ${m.kind} ${m.id} (${m.via})`),
		...(results.length > 8 ? [`  ... ${results.length - 8} more (simra decision show ${shortId(r.decision.id)})`] : []),
		"The author repairs the reference and adopts the new version (simra vector adopt). The vector stays in the regression.",
	];
};

/** What the author of a claim reads: the status of the vector, the difference, and what happens next. */
export function formatClaim(o: ClaimOutcome): string {
	const id = o.experiment?.id;
	if (o.status === "not run" || !o.vector) {
		return [`claim: NOT RUN. No vector record was written. ${o.reason ?? ""}`.trim(), ...(id ? [`experiment ${id}`] : []), "A claim without a recorded run of the reference is not a proof."].join("\n");
	}
	const v = o.vector;
	const d = o.row?.first_difference;
	const lines = [`vector ${v.id} of ${v.block}, clause ${v.clause}: ${v.status}`, `record: ${o.file}`, `experiment ${id}: the reference ran on the vector; pass rule ${v.claim?.path} sha256:${v.claim?.sha256.slice(0, 12)} (recorded before the run)`];
	if (d) lines.push(`difference: cycle ${d.cycle} ${d.output}: expected ${JSON.stringify(d.expected)}, the reference gave ${JSON.stringify(d.got)}`);
	if (v.status === "not proven") lines.push("The reference gave the expected output of the claim. This vector shows no fault. It stays in the regression of the block.");
	if (v.status === "difference open") lines.push("The reference gave another output. This is not yet a proven fault: the judge rules if the clause gives the expected output.", `The judge (the owner of the specification) rules with: simra vector rule ${v.block} ${v.id} proven|not-proven|unclear --by <name>`, "Report the vector as a difference that waits for the ruling.");
	if (v.status === "proven") lines.push(`PROVEN: the claim is a known answer of clause ${v.clause} (${v.ruling?.by}). The reference has a fault.`, ...marks(o.reversal, v.block));
	if (v.status === "waiting for owner" && o.decision) lines.push(`The clause has two readings: class A decision ${o.decision.id} waits for the owner. The vector waits. Do not report it as a fault of the reference; report it as a finding about the specification.`);
	lines.push(...o.notes);
	return lines.join("\n");
}

export function formatRuling(o: RulingOutcome): string {
	const v = o.vector;
	const lines = [`vector ${v.id} of ${v.block}, clause ${v.clause}: ${v.status} (ruling ${v.ruling?.outcome} by ${v.ruling?.by})`, `record: ${o.file}`];
	if (v.status === "proven") lines.push(...marks(o.reversal, v.block));
	if (v.ruling?.outcome === "not proven") lines.push("The expected output of the claim does not follow from the clause. The claim is kept in vectors/rejected. It is not part of the regression.");
	if (o.decision) lines.push(`Class A decision ${o.decision.id} waits for the owner: the clause has two readings. The vector waits.`, `The owner answers with: simra decision answer ${shortId(o.decision.id)} confirmed|changed|reversed --by <name>. Then rule the vector again.`);
	return lines.join("\n");
}

/** The workflow of an attacker session. The pi extension gives it to a session (/attack); `simra vector protocol` prints it. */
export function attackerProtocol(block = "<block>"): string {
	return [
		`Attack on the reference model of ${block}. Your role is the attacker: you try to show, with a vector, that the reference does not do what the specification says. You do not repair the reference, and you do not judge.`,
		`1. Read the specification and its clauses (${block}/clauses.json when it is there), the reference (${block}/reference/) and its bench (${block}/reference/bench.json: the inputs with their domain, the outputs, the timing of a cycle). Do not change the specification, the reference, the bench or a record in ${block}/vectors.`,
		"2. For each normative clause, write vectors that would show a reference that reads the clause in another way: the bounds, the ties of a rounding, two operations in the same cycle, the first cycle after the reset.",
		`3. Write each vector as a claim file outside ${block}/vectors and ${block}/reference, for example ${block}/claims/<id>.json: {"id", "block", "clause", "stimulus", "expected", "reading"}. Take the expected output from the text of the clause, by hand or with your own computation, and write it before the reference runs. Do not take it from an output of the reference or of the netlist.`,
		"4. Run each claim with claim_vector (command line: simra vector claim <file> --by <your name>). The kernel records the claim file and its hash as the pass rule, runs the reference on the vector, and writes the vector record.",
		"5. Read the status. not proven: the reference gave your expected output. difference open: the reference gave another output; the judge rules. proven: the claim is a known answer of the clause list. waiting for owner: the clause has two readings (give them in the field \"unclear\" of the claim; a class A decision is recorded, and the vector waits).",
		"6. Not a proof, so do not report it as a fault: an argument without a vector; a difference between the netlist and the reference (that is the equivalence check); a vector outside the input domain; a property that no clause states.",
		`7. Report each vector with its status and its experiment id, and the table of the tool vectors (simra vectors ${block}): for each normative clause the count of vectors, or "not run". An attack that found nothing does not show that the reference is right.`,
	].join("\n");
}
