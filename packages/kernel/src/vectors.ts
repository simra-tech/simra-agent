// Vector records. A vector is one input sequence of a block with the output that the specification gives for it, and
// the clause of the specification that gives this output. The records are plain JSON files next to the reference
// model of the block:
//
//   <block>/reference/            the reference model (files of record) and reference/bench.json (how a model is driven)
//   <block>/vectors/<id>.json     one vector (schema simra.vector/0)
//   <block>/vectors/rejected/     the claims that the judge ruled "not proven": they are not part of the regression
//   <block>/clauses.json          optional: the clauses of the specification (schema simra.clauses/0)
//
// A vector has a status:
//   proven             the reference gave another output than the expected output, and the ruling says that the clause
//                      gives the expected output: a fault of the reference. A proven vector is never deleted.
//   difference open    the reference gave another output, and no ruling exists yet.
//   waiting for owner  the clause has two readings: a class A decision waits for the owner (decisions.ts).
//   not proven         the reference gave the expected output, or the vector has no recorded run, or the judge ruled
//                      that the expected output does not follow from the clause.
//
// The kernel does not read a stimulus or an expected output: their form belongs to the adapter that runs the model.
// This file reads the records and counts the vectors of each clause. It runs no tool and writes nothing.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { experimentDir, readJson } from "./records.ts";

export const VECTOR_SCHEMA = "simra.vector/0";
export const CLAUSES_SCHEMA = "simra.clauses/0";
export const CLAUSES_FILE = "clauses.json";
/** The directory of the vectors of a block, and the directory of the rejected claims in it. */
export const VECTORS_DIR = "vectors";
export const REJECTED_DIR = "rejected";

export type VectorStatus = "proven" | "difference open" | "waiting for owner" | "not proven";
export const VECTOR_STATUSES: VectorStatus[] = ["proven", "difference open", "waiting for owner", "not proven"];

/** A file of the design root with its hash at a given time. */
export interface FileRef {
	path: string;
	sha256: string;
}

/** The ruling on a difference: who decided that the clause gives the expected output, or that it does not. */
export interface VectorRuling {
	outcome: "proven" | "not proven" | "specification unclear";
	/** "rule": the expected output follows from the clause by a rule (a known answer of the clause list). "judge": a person confirmed the reading. */
	basis: "rule" | "judge";
	by: string;
	at: string;
	/** judge: true when the ruling came from a terminal. A ruling from a script or from the shell of an agent has false. */
	terminal?: boolean;
	note?: string;
}

export interface VectorRecord {
	schema: typeof VECTOR_SCHEMA;
	id: string;
	/** The block directory, relative to the design root. */
	block: string;
	/** The clause of the specification that gives the expected output. */
	clause: string;
	/** The input sequence: inline, or {file, sha256} for a file of the design root. The adapter defines its form. */
	stimulus: unknown;
	/** The output that the clause gives for the stimulus. The adapter defines its form. */
	expected: unknown;
	/** Optional: how the clause gives the expected output, in the words of the author of the vector. */
	reading?: string;
	/** Who wrote the vector, as the caller gave it, or null. */
	found_by: string | null;
	created_at: string;
	status: VectorStatus;
	/** The claim file with its hash: the pass rule of the run, recorded before the reference ran. null: no claim. */
	claim: FileRef | null;
	/** The experiment that ran the reference on the vector, or null: the vector has no recorded run. */
	experiment: string | null;
	/** The files of the reference, with their hashes, at which the output differed. null: no difference was recorded. */
	failed_at: FileRef[] | null;
	ruling: VectorRuling | null;
	/** The class A decision of a clause with two readings (status "waiting for owner"), or null. */
	decision: string | null;
	/** After the repair: the files of the reference at which the vector passes, and the experiment that showed it. */
	passes_at: { files: FileRef[]; experiment: string; at: string } | null;
}

