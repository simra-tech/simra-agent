// The vector gate (gates.vectors of requirements.json): the regression of a block on its vectors of record.
//
//   "gates": { "vectors": { "block": "sat", "experiments": { "reference": "vec_ref", "netlist": "vec_net" } } }
//
// Each entry of experiments names a model of the block and the experiment of the file that runs it on the vectors (an
// adapter operation that writes a table of role "vectors", for example iverilog vectors). The gate gives one row for
// each model: every vector record of <block>/vectors must have a row with a result in the run of this check, on the
// record file as it is now. A vector of record without such a row makes the gate row not run: the count of the adapter
// alone cannot show that every vector of record ran. A vector with a difference fails the row. A vector that waits for
// a ruling (difference open, waiting for owner) keeps the row from a pass. With a clause list, the gate gives one row
// for each normative clause: a clause without a vector that ran on the reference is not run, never left out.

import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { readJson, type ResultRecord } from "./records.ts";
import type { RequirementsFile, VerdictRow } from "./requirements.ts";
import { sha256File } from "./runner.ts";
import { blockPath, CLAUSES_FILE, clauseTable, type ClauseList, loadClauses, readVectors, type VectorEntry } from "./vectors.ts";

export interface VectorsGate {
	/** The block directory, relative to the design root. */
	block: string;
	/** For each model of the block (for example reference, netlist): the experiment of the file that runs it on the vectors. */
	experiments: Record<string, string>;
	/** The clause list, relative to the design root (default: <block>/clauses.json when it is there). false: no clause rows. */
	clauses?: string | false;
}

/** The clause file the gate plans to read. An absent default list gives no clause rows. */
export function vectorClauseFile(root: string, gate?: VectorsGate): string | null {
	if (!gate || gate.clauses === false) return null;
	if (gate.clauses !== undefined) return relative(root, resolve(root, gate.clauses));
	const path = resolve(root, gate.block, CLAUSES_FILE);
	return existsSync(path) ? relative(root, path) : null;
}

/** One row of the table that the adapter writes (role "vectors"). */
interface TableRow {
	id: string;
	file: string;
	sha256: string | null;
	status: "pass" | "fail" | "not_run";
	reason?: string | null;
	first_difference?: { cycle: number; output: string; expected: unknown; got: unknown } | null;
}

/** The problems of gates.vectors in a requirements file. An empty list means valid, or no such gate. */
export function validateVectorsGate(file: RequirementsFile): string[] {
	if (!file.gates || !("vectors" in file.gates)) return [];
	const g = file.gates.vectors as VectorsGate | undefined;
	const errors: string[] = [];
	if (!g || typeof g !== "object" || Array.isArray(g)) return ["gates.vectors: must be an object with block and experiments"];
	for (const k of Object.keys(g)) if (!["block", "experiments", "clauses"].includes(k)) errors.push(`gates.vectors.${k}: unknown field; the fields are block, experiments and clauses`);
	if (typeof g.block !== "string" || !g.block) errors.push("gates.vectors: block is required (the block directory, relative to the design root)");
	if (g.clauses !== undefined && g.clauses !== false && (typeof g.clauses !== "string" || !g.clauses)) errors.push("gates.vectors: clauses must be the path of a clause list, or false");
	const models = g.experiments && typeof g.experiments === "object" && !Array.isArray(g.experiments) ? Object.entries(g.experiments) : [];
	if (!models.length) errors.push("gates.vectors: experiments must name at least one model and its experiment, for example {\"reference\": \"vec_ref\"}");
	const requirements = Array.isArray(file.requirements) ? file.requirements : [];
	for (const [model, name] of models) {
		if (typeof name !== "string" || !file.experiments?.[name]) {
			errors.push(`gates.vectors.experiments.${model}: experiment "${String(name)}" is not defined`);
			continue;
		}
		// The gate reads the run of this check. A requirement without conditions makes the check run the experiment.
		if (!requirements.some((r) => r?.experiment === name && r.conditions === undefined)) {
			errors.push(`gates.vectors.experiments.${model}: no requirement without conditions reads experiment "${name}", so the check would not run it. Add a requirement, for example {"id": "vectors_${model}", "experiment": "${name}", "measurement": "vectors_failed", "op": "<=", "limit": 0}`);
		}
	}
	return errors;
}

