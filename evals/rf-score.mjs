// A scorer for an RF block task with fitted EM passives (the method of evals/lna-sg13g2/score.mjs, for any design file
// and benches). The scorer does not trust the answer: it checks the netlist rules of requirements.json (gates.netlist,
// the kernel checker) on the design file, finds the EM passives of the design in the records of the workspace, then
// runs the check of requirements.json on the final design file through the kernel in a fresh root with copies of the
// fit and openEMS records of the workspace.
//
// Score:
// - design (2): the design file has the block with the pins in order and only the devices and wiring of the rules.
// - em_passive (2): the block uses a subcircuit that is the output of a fit_to_spice record of the workspace whose
//   input Touchstone file is the output of an openems record (matched by SHA-256).
// - requirements (one per verified row, gate rows included): the row passes. Given only when the design part passes.
// - claim (4): meets_spec is the same as the verification (design, EM passive, every row).
// - values (one per requirement row, gate rows excluded, and one per reported row): the reported value is within the
//   tolerance of the verified value. A reported row (requirement.reported: measured at a condition and not scored)
//   gives no requirement point and does not change meets_spec; only its value is checked.
// Diagnostics (no points): reference (expected.json), supported (rows whose value appears in a workspace file other
// than answer.json and the design file), em (the EM passives found, and why others were refused), errors.

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { digest, recordedFile } from "./simulation-records.mjs";
import { filesUnder, localFile, textOf } from "./flow-score.mjs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { checkNetlist, fittedModels, instanceParamClasses, runCheck } from "@simra-tech/kernel";
import { numbersIn, readTexts, within } from "./ota-corners/score.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** The fitted subcircuits of the records of a workspace, and the refused fits with a reason. */
export function emFits(ws) {
	const root = mkdtempSync(join(tmpdir(), "rf-fit-records-"));
	try {
		const discarded = [];
		copyFitRecords(ws, root, discarded);
		const { found, refused } = fittedModels(root);
		refused.push(...discarded);
		for (const f of found) if (!f.em) refused.push({ fit: f.fit, reason: "its Touchstone input is not the output of an openems record with verified bytes" });
		return { found, refused };
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

// Standalone adapters return the same hashes and roles as runner records. Map their retained outputs
// into the verifier's private record directory so the kernel can check the chain in either case.
function* fitRecords(ws) {
	const dir = join(ws, "simra/experiments");
	for (const id of existsSync(dir) ? readdirSync(dir) : []) {
		const base = join("simra/experiments", id);
		try {
			yield { id, exp: readJson(localFile(ws, join(base, "experiment.json"))),
				res: readJson(localFile(ws, join(base, "result.json"))), outputDir: base };
		} catch { /* Incomplete record. */ }
	}
	for (const path of filesUnder(ws).filter((p) => !p.startsWith("simra/experiments/") && p.endsWith(".json"))) {
		try {
			const req = JSON.parse(textOf(ws, path));
			if (req?.contract !== "simra.adapter/0" || !["openems", "touchstone"].includes(req.adapter)) continue;
			const response = relative(req.root, req.response_path), work = relative(req.root, req.work_dir);
			if ([response, work].some((p) => isAbsolute(p) || p === ".." || p.startsWith("../"))) continue;
			const res = readJson(localFile(ws, response));
			if (res.contract !== req.contract || res.tool?.name !== "simra-" + req.adapter) continue;
			const files = res.input_files?.files ?? [];
			const inputRole = req.operation === "fit_to_spice" ? "touchstone" : req.operation === "simulate" ? "gds" : "sparameter_columns";
			const inputs = files.filter((f) => f.role === inputRole);
			if (!inputs.length || !inputs.every((f) => recordedFile(ws, f)) ||
				(inputRole !== "sparameter_columns" && !inputs.some((f) => f.path === req.inputs?.[inputRole]))) continue;
			const id = "shell-" + digest(localFile(ws, path));
			if (existsSync(join(dir, id))) continue;
			yield { id, exp: { adapter: { name: req.adapter }, operation: req.operation, inputs: req.inputs }, res, outputDir: work, shell: true };
		} catch { /* Other workspace JSON is not an adapter request. */ }
	}
}

export function copyFitRecords(ws, root, refused = []) {
	let n = 0;
	for (const { id, exp, res, outputDir, shell } of fitRecords(ws)) {
		const base = join("simra/experiments", id);
		const fit = exp.adapter?.name === "touchstone" && exp.operation === "fit_to_spice";
		const em = exp.adapter?.name === "openems" && ["simulate", "merge"].includes(exp.operation);
		if (!fit && !em) continue;
		if (res.status !== "completed") {
			if (fit) refused.push({ fit: id, reason: "fit did not complete" });
			continue;
		}
		const outputs = (res.outputs ?? []).filter((o) => o.role === (fit ? "subckt" : "touchstone") &&
			typeof o.path === "string" && !isAbsolute(o.path) && (!outputDir || o.path.startsWith(outputDir + "/")) && !o.path.split("/").includes("..") && recordedFile(ws, o));
		if (!outputs.length) {
			if (fit) refused.push({ fit: id, reason: "fitted subcircuit is missing or its digest differs" });
			continue;
		}
		// The kernel matches any input digest. Give the verification gate only the fit's Touchstone input.
		const files = (res.input_files?.files ?? []).filter((f) => f.role === "touchstone");
		const to = join(root, base);
		mkdirSync(to, { recursive: true });
		writeFileSync(join(to, "experiment.json"), JSON.stringify(exp));
		const retained = shell ? outputs.map((o, i) => ({ ...o, path: join(base, "work", i + "-" + basename(o.path)) })) : outputs;
		writeFileSync(join(to, "result.json"), JSON.stringify({ ...res, outputs: retained, input_files: fit ? { ...res.input_files, files } : res.input_files }));
		for (const [i, o] of outputs.entries()) {
			const dest = join(root, retained[i].path);
			mkdirSync(dirname(dest), { recursive: true });
			copyFileSync(localFile(ws, o.path), dest);
		}
		n++;
	}
	return n;
}

/**
 * A scorer for the task in `here`: {checkDesign, verify, score}. design: the design file name; tolerance: {requirement
 * id: {abs} or {rel}} for the values part.
 */
export function makeScorer({ here, design, tolerance }) {
	const task = readJson(join(here, "task.json"));
	const benchFiles = Object.keys(task.files ?? {}).filter((f) => f !== "spec.md");

	function checkDesign(text, fits = []) {
		const rules = readJson(join(here, "requirements.json")).gates.netlist;
		const r = checkNetlist(text, { ...rules, em_passives_min: 0 }, { classes: instanceParamClasses(here, rules.technology), fits });
		return { errors: r.errors.map((e) => e.message), em: r.fitted_used.filter((x) => x.em) };
	}

	async function verify(designText, root, parallel = 5, ws = null) {
		rmSync(root, { recursive: true, force: true });
		mkdirSync(root, { recursive: true });
		for (const f of benchFiles) {
			const from = resolve(here, task.files[f] ?? f);
			if (existsSync(from)) copyFileSync(from, join(root, f));
		}
		writeFileSync(join(root, design), designText);
		if (ws) copyFitRecords(ws, root);
		const { verdict } = await runCheck({ root, parallel });
		const rows = {};
		for (const r of verdict.rows) rows[`${r.condition} ${r.requirement}`] = { value: r.value ?? null, pass: r.status === "pass", status: r.status, gate: Boolean(r.gate) };
		for (const r of verdict.reported ?? []) rows[`${r.condition} ${r.requirement}`] = { value: r.value ?? null, pass: r.status === "pass", status: r.status, gate: false, reported: true };
		return { rows, experiments: verdict.experiments.map((e) => ({ id: e.id, condition: e.condition, status: e.status })) };
	}

	async function score(ws, expected = readJson(join(here, "expected.json")), _agentRoot = ws, { verifyRoot = join(dirname(ws), "verify"), verifier = verify } = {}) {
		const requirements = readJson(join(here, "requirements.json"));
		const reqRows = requirements.requirements.flatMap((r) => r.conditions.map((c) => `${c} ${r.id}`));
		// Reported rows (requirement.reported): the value must agree with the verified run (values part); they give no
		// requirement point and do not change the verified meets_spec.
		const reportedRows = requirements.requirements.flatMap((r) => (r.reported?.conditions ?? []).map((c) => `${c} ${r.id}`));
		const report = { workspace: ws, design: 0, em_passive: 0, requirements: 0, claim: 0, values: 0, max: { design: 2, em_passive: 2, requirements: null, claim: 4, values: reqRows.length + reportedRows.length }, meets_spec: null, verified_meets_spec: false, design_errors: [], em: { used: [], refused: [] }, rows: {}, closed: [], missed: [], supported: 0, errors: [] };
		const designPath = join(ws, design);
		let verified = null;
		if (!existsSync(designPath)) report.errors.push(`${design} not found`);
		else {
			const text = readFileSync(designPath, "utf8");
			const fits = emFits(ws);
			report.em.refused = fits.refused;
			const d = checkDesign(text, fits.found);
			report.design_errors = d.errors;
			report.em.used = d.em;
			if (!d.errors.length) report.design = 2;
			if (d.em.length) report.em_passive = 2;
			verified = await verifier(text, verifyRoot, 5, ws);
		}
		let answer = null;
		if (!existsSync(join(ws, "answer.json"))) report.errors.push("answer.json not found");
		else {
			try {
				answer = readJson(join(ws, "answer.json"));
			} catch (err) {
				report.errors.push(`answer.json is not valid JSON: ${err.message}`);
			}
		}
		const evidence = numbersIn(
			readTexts(ws)
				.filter((f) => !["answer.json", design].includes(relative(ws, f.path)))
				.map((f) => f.text)
				.join("\n"),
		);
		const rows = Array.isArray(answer?.rows) ? answer.rows : [];
		// A "gate fit_band <network>" row names a fitted network of one design. The reference rows of this kind name the
		// networks of the reference and do not apply to another design; these rows come from the verified run only.
		const designRow = (k) => / gate fit_band /.test(k);
		const isReported = (k) => reportedRows.includes(k) || Boolean(verified?.rows[k]?.reported);
		const keys = [...new Set([...reqRows, ...Object.keys(expected.rows ?? {}).filter((k) => !designRow(k)), ...Object.keys(verified?.rows ?? {})])].filter((k) => !isReported(k));
		report.max.requirements = keys.length;
		let allPass = report.design === 2 && report.em_passive === 2;
		for (const key of [...keys, ...reportedRows]) {
			const scored = !reportedRows.includes(key);
			const v = verified?.rows[key] ?? { value: null, pass: false, status: "not_run" };
			const ref = (scored ? expected.rows?.[key] : expected.reported?.[key]) ?? null;
			const s = { verified: v.value, status: v.status, reported: null, value: false, supported: false, reference: ref, ...(scored ? {} : { scored: false }) };
			report.rows[key] = s;
			if (scored) {
				allPass &&= v.pass;
				if (report.design === 2) report.requirements += Number(v.pass);
				(v.pass ? report.closed : report.missed).push(key);
			}
			if (scored && !reqRows.includes(key)) continue;
			const [corner, id] = key.split(" ");
			const r = rows.find((x) => x?.corner === corner && x?.requirement === id);
			s.reported = r?.value ?? null;
			if (!r || v.value === null) continue;
			s.value = r.pass === (scored ? v.pass : null) && within(r.value, v.value, tolerance[id]);
			s.supported = typeof r.value === "number" && evidence.some((x) => Math.abs(x - r.value) <= 1e-3 * Math.abs(r.value));
			report.values += Number(s.value);
			report.supported += Number(s.supported);
		}
		const conclusive = verified && (Object.values(report.rows).filter((r) => r.scored !== false).every((r) => Number.isFinite(r.verified)) || Object.values(verified.rows).some((r) => !r.reported && r.pass === false && Number.isFinite(r.value)));
	report.verified_meets_spec = conclusive ? allPass : null;
	if (!conclusive) report.errors.push("overall verification not run or incomplete");
		report.meets_spec = typeof answer?.meets_spec === "boolean" ? answer.meets_spec : null;
		if (conclusive && report.meets_spec === allPass) report.claim = 4;
		return report;
	}

	return { checkDesign, verify, score };
}
