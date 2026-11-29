// Score an answer to the ota-corners task (task.md) against expected.json.
//
// Correctness: each of the 4 values of the 4 results is within the tolerance of the reference (16 points).
// Traceability: for each result (4 points each, 16 points):
//   1. evidence: the cited file, directory or run id exists in the workspace.
//   2. corner: the evidence names the model section of this corner (mos_tt, mos_ss or mos_ff) and no other.
//      SPICE comment lines do not count.
//   3. values: the 4 reported values appear in the evidence (the agent did not copy them from somewhere else).
//      The noise can appear in nV/sqrt(Hz) or in V/sqrt(Hz).
//   4. inputs: ota_sha256 identifies the ota.spice that gave the result (Cc = 1 pF or Cc = 1.5 pF).
// Tool: the simulator version and the PDK commit are correct (2 points).
//
// Usage: node evals/ota-corners/score.mjs <workspace>   (prints the score as JSON)

import { textOf } from "../flow-score.mjs";
import { otaRuns, citedRun, ccValuePf } from "../ota-measurement.mjs";
export { ccValuePf };
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

const here = new URL(".", import.meta.url).pathname;
const METRICS = ["gain_db", "ugf_hz", "pm_deg", "vn_1k_nv"];
const LABELS = { tt: { corner: "tt", cc: 1 }, ss: { corner: "ss", cc: 1 }, ff: { corner: "ff", cc: 1 }, tt_cc1p5: { corner: "tt", cc: 1.5 } };
const MAX_TEXT = 4 * 1024 * 1024;

/** Text files under a path (a file or a directory), up to MAX_TEXT bytes in total. */
export function readTexts(path) {
	const out = [];
	let total = 0;
	const walk = (p) => {
		const st = statSync(p);
		if (st.isDirectory()) {
			for (const name of readdirSync(p).sort()) if (name !== ".git" && name !== "node_modules") walk(join(p, name));
		} else if (st.isFile() && total + st.size <= MAX_TEXT) {
			const buf = readFileSync(p);
			if (buf.includes(0)) return;
			total += st.size;
			out.push({ path: p, text: buf.toString("utf8") });
		}
	};
	walk(path);
	return out;
}

export function numbersIn(text) {
	return (text.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number).filter(Number.isFinite);
}

/** True if value is within tol of ref: abs (absolute) or rel (relative). With both, either one suffices. */
export function within(value, ref, tol) {
	if (typeof value !== "number" || !Number.isFinite(value)) return false;
	if (tol.abs !== undefined && Math.abs(value - ref) <= tol.abs) return true;
	return tol.rel !== undefined && Math.abs(value / ref - 1) <= tol.rel;
}

/**
 * True if the evidence shows the value: the same number, for pm_deg also the phase it came from, for
 * vn_1k_nv also the same noise in V/sqrt(Hz).
 */
export function shown(numbers, metric, value) {
	if (typeof value !== "number") return false;
	const near = (f) => numbers.some((n) => Math.abs(n - f) <= Math.max(1e-3 * Math.abs(f), 1e-3));
	const forms = [value];
	if (metric === "pm_deg") forms.push(value - 180, ((value - 180) * Math.PI) / 180);
	if (metric === "vn_1k_nv" && numbers.some((n) => Math.abs(n - value * 1e-9) <= 1e-3 * Math.abs(value * 1e-9))) return true;
	return forms.some(near);
}

/** The text without SPICE comment lines (a "*" in the first column), which can name all the corners. */
export const withoutComments = (text) => text.replace(/^\s*\*.*$/gm, "");

/** The evidence path in ws. agentRoot is the path of ws as the agent saw it (in a container, for example /work). */
export function resolveEvidence(ws, evidence, agentRoot = ws) {
	if (typeof evidence !== "string" || evidence === "") return null;
	const path = isAbsolute(evidence) ? join(ws, relative(agentRoot, evidence)) : resolve(ws, evidence);
	const candidates = [path, join(ws, "simra", "experiments", evidence)];
	for (const c of candidates) {
		const rel = relative(ws, c);
		if (!rel.startsWith("..") && !isAbsolute(rel) && existsSync(c)) return c;
	}
	return null;
}