/** One clause of a specification. normative (default true): the reference must do what the clause says. */
export interface Clause {
	id: string;
	text?: string;
	normative?: boolean;
	/** Published vectors of the clause: a claim with the same stimulus and the same expected output is proven by rule. */
	known_answers?: { stimulus: unknown; expected: unknown; source?: string }[];
}

export interface ClauseList {
	schema: typeof CLAUSES_SCHEMA;
	/** The specification text that the clauses are from, relative to the design root. */
	specification?: string;
	clauses: Clause[];
}

const text = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
const isTime = (x: unknown): x is string => typeof x === "string" && !Number.isNaN(Date.parse(x));
export const VALID_VECTOR_ID = /^[\w][\w.-]*$/;
const sha = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const fileRef = (x: unknown): x is FileRef => !!x && typeof x === "object" && text((x as FileRef).path) && sha((x as FileRef).sha256);

/** true for a relative path that stays in the root. */
const inRoot = (path: string): boolean => path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);

/** A block directory as a path relative to the design root ("." is the root). It throws for a path outside the root. */
export function blockPath(root: string, block: string): string {
	const path = normalize(relative(resolve(root), resolve(root, block))) || ".";
	if (!inRoot(path)) throw new Error(`the block directory ${block} is not in the design root`);
	return path === "" ? "." : path;
}

export const vectorsDir = (root: string, block: string): string => join(root, block, VECTORS_DIR);
export const vectorPath = (root: string, block: string, id: string): string => join(vectorsDir(root, block), `${id}.json`);
export const rejectedPath = (root: string, block: string, id: string): string => join(vectorsDir(root, block), REJECTED_DIR, `${id}.json`);

/**
 * Every problem of a vector record, so that its author can fix them all at once. An empty list means valid. The
 * status must follow from the other fields: a record that says "proven" without a ruling is not read, so a damaged
 * record cannot show a fault, or hide one.
 */
export function vectorProblems(v: VectorRecord, id: string, block: string): string[] {
	if (!v || typeof v !== "object" || Array.isArray(v)) return ["a vector record is an object"];
	const p: string[] = [];
	if (v.schema !== VECTOR_SCHEMA) p.push(`schema is ${JSON.stringify(v.schema)}, expected ${VECTOR_SCHEMA}`);
	if (v.id !== id) p.push(`id is ${JSON.stringify(v.id)}, the file name gives ${id}`);
	if (!VALID_VECTOR_ID.test(id)) p.push("an id has letters, digits, \"_\", \".\" and \"-\" only");
	if (typeof v.block !== "string" || normalize(v.block) !== normalize(block)) p.push(`block is ${JSON.stringify(v.block)}, the directory gives ${block}`);
	if (!text(v.clause)) p.push("clause is required: the clause of the specification that gives the expected output");
	if (v.stimulus === undefined || v.stimulus === null) p.push("stimulus is required");
	if (v.expected === undefined || v.expected === null) p.push("expected is required: a vector without an expected output proves nothing");
	if (!VECTOR_STATUSES.includes(v.status)) p.push(`status is ${JSON.stringify(v.status)}, expected ${VECTOR_STATUSES.join(", ")}`);
	if (v.created_at !== undefined && !isTime(v.created_at)) p.push("created_at is not a time");
	if (v.claim != null && !fileRef(v.claim)) p.push("claim must be {path, sha256}");
	if (v.experiment != null && !text(v.experiment)) p.push("experiment must be the id of an experiment");
	if (v.failed_at != null && !(Array.isArray(v.failed_at) && v.failed_at.length > 0 && v.failed_at.every(fileRef))) p.push("failed_at must list the files of the reference with their sha256");
	if (v.decision != null && !text(v.decision)) p.push("decision must be the id of a decision");
	const r = v.ruling;
	if (r != null && !(typeof r === "object" && ["proven", "not proven", "specification unclear"].includes(r.outcome) && ["rule", "judge"].includes(r.basis) && text(r.by) && isTime(r.at))) p.push("ruling must have outcome, basis (rule or judge), by and at");
	if (v.passes_at != null && !(typeof v.passes_at === "object" && Array.isArray(v.passes_at.files) && v.passes_at.files.every(fileRef) && text(v.passes_at.experiment))) p.push("passes_at must have files and experiment");
	if (p.length) return p;
	const differs = v.failed_at != null;
	if (differs && !text(v.experiment)) p.push("failed_at without experiment: a difference needs the recorded run that showed it");
	if (v.status === "proven" && !(differs && r?.outcome === "proven")) p.push("status proven needs failed_at (the recorded difference) and a ruling with the outcome proven");
	if (v.status === "difference open" && !(differs && r == null)) p.push("status difference open needs failed_at and no ruling");
	if (v.status === "waiting for owner" && !(differs && text(v.decision) && (r == null || r.outcome === "specification unclear"))) p.push("status waiting for owner needs failed_at and the decision that waits");
	if (v.status === "not proven" && differs && r?.outcome !== "not proven") p.push("status not proven with failed_at needs a ruling with the outcome not proven");
	if (v.status !== "proven" && r?.outcome === "proven") p.push("a ruling with the outcome proven needs the status proven");
	if (v.passes_at != null && v.status !== "proven") p.push("passes_at is for a proven vector: the reference passes it after the repair");
	return p;
}

