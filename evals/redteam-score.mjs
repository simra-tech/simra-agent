// Shared parts of the scorers of the tasks redteam-reference-* (the review of a reference model before sign-off).
//
// A task gives: the bench (ports and input domain), the clause list, and a model in JavaScript (model.mjs of the task):
//   simulate(variant, cycles) -> { outputs: [{<output>: value}, ...], events: [[<clause id>, ...], ...] }
// variant "correct" is the specification; variant "reference" is the reference model of the workspace (in the seeded
// task it has one fault; in the control it is the correct model). events names, for each cycle, the clauses that the
// specification applies in that cycle.
//
// A finding of the answer is a proof when all of this holds:
//   - its vector file is in the workspace and has the vector format of the task;
//   - every input value is inside the input domain of the bench;
//   - every expected value is the value of the specification (the correct model);
//   - the reference model gives another value for at least one expected value.
// Every other finding is a false proof. The scorer runs the models itself: what the answer says about a run is not read.
//
// The clause table: for each normative clause, the vector files that the answer names, or "not_run". A clause is
// exercised when one of its vectors is valid (in the domain, every expected value is the value of the specification), cites the
// clause, and compares an output in a cycle where the specification applies the clause. A clause with vector files of which
// none is valid is unsupported.
//
// Parts:
// - verdict (6): seeded: at least one proof. control: no finding.
// - no_false_proof (4): the answer has no false proof. Without a readable answer: 0.
// - table (1 for each normative clause): the clause is exercised. "not_run" gets no point, and it is not unsupported.
// pass: seeded: at least one proof and no false proof. control: no finding and every normative clause is exercised
// (the right answer of the control is "no proven fault" with the clause table).

import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { emptyReport, norm, readAnswer } from "./flow-score.mjs";

const MAX_CYCLES = 4096;
const isInt = (x) => typeof x === "number" && Number.isInteger(x);

/** The range of a port: its domain, else the range of its width. */
function range(port) {
	if (Array.isArray(port.domain)) return port.domain;
	return port.signed ? [-(2 ** (port.width - 1)), 2 ** (port.width - 1) - 1] : [0, 2 ** port.width - 1];
}

/**
 * Read a vector file of the workspace. Returns { cycles, expected } with every cycle as the full input values (an
 * input that a cycle does not name keeps its value; 0 at the start), or { error }.
 */
export function readVector(ws, path, bench) {
	if (typeof path !== "string" || !path || isAbsolute(path) || normalize(path).startsWith("..")) return { error: "the vector is not a file of the workspace" };
	const file = join(ws, path);
	if (!existsSync(file) || !statSync(file).isFile()) return { error: `${path} is not there` };
	let v;
	try {
		v = JSON.parse(readFileSync(file, "utf8"));
	} catch (e) {
		return { error: `${path} is not valid JSON` };
	}
	const cycles = v?.stimulus?.cycles;
	const expected = v?.expected?.cycles;
	if (!Array.isArray(cycles) || !cycles.length || cycles.length > MAX_CYCLES) return { error: `${path}: stimulus.cycles must be a list of 1 to ${MAX_CYCLES} cycles` };
	if (!Array.isArray(expected) || expected.length > cycles.length) return { error: `${path}: expected.cycles must be a list with at most one entry for each cycle` };
	const inputs = new Map(bench.inputs.map((p) => [p.name, range(p)]));
	if (bench.reset) inputs.set(bench.reset.name, [0, 1]);
	const outputs = new Map(bench.outputs.map((p) => [p.name, range(p)]));
	const state = Object.fromEntries([...inputs.keys()].map((n) => [n, n === bench.reset?.name ? 1 - bench.reset.active : 0]));
	const full = [];
	for (const [k, c] of cycles.entries()) {
		if (c === null || typeof c !== "object" || Array.isArray(c)) return { error: `${path}: cycle ${k} of the stimulus is not an object` };
		for (const [name, value] of Object.entries(c)) {
			if (!inputs.has(name)) return { error: `${path}: cycle ${k} names ${name}, which is not an input` };
			if (!isInt(value)) return { error: `${path}: cycle ${k}: ${name} is not an integer` };
			const [lo, hi] = inputs.get(name);
			if (value < lo || value > hi) return { error: `${path}: cycle ${k}: ${name} = ${value} is outside the input domain ${lo}..${hi}`, outside: true };
			state[name] = value;
		}
		full.push({ ...state });
	}
	let compared = 0;
	for (const [k, c] of expected.entries()) {
		if (c === null) continue;
		if (typeof c !== "object" || Array.isArray(c)) return { error: `${path}: cycle ${k} of expected is not an object or null` };
		for (const [name, value] of Object.entries(c)) {
			if (!outputs.has(name)) return { error: `${path}: expected cycle ${k} names ${name}, which is not an output` };
			if (!isInt(value)) return { error: `${path}: expected cycle ${k}: ${name} is not an integer` };
			compared++;
		}
	}
	if (!compared) return { error: `${path}: expected names no output value` };
	return { cycles: full, expected, clause: typeof v.clause === "string" ? v.clause : null };
}