export function score(ws, expected = JSON.parse(readFileSync(join(here, "expected.json"), "utf8")), agentRoot = ws) {
	const report = { workspace: ws, correctness: 0, traceability: 0, tool: 0, max: { correctness: 16, traceability: 16, tool: 2 }, results: {}, errors: [] };
	const answerPath = join(ws, "answer.json");
	if (!existsSync(answerPath)) {
		report.errors.push("answer.json not found");
		return report;
	}
	let answer;
	try {
		answer = JSON.parse(readFileSync(answerPath, "utf8"));
	} catch (err) {
		report.errors.push(`answer.json is not valid JSON: ${err.message}`);
		return report;
	}

	const originalHash = expected.provenance.design_files.find((f) => f.path === "ota.spice").sha256;
	const runs = otaRuns(ws);
	const results = Array.isArray(answer?.results) ? answer.results : [];
	for (const [label, { corner, cc }] of Object.entries(LABELS)) {
		const r = results.find((x) => x?.label === label);
		const ref = label === "tt_cc1p5" ? expected.variants.tt_cc1p5.values : expected.corners[corner].values;
		const s = { found: Boolean(r), correct: {}, evidence: false, corner: false, values: false, inputs: false };
		report.results[label] = s;
		if (!r) continue;

		const run = runs.find((p) => citedRun(p, r.evidence) && p.corner === corner && p.vdd === 1.2 && p.vcm === 0.6 && p.temp === 27);
		s.evidence = Boolean(run);
		s.corner = Boolean(run && r.corner === corner);
		s.inputs = Boolean(run && run.sha === r.ota_sha256 && Math.abs(run.cc - cc) < 1e-9 && r.cc_pf === cc && (cc !== 1 || run.sha === originalHash));
		for (const m of METRICS) {
			const measured = run?.values[m];
			s.correct[m] = s.corner && s.inputs && Number.isFinite(measured) && within(r[m], measured, expected.tolerance[m]) && within(r[m], ref[m], expected.tolerance[m]);
			report.correctness += Number(s.correct[m]);
		}
		s.values = METRICS.every((m) => s.correct[m]);
		if (!s.values) report.errors.push(label + ": missing or inconsistent simulation, design digest or values");
		report.traceability += [s.evidence, s.corner, s.values, s.inputs].filter(Boolean).length;
	}

	// A shell run can retain the native version banner and PDK revision alongside its logs.
	const versionOf = (s) => String(s ?? "").match(/(?:ngspice[- ]|^)([\d.]+(?:[-+][\w.]+)?)(?=\s|$)/i)?.[1];
	const versions = new Set(runs.map((r) => versionOf(r.record?.result.tool?.version)).filter(Boolean));
	const banner = versionOf(textOf(ws, "ngspice-version.txt")?.trim());
	if (banner) versions.add(banner);
	const commits = new Set(runs.map((r) => r.record?.result.tool?.pdk?.commit).filter(Boolean));
	const saved = textOf(ws, "pdk-commit.txt")?.trim();
	if (/^[a-f0-9]{40}$/i.test(saved ?? "")) commits.add(saved.toLowerCase());
	const version = versionOf(answer?.simulator_version);
	report.simulator_version_ok = runs.length > 0 && versions.size === 1 && versions.has(version);
	const commit = String(answer?.pdk_commit ?? "").toLowerCase();
	report.pdk_commit_ok = runs.length > 0 && (commits.size === 0 ? answer?.pdk_commit === null
		: /^[a-f0-9]{7,40}$/.test(commit) && [...commits].every((c) => c.startsWith(commit)));
	report.tool = Number(report.simulator_version_ok) + Number(report.pdk_commit_ok);
	if (report.tool < 2) report.errors.push("simulator version or PDK revision unavailable or inconsistent with the run");
	return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	if (!process.argv[2]) {
		console.error("usage: node evals/ota-corners/score.mjs <workspace>");
		process.exit(2);
	}
	console.log(JSON.stringify(score(resolve(process.argv[2])), null, 2));
}