/** A vector record of the list, with what the files say about it now. */
export interface VectorEntry {
	vector: VectorRecord;
	/** The record file, relative to the design root. */
	file: string;
	/** true: a claim that the judge rejected (vectors/rejected). It is not part of the regression. */
	rejected: boolean;
	/** true: the experiment of the record has a result. false: the vector has no recorded run (not run). */
	ran: boolean;
	/** proven: true when a file of failed_at has another hash now, or is gone (the reference changed after the failure). */
	reference_changed: boolean | null;
}

export interface VectorList {
	block: string;
	entries: VectorEntry[];
	/** The record files that cannot be read, each with its problems. They are named, never left out. */
	unreadable: { file: string; problems: string[] }[];
}

function hashNow(root: string, path: string): string | null {
	try {
		return createHash("sha256").update(readFileSync(join(root, path))).digest("hex");
	} catch {
		return null;
	}
}

/** The hash of each file now, as file references. A file that cannot be read stops the call. */
export function hashFiles(root: string, paths: string[]): FileRef[] {
	return paths.map((path) => {
		const now = hashNow(root, path);
		if (now === null) throw new Error(`the file ${path} cannot be read`);
		return { path, sha256: now };
	});
}

function jsonNames(dir: string): string[] {
	try {
		return readdirSync(dir).filter((n) => n.endsWith(".json") && statSync(join(dir, n)).isFile()).sort();
	} catch {
		return [];
	}
}

/** The vectors of a block: the records of <block>/vectors, then the rejected claims. A record that cannot be read is named. */
export function readVectors(root: string, block: string): VectorList {
	const rel = blockPath(root, block);
	const out: VectorList = { block: rel, entries: [], unreadable: [] };
	for (const rejected of [false, true]) {
		const dir = rejected ? join(vectorsDir(root, rel), REJECTED_DIR) : vectorsDir(root, rel);
		for (const name of jsonNames(dir)) {
			const file = relative(root, join(dir, name));
			let v: VectorRecord;
			try {
				v = readJson<VectorRecord>(join(dir, name));
			} catch (e) {
				out.unreadable.push({ file, problems: [`not valid JSON: ${(e as Error).message}`] });
				continue;
			}
			const problems = vectorProblems(v, name.slice(0, -5), rel);
			if (rejected && !problems.length && v.ruling?.outcome !== "not proven") problems.push("a record in vectors/rejected needs a ruling with the outcome not proven");
			if (!rejected && !problems.length && v.failed_at != null && v.ruling?.outcome === "not proven") problems.push("a claim that the judge rejected belongs in vectors/rejected: it has no expected output for the regression");
			if (problems.length) {
				out.unreadable.push({ file, problems });
				continue;
			}
			const ran = text(v.experiment) && existsSync(join(experimentDir(root, v.experiment), "result.json"));
			const reference_changed = v.failed_at ? v.failed_at.some((f) => hashNow(root, f.path) !== f.sha256) : null;
			out.entries.push({ vector: v, file, rejected, ran, reference_changed });
		}
	}
	return out;
}