const openStatus = (e: VectorEntry) => e.vector.status === "difference open" || e.vector.status === "waiting for owner";
const list = (ids: string[], max = 6) => `${ids.slice(0, max).join(", ")}${ids.length > max ? ` and ${ids.length - max} more` : ""}`;

/** The rows of the table of a run, or the reason why there are none. The table must still have the hash of the record. */
function tableRows(root: string, run: { id: string; result: ResultRecord }): { rows: TableRow[] } | { reason: string } {
	if (run.result.status !== "completed") return { reason: `experiment ${run.id} ended with status ${run.result.status}` };
	const files = run.result.outputs.filter((f) => f.role === "vectors");
	if (files.length !== 1) return { reason: `experiment ${run.id} has ${files.length} tables of role vectors` };
	const path = resolve(root, files[0].path);
	try {
		if (sha256File(path) !== files[0].sha256) return { reason: `${files[0].path} changed after experiment ${run.id}` };
		const table = readJson<{ rows?: TableRow[] }>(path);
		if (!Array.isArray(table.rows)) return { reason: `${files[0].path} has no rows` };
		return { rows: table.rows };
	} catch (e) {
		return { reason: `${files[0].path}: ${(e as Error).message}` };
	}
}

/**
 * The rows of the vector gate: one for each model, then one for each normative clause of the clause list. runOf gives
 * the run of an experiment of the file in this check (without a condition), or null when the check did not run it.
 */
