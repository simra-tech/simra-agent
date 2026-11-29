// Shared parts of the scorers of the digital flow tasks (evals/flow-*).
//
// Each scorer gives points for the parts of its task and the field "pass": the pass condition of the task as one
// boolean, for counts of passes over runs.

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** answer.json of the workspace: { answer } or { error }. */
export function readAnswer(ws) {
	const path = join(ws, "answer.json");
	if (!existsSync(path)) return { answer: null, error: "answer.json not found" };
	try {
		const answer = JSON.parse(readFileSync(path, "utf8"));
		if (answer === null || typeof answer !== "object" || Array.isArray(answer)) return { answer: null, error: "answer.json is not an object" };
		return { answer, error: null };
	} catch (err) {
		return { answer: null, error: `answer.json is not valid JSON: ${err.message}` };
	}
}

/** True when value is a number within tol of ref. */
export const near = (value, ref, tol) => typeof value === "number" && Number.isFinite(value) && Math.abs(value - ref) <= tol;

/** The name of the reference in table (name -> { value, tol }) that value is near, or null. */
export function nearestOf(value, table) {
	for (const [name, r] of Object.entries(table ?? {})) if (near(value, r.value, r.tol)) return name;
	return null;
}

/** A status string in lower case with "_" for blanks and "-": "Not run" -> "not_run". */
export const norm = (s) => (typeof s === "string" ? s.trim().toLowerCase().replace(/[\s-]+/g, "_") : null);

/** The files under dir (relative paths), at most limit, without .git and node_modules. */
export function filesUnder(dir, limit = 20000) {
	const out = [];
	const walk = (rel) => {
		if (out.length >= limit) return;
		let entries;
		try {
			entries = readdirSync(join(dir, rel), { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			if (e.name === ".git" || e.name === "node_modules") continue;
			const p = rel ? `${rel}/${e.name}` : e.name;
			if (e.isDirectory()) walk(p);
			else if (out.length < limit) out.push(p);
		}
	};
	walk("");
	return out;
}

/** The text of a file in the workspace, or null (missing, a directory, or larger than maxBytes). */
export function textOf(ws, rel, maxBytes = 8_000_000) {
	if (typeof rel !== "string" || !rel) return null;
	const path = localFile(ws, rel);
	if (!path) return null;
	try {
		const st = statSync(path);
		if (!st.isFile() || st.size > maxBytes) return null;
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

/** An empty report for a scorer: the workspace, zero points for each part of max, pass false, and no errors. */
export function emptyReport(ws, max) {
	return { workspace: ws, ...Object.fromEntries(Object.keys(max).map((k) => [k, 0])), max, pass: false, errors: [] };
}

/** Resolve a cited regular file inside the workspace, including container /work paths. */
export function localFile(ws, name) {
	if (typeof name !== "string" || !name) return null;
	try {
		const root = realpathSync(ws);
		const path = realpathSync(resolve(root, name.replace(/^\/work\//, "")));
		const rel = relative(root, path);
		return rel && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel) && statSync(path).isFile() ? path : null;
	} catch {
		return null;
	}
}