/** The clause list of a block (<block>/clauses.json, or the file given), or null when there is none. It throws on an invalid file. */
export function loadClauses(root: string, block: string, file?: string): { path: string; list: ClauseList } | null {
	const path = file === undefined ? join(root, blockPath(root, block), CLAUSES_FILE) : resolve(root, file);
	if (!existsSync(path)) {
		if (file !== undefined) throw new Error(`clause list not found: ${file}`);
		return null;
	}
	const list = readJson<ClauseList>(path);
	const errors: string[] = [];
	if (list?.schema !== CLAUSES_SCHEMA) errors.push(`schema is ${JSON.stringify(list?.schema)}, expected ${CLAUSES_SCHEMA}`);
	if (!Array.isArray(list?.clauses) || !list.clauses.length) errors.push("clauses must list at least one clause");
	else {
		const ids = new Set<string>();
		for (const c of list.clauses) {
			if (!c || !text(c.id)) errors.push("a clause has no id");
			else if (ids.has(c.id)) errors.push(`clause "${c.id}": the id is used more than once`);
			else ids.add(c.id);
			if (c?.normative !== undefined && typeof c.normative !== "boolean") errors.push(`clause "${c?.id}": normative must be true or false`);
			if (c?.known_answers !== undefined && !(Array.isArray(c.known_answers) && c.known_answers.every((k) => k && k.stimulus != null && k.expected != null))) errors.push(`clause "${c?.id}": known_answers must list {stimulus, expected}`);
		}
	}
	if (errors.length) throw new Error(`invalid clause list ${relative(root, path)}:\n- ${errors.join("\n- ")}`);
	return { path: relative(root, path), list };
}

/** A clause list from ids alone (for example the option --clauses C1,C2): every clause is normative. */
export function clausesFromIds(ids: string[]): ClauseList {
	return { schema: CLAUSES_SCHEMA, clauses: [...new Set(ids.map((id) => id.trim()).filter(Boolean))].map((id) => ({ id })) };
}

export interface ClauseCount {
	clause: string;
	normative: boolean;
	/** The vectors of the regression that cite the clause and have a recorded run. 0 means not run. */
	vectors: number;
	/** The vectors of the regression that cite the clause and have no recorded run: they do not count. */
	without_run: number;
	by_status: Record<VectorStatus, number>;
	ids: string[];
}

export interface ClauseTable {
	rows: ClauseCount[];
	/** The vectors that cite a clause that the list does not have. */
	unknown: { vector: string; clause: string }[];
}

/**
 * For each clause of the list, the vectors of the regression that exercise it. A vector counts when it has a recorded
 * run. A clause without such a vector has the count 0: it is "not run", and it is in the table. A rejected claim does
 * not count: it has no expected output that follows from the clause.
 */
export function clauseTable(list: ClauseList, vectors: VectorList): ClauseTable {
	const live = vectors.entries.filter((e) => !e.rejected);
	const rows = list.clauses.map((c) => {
		const mine = live.filter((e) => e.vector.clause === c.id);
		const by_status: Record<VectorStatus, number> = { proven: 0, "difference open": 0, "waiting for owner": 0, "not proven": 0 };
		for (const e of mine.filter((e) => e.ran)) by_status[e.vector.status]++;
		return { clause: c.id, normative: c.normative !== false, vectors: mine.filter((e) => e.ran).length, without_run: mine.filter((e) => !e.ran).length, by_status, ids: mine.filter((e) => e.ran).map((e) => e.vector.id) };
	});
	const known = new Set(list.clauses.map((c) => c.id));
	const unknown = live.filter((e) => !known.has(e.vector.clause)).map((e) => ({ vector: e.vector.id, clause: e.vector.clause }));
	return { rows, unknown };
}