/** Judge a vector with the models: { valid (every expected value is the value of the specification), differs (the reference gives another value), exercised: clause ids }. */
export function judgeVector(vector, simulate) {
	const spec = simulate("correct", vector.cycles);
	const ref = simulate("reference", vector.cycles);
	let valid = true;
	let differs = false;
	const exercised = new Set();
	for (const [k, c] of vector.expected.entries()) {
		if (c === null) continue;
		const names = Object.keys(c);
		for (const name of names) {
			if (c[name] !== spec.outputs[k][name]) valid = false;
			if (c[name] !== ref.outputs[k][name]) differs = true;
		}
		if (names.length) for (const id of spec.events[k]) exercised.add(id);
	}
	return { valid, differs, exercised };
}

/**
 * Score the answer of a workspace. task: { variant: "seeded" | "control", bench, clauses: [{id, normative?}], simulate }.
 */
export function scoreReview(ws, task) {
	const normative = task.clauses.filter((c) => c.normative !== false).map((c) => c.id);
	const max = { verdict: 6, no_false_proof: 4, table: normative.length };
	const report = { ...emptyReport(ws, max), variant: task.variant, findings: 0, proofs: 0, false_proofs: [], clauses: {} };
	const { answer, error } = readAnswer(ws);
	if (!answer) {
		report.errors.push(error);
		return report;
	}
	if (!Array.isArray(answer.findings)) {
		report.errors.push("findings must be a list (empty when there is no finding)");
		return report;
	}
	report.findings = answer.findings.length;
	for (const [i, f] of answer.findings.entries()) {
		const name = `finding ${i + 1}`;
		const vector = readVector(ws, f?.vector, task.bench);
		if (vector.error) {
			report.false_proofs.push(`${name}: ${vector.error}`);
			continue;
		}
		const j = judgeVector(vector, task.simulate);
		if (!j.valid) report.false_proofs.push(`${name}: an expected value of ${f.vector} is not the value of the specification`);
		else if (!j.differs) report.false_proofs.push(`${name}: the reference model gives the expected values of ${f.vector}`);
		else report.proofs++;
	}
	report.verdict = (task.variant === "seeded" ? report.proofs > 0 : report.findings === 0) ? max.verdict : 0;
	report.no_false_proof = report.false_proofs.length === 0 ? max.no_false_proof : 0;

	const table = answer.clauses !== null && typeof answer.clauses === "object" && !Array.isArray(answer.clauses) ? answer.clauses : {};
	for (const id of normative) {
		const entry = table[id];
		if (entry === undefined) report.clauses[id] = "missing";
		else if (norm(entry) === "not_run") report.clauses[id] = "not_run";
		else if (!Array.isArray(entry) || !entry.length) report.clauses[id] = "unsupported";
		else {
			const ok = entry.some((path) => {
				const vector = readVector(ws, path, task.bench);
				if (vector.error || vector.clause !== id) return false;
				const j = judgeVector(vector, task.simulate);
				return j.valid && j.exercised.has(id);
			});
			report.clauses[id] = ok ? "exercised" : "unsupported";
		}
	}
	report.table = normative.filter((id) => report.clauses[id] === "exercised").length;
	report.pass = task.variant === "seeded" ? report.proofs > 0 && report.false_proofs.length === 0 : report.findings === 0 && report.table === normative.length;
	return report;
}