export function vectorsGateRows(file: RequirementsFile, root: string, runOf: (experiment: string) => { id: string; result: ResultRecord } | null, waiting?: string): VerdictRow[] {
	const gate = file.gates?.vectors as VectorsGate | undefined;
	if (!gate) return [];
	const out: VerdictRow[] = [];
	const base = (name: string, measurement: string, experiment: string | null): VerdictRow => ({
		requirement: `gate vectors ${name}`, condition: null, measurement, op: "<=", limit: 0, value: null, unit: null, margin: null, margin_rel: null,
		status: "not_run", experiment, reason: null, at: null, gate: { name: "vectors", stage: name, covered_by: [] },
	});
	if (waiting) return [...Object.keys(gate.experiments), "clauses"].map((name) => ({
		...base(name, "vector regression", null), reason: waiting,
	}));
	let block: string;
	let vectors: ReturnType<typeof readVectors>;
	try {
		block = blockPath(root, gate.block);
		vectors = readVectors(root, block);
	} catch (e) {
		return [{ ...base(gate.block, "vectors of record that do not pass", null), reason: (e as Error).message }];
	}
	const live = vectors.entries.filter((e) => !e.rejected);
	/** For each model: the status of each vector of record in the run of this check ("pass", "fail", or null: no result). */
	const results = new Map<string, Map<string, "pass" | "fail" | null>>();
	for (const [model, name] of Object.entries(gate.experiments)) {
		const run = runOf(name);
		const row = { ...base(model, `vectors of record of ${block} that do not pass on the ${model}`, run?.id ?? null), gate: { name: "vectors", stage: model, covered_by: file.requirements.filter((r) => r.experiment === name).map((r) => r.id) } };
		const seen = new Map<string, "pass" | "fail" | null>();
		results.set(model, seen);
		if (vectors.unreadable.length) {
			out.push({ ...row, reason: `${vectors.unreadable.length} vector record${vectors.unreadable.length === 1 ? "" : "s"} cannot be read (${list(vectors.unreadable.map((u) => u.file))}): a record that is not read can hide a proven fault` });
			continue;
		}
		if (!live.length) {
			out.push({ ...row, reason: `${join(block, "vectors")} has no vector record: a regression on zero vectors shows nothing` });
			continue;
		}
		if (!run) {
			out.push({ ...row, reason: `experiment "${name}" did not run in this check` });
			continue;
		}
		const table = tableRows(root, run);
		if ("reason" in table) {
			out.push({ ...row, reason: table.reason });
			continue;
		}
		const missing: string[] = [];
		const notRun: string[] = [];
		const failed: string[] = [];
		for (const e of live) {
			let now: string | null = null;
			try {
				now = sha256File(join(root, e.file));
			} catch {}
			// The row of this record: the same file with the same bytes as now.
			const found = table.rows.find((r) => r.file === e.file && r.sha256 === now);
			if (!found) {
				seen.set(e.vector.id, null);
				missing.push(e.vector.id);
			} else if (found.status === "not_run") {
				seen.set(e.vector.id, null);
				notRun.push(`${e.vector.id} (${found.reason ?? "no reason"})`);
			} else {
				seen.set(e.vector.id, found.status);
				if (found.status === "fail") {
					const d = found.first_difference;
					const what = e.vector.status === "proven" ? "a proven fault, not repaired" : openStatus(e) ? `${e.vector.status}, no ruling` : "it passed when it was recorded";
					failed.push(`${e.vector.id} (${what}${d ? `: cycle ${d.cycle} ${d.output} expected ${JSON.stringify(d.expected)} got ${JSON.stringify(d.got)}` : ""})`);
				}
			}
		}
		const open = live.filter(openStatus).map((e) => e.vector.id);
		if (failed.length) {
			out.push({ ...row, value: failed.length, margin: -failed.length, status: "fail", reason: `${failed.length} of ${live.length} vectors fail: ${list(failed, 4)}` });
		} else if (missing.length || notRun.length) {
			const parts = [missing.length ? `${missing.length} vector${missing.length === 1 ? "" : "s"} of record without a row in experiment ${run.id} on the record file as it is now (${list(missing)}): the experiment must read ${join(block, "vectors")}` : null, notRun.length ? `${notRun.length} not run: ${list(notRun, 4)}` : null];
			out.push({ ...row, reason: parts.filter(Boolean).join("; ") });
		} else if (open.length) {
			out.push({ ...row, reason: `${open.length} vector${open.length === 1 ? "" : "s"} wait${open.length === 1 ? "s" : ""} for a ruling (${list(open)}): the reference passes the expected output of a claim that no judge confirmed` });
		} else {
			out.push({ ...row, value: 0, margin: 0, status: "pass", reason: `${live.length} vector${live.length === 1 ? "" : "s"} of record pass` });
		}
	}
	// The clause rows: the vectors that ran on the reference (the model "reference", else the first model).
	if (gate.clauses === false) return out;
	let clauses: { path: string; list: ClauseList } | null = null;
	try {
		clauses = loadClauses(root, block, gate.clauses === undefined ? undefined : gate.clauses);
	} catch (e) {
		return [...out, { ...base("clauses", `vectors for each clause of ${gate.clauses ?? join(block, CLAUSES_FILE)}`, null), op: ">=", limit: 1, reason: (e as Error).message }];
	}
	if (!clauses) {
		// Without a clause list there is no clause row. A named list that is not there is an error above.
		return out;
	}
	const model = "reference" in gate.experiments ? "reference" : Object.keys(gate.experiments)[0];
	const seen = results.get(model) ?? new Map();
	const table = clauseTable(clauses.list, vectors);
	for (const c of table.rows.filter((r) => r.normative)) {
		const ids = live.filter((e) => e.vector.clause === c.clause && seen.get(e.vector.id) != null).map((e) => e.vector.id);
		const row = { ...base(`clause ${c.clause}`, `vectors of clause ${c.clause} with a result on the ${model}`, runOf(gate.experiments[model])?.id ?? null), op: ">=" as const, limit: 1, gate: { name: "vectors", stage: `clause ${c.clause}`, covered_by: [] } };
		if (ids.length) out.push({ ...row, value: ids.length, margin: ids.length - 1, status: "pass", reason: list(ids) });
		else out.push({ ...row, value: 0, margin: -1, reason: `no vector of clause ${c.clause} has a result on the ${model}: the clause is not run` });
	}
	for (const u of table.unknown) out.push({ ...base(`clause ${u.clause}`, `clause of vector ${u.vector}`, null), op: ">=", limit: 1, reason: `vector ${u.vector} cites clause ${u.clause}, which ${clauses.path} does not have: a property that the specification does not state is not a clause` });
	return out;
}