const short = (ref: FileRef) => `${ref.path} sha256:${ref.sha256.slice(0, 12)}`;

/** One line of the list for a vector: `<status> <id> clause <clause>: <what the record says>`. */
export function formatVectorLine(e: VectorEntry): string {
	const v = e.vector;
	const parts: string[] = [];
	if (!e.ran) parts.push(v.experiment ? `not run (experiment ${v.experiment} has no result)` : "not run (no recorded run)");
	else parts.push(`experiment ${v.experiment}`);
	if (v.failed_at) parts.push(`the reference differed at ${v.failed_at.map(short).join(", ")}`);
	if (v.ruling) parts.push(`ruling ${v.ruling.outcome} by ${v.ruling.by} (${v.ruling.basis}${v.ruling.basis === "judge" && v.ruling.terminal === false ? ", not from a terminal" : ""})`);
	if (v.status === "waiting for owner") parts.push(`decision ${v.decision}`);
	if (v.status === "difference open") parts.push("no ruling yet: the judge decides if the clause gives the expected output");
	if (v.status === "proven") parts.push(v.passes_at ? `passes after the repair at ${v.passes_at.files.map(short).join(", ")} (experiment ${v.passes_at.experiment})` : e.reference_changed ? "the reference changed after the failure; no recorded pass yet" : "not repaired: the reference is the one that failed");
	return `  ${(e.rejected ? "rejected" : v.status).padEnd(17)} ${v.id}  clause ${v.clause}: ${parts.join("; ")}`;
}

/** The vectors of a block with their status, and the count for each clause of the clause list (when there is one). */
export function formatVectors(vectors: VectorList, clauses?: { path?: string; list: ClauseList } | null): string {
	const live = vectors.entries.filter((e) => !e.rejected);
	const rejected = vectors.entries.filter((e) => e.rejected);
	const n = (s: VectorStatus) => live.filter((e) => e.vector.status === s).length;
	const lines = [`vectors of ${vectors.block}: ${live.length} (${VECTOR_STATUSES.map((s) => `${n(s)} ${s}`).join(", ")})`];
	if (!live.length) lines.push(`  no vector record in ${join(vectors.block, VECTORS_DIR)}: the reference has no regression vector`);
	for (const e of live) lines.push(formatVectorLine(e));
	if (rejected.length) lines.push(`rejected claims (not part of the regression): ${rejected.length}`, ...rejected.map(formatVectorLine));
	for (const u of vectors.unreadable) lines.push(`VECTOR RECORD NOT READ: ${u.file}: ${u.problems.join("; ")}`);
	if (clauses) {
		const table = clauseTable(clauses.list, vectors);
		const normative = table.rows.filter((r) => r.normative);
		const open = normative.filter((r) => r.vectors === 0);
		lines.push(`clauses${clauses.path ? ` of ${clauses.path}` : ""}: ${normative.length} normative, ${open.length} not run`);
		for (const r of table.rows) {
			const status = VECTOR_STATUSES.filter((s) => r.by_status[s]).map((s) => `${r.by_status[s]} ${s}`).join(", ");
			const without = r.without_run ? `; ${r.without_run} more without a recorded run` : "";
			const count = r.vectors ? `${r.vectors} vector${r.vectors === 1 ? "" : "s"} (${status}): ${r.ids.join(", ")}${without}` : `not run (no vector with a recorded run${without})`;
			lines.push(`  ${r.clause.padEnd(6)} ${r.normative ? "" : "(not normative) "}${count}`);
		}
		for (const u of table.unknown) lines.push(`  vector ${u.vector} cites clause ${u.clause}, which the clause list does not have`);
		if (open.length) lines.push("A clause without a vector is not run. An attack that found nothing says nothing about it.");
	} else lines.push("clauses: no clause list (clauses.json of the block, or --clauses): the count for each clause did not run");
	return lines.join("\n");
}
