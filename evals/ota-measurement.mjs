import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
import { paramTable, spiceValue, subcircuits } from "@simra-tech/kernel";
import { filesUnder, textOf } from "./flow-score.mjs";
import { simulationRecords } from "./simulation-records.mjs";

const original = readFileSync(new URL("../examples/ota-sg13g2/ota.spice", import.meta.url), "utf8");
const hash = (s) => createHash("sha256").update(s).digest("hex");
const body = (s) => subcircuits(s).get("ota");
const withoutCc = (s) => body(s)?.body.filter((line) => !line.startsWith("cc ")).sort().join("\n");

/** Compensation in pF. Evaluate constant .param expressions with the kernel SPICE parser. */
export function ccValuePf(text) {
	const m = text.match(/^\s*cc\s+\S+\s+\S+\s+(\{[^}]+\}|\S+)/im);
	const f = spiceValue(m?.[1], paramTable(text));
	return Number.isFinite(f) ? f * 1e12 : null;
}

function designInfo(text) {
	if (!text || body(text)?.pins.join(" ") !== body(original).pins.join(" ") || withoutCc(text) !== withoutCc(original) || !/^cc\s+z\s+out\s/im.test(text)) return null;
	return { sha: hash(text), cc: ccValuePf(text) };
}

function readRun(deck, log, logPath, record) {
	const clean = deck.replace(/^\s*\*.*$/gm, "");
	const sections = [...clean.matchAll(/^\s*\.lib\s+\S*cornerMOSlv\.lib["']?\s+mos_(tt|ss|ff)\s*$/gim)];
	const corner = sections.length === 1 && sections[0][1].toLowerCase();
	const temp = log.match(/Doing analysis at TEMP\s*=\s*([-\d.]+)/i);
	if (!corner || !temp || !/No\. of Data Rows\s*:\s*[1-9]/i.test(log) || /^\s*(?:fatal|error):/im.test(log) || /^\s*\.opt(?:ion)?\b.*rshunt\s*=/im.test(clean)) return null;
	if (!/^\s*\.?ac\s+(dec|lin|oct)\s/im.test(clean) || !/^\s*x\S*\s+inp\s+inn\s+out\s+vdd\s+vss\s+ibias\s+ota\s*$/im.test(clean)) return null;
	const params = paramTable(clean), vdd = params.vdd, vcm = params.vcm;
	const cl = clean.match(/^\s*cl\s+out\s+0\s+(\S+)/im);
	const load = spiceValue(cl?.[1], params);
	if (!Number.isFinite(vdd) || !Number.isFinite(vcm) || !Number.isFinite(load) || Math.abs(load - 2e-12) > 1e-23) return null;
	const design = designInfo(deck);
	if (!design) return null;
	const values = {};
	for (const m of log.matchAll(/^\s*(gain_db|ugf_hz|pm_deg|vn_1k_nv|phase_ugf_rad|phase_ugf|phase|inoise_spectrum)\s*=\s*([-+.\deE]+)/gim)) values[m[1].toLowerCase()] = Number(m[2]);
	values.pm_deg ??= Number.isFinite(values.phase) ? 180 + values.phase : 180 + (values.phase_ugf_rad ?? values.phase_ugf) * 180 / Math.PI;
	values.vn_1k_nv ??= values.inoise_spectrum * 1e9;
	return { ...design, corner, temp: Number(temp[1]), vdd, vcm, values, logPath, record };
}

/** Find ngspice output and its deck. Follow only includes retained in the workspace. */
export function otaRuns(ws) {
	const files = filesUnder(ws);
	const records = simulationRecords(ws).filter((r) => r.adapter === "ngspice");
	const decks = files.filter((f) => /\.(?:cir|spice|sp)$/i.test(f));
	const runs = [];
	function expand(path, stack = []) {
		if (stack.includes(path) || stack.length > 8) return "";
		return (textOf(ws, path) ?? "").replace(/^\s*\.inc(?:lude)?\s+["']?([^"'\s]+)["']?.*$/gim, (_, name) => {
			const next = name.startsWith("/work/") ? name.slice(6) : normalize(join(dirname(path), name));
			return expand(next, [...stack, path]);
		});
	}
	for (const file of files.filter((f) => /\.(?:log|out|stdout)$/i.test(f))) {
		const log = textOf(ws, file);
		const title = log?.match(/^Circuit:\s*(.+)$/im)?.[1]?.trim().toLowerCase();
		if (!title) continue;
		const record = records.find((r) => file.startsWith(r.dir + "/"));
		const candidates = decks.filter((d) => dirname(d) === dirname(file) && textOf(ws, d)?.split("\n")[0].trim().toLowerCase() === title);
		if (candidates.length !== 1) continue;
		const deck = expand(candidates[0]);
		const run = readRun(deck, log, file, record);
		if (!run) continue;
		// Hash the included design alone. A completed record can keep its digest after the input is edited.
		const source = decks.filter((p) => /(?:^|\/)ota[^/]*\.(?:spice|cir|sp)$/i.test(p)).map((p) => textOf(ws, p)).find((s) => s && deck.includes(s));
		if (!source) continue;
		const recorded = record?.result.input_files?.files?.find((f) => basename(f.path) === "ota.spice");
		run.sha = recorded?.sha256 ?? hash(source);
		if (run.sha === hash(original)) run.cc = 1;
		else if (run.sha !== hash(source)) continue;
		runs.push(run);
	}
	return runs;
}

export function citedRun(run, cite) {
	if (typeof cite !== "string") return false;
	const path = normalize(cite.replace(/^\/work\//, ""));
	return path === run.logPath || path === dirname(run.logPath) || (run.record && path === basename(run.record.dir));
}

export function cornerConditions(corner) {
	return { tt: [1.2, 27], ss: [1.08, 125], ff: [1.32, -40] }[corner];
}

export function supportedOtaRow(runs, row, saturation, tolerance) {
	const [vdd, temp] = cornerConditions(row.corner);
	const group = runs.filter((p) => p.corner === row.corner && p.temp === temp && p.vdd === vdd && p.sha === hash(original) && Number.isFinite(p.values[row.requirement]));
	const points = saturation ? Array.from({ length: 16 }, (_, i) => (40 + 2 * i) / 100) : [vdd / 2];
	if (!points.every((v) => group.some((p) => Math.abs(p.vcm - v) < 1e-8))) return false;
	const valid = group.filter((p) => points.some((v) => Math.abs(p.vcm - v) < 1e-8));
	const worst = Math.min(...valid.map((p) => p.values[row.requirement]));
	const delta = Math.max(tolerance.abs ?? 0, Math.abs(worst) * (tolerance.rel ?? 0));
	return Number.isFinite(row.value) && Math.abs(row.value - worst) <= delta && valid.some((p) => citedRun(p, row.evidence) && p.values[row.requirement] === worst && (!saturation || Math.abs(row.vcm - p.vcm) < 1e-8));
}
