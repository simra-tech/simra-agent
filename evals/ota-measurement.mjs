import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, normalize } from "node:path";
import { logicalLines, paramTable, spiceValue, subcircuits } from "@simra-tech/kernel";
import { filesUnder, localFile, textOf } from "./flow-score.mjs";
import { recordedFile, simulationRecords } from "./simulation-records.mjs";
import { printSweep, wrdataPoints, wrdataTarget } from "./ngspice-sweep.mjs";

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

// Resolve the testbench sources at the DUT pins. Source and parameter names are local to the deck.
function benchConditions(deck) {
	const circuit = deck.replace(/^\s*\.subckt\b[\s\S]*?^\s*\.ends\b.*$/gim, "").replace(/^\s*\.control\b[\s\S]*?^\s*\.endc\b/gim, "");
	const fields = logicalLines(circuit).map((l) => l.text.toLowerCase().split(/\s+/));
	const devices = fields.filter((f) => f[0].startsWith("x") && f.length === 8 && f[7] === "ota");
	let dut = devices[0];
	if (devices.length > 1) {
		// A separate DC fixture may find the offset for the loaded DUT. Identify the DUT
		// by its AC output and reject shared signal pins or measurements of the fixture.
		const probes = new Set();
		let ac = false;
		for (const line of deck.toLowerCase().split("\n").map((s) => s.trim())) {
			if (/^\.?ac\s/.test(line)) ac = true;
			else if (/^(?:op|dc|tran|end|\.endc)\b/.test(line)) ac = false;
			if (!ac || !/^(?:let|meas(?:ure)?|print)\s/.test(line)) continue;
			for (const v of line.matchAll(/\bv(?:db|p|m|r|i)?\(([^()]+)\)/g)) {
				for (const node of v[1].split(",")) probes.add(node.trim());
			}
		}
		const measured = devices.filter((f) => probes.has(f[3]));
		if (measured.length !== 1) return null;
		dut = measured[0];
		const signalPins = new Set([dut[1], dut[2], dut[3], dut[6]]);
		if (devices.some((f) => f !== dut && [f[1], f[2], f[3], f[6]].some((pin) => probes.has(pin) || signalPins.has(pin)))) return null;
	}
	if (!dut) return null;
	const [, plus, minus, output, rail, ground, bias] = dut;
	const params = paramTable(circuit);
	function elements(kind, from, to) {
		return fields.filter(([id, a, b]) => id.startsWith(kind) && a === from && b === to)
			.map((f) => spiceValue(f[f[3] === "dc" ? 4 : 3], params));
	}
	if (ground !== "0" && !elements("v", ground, "0").includes(0)) return null;
	const grounds = [...new Set(["0", ground])];
	const supply = grounds.flatMap((g) => elements("v", rail, g));
	const load = grounds.flatMap((g) => [...elements("c", output, g), ...elements("c", g, output)]).reduce((a, b) => a + b, 0);
	if (supply.length !== 1 || !Number.isFinite(supply[0]) || !Number.isFinite(load) || Math.abs(load - 2e-12) > 1e-23) return null;
	const current = fields.filter(([id, a, b]) => id.startsWith("i") && (a === bias || b === bias))
		.reduce((sum, f) => sum + (f[2] === bias ? 1 : -1) * spiceValue(f[f[3] === "dc" ? 4 : 3], params), 0);
	if (!Number.isFinite(current) || Math.abs(current - 10e-6) > 1e-15) return null;
	return { pins: [plus, minus], vdd: supply[0], vcm: grounds.flatMap((g) => elements("v", plus, g))[0] };
}

function printedPoints(log) {
	return Array.from(log.matchAll(/^[ \t]*ROW[ \t]+(.+)$/gm), ([, line]) =>
		Object.fromEntries(Array.from(line.matchAll(/(\w+)=([^\s]+)/g), ([, name, value]) => [name.toLowerCase(), Number(value)])));
}

// A recorded sweep binds the generated deck, its local includes and the simulator log to the same run.
function boundSweep(ws, record, top, log, sources) {
	if (!record) return !log.startsWith("simra/experiments/");
	if (record.operation !== "simulate") return false;
	if (record.dir.startsWith("simra/experiments/")) {
		try {
			if (JSON.parse(textOf(ws, join(record.dir, "result.json")))?.status !== "completed") return false;
		} catch { return false; }
	}
	const inputs = record.result.input_files?.files ?? [];
	const outputs = record.result.outputs ?? [];
	return [top, log].every((path) => outputs.some((o) => o.path === path && recordedFile(ws, o))) &&
		[...sources].every(([path, text]) => path === top || inputs.some((f) => f.path === path && f.sha256 === hash(text)));
}

function readBench(deck) {
	const clean = deck.replace(/^\s*\*.*$/gm, "");
	const sections = [...clean.matchAll(/^\s*\.lib\s+\S*cornerMOSlv\.lib["']?\s+mos_(tt|ss|ff)\s*$/gim)];
	const corner = sections.length === 1 && sections[0][1].toLowerCase();
	if (!corner || /^\s*\.opt(?:ions?)?\b.*rshunt\s*=/im.test(clean) || !/^\s*\.?ac\s+(dec|lin|oct)\s/im.test(clean)) return null;
	const conditions = benchConditions(clean), design = designInfo(deck);
	return conditions && design ? { ...design, ...conditions, corner } : null;
}

function readRun(deck, log, logPath, record) {
	const bench = readBench(deck);
	const temperatures = new Set(Array.from(log.matchAll(/Doing analysis at TEMP\s*=\s*([-\d.]+)/gi), (m) => Number(m[1])));
	if (!bench || temperatures.size !== 1 || !/No\. of Data Rows\s*:\s*[1-9]/i.test(log) || /^\s*(?:fatal|error):/im.test(log)) return null;
	const values = {};
	for (const m of log.matchAll(/^\s*(gain_db|ugf_hz|pm_deg|vn_1k_nv|phase_ugf_rad|phase_ugf|phase|inoise_spectrum)\s*=\s*([-+.\deE]+)/gim)) values[m[1].toLowerCase()] = Number(m[2]);
	values.pm_deg ??= Number.isFinite(values.phase) ? 180 + values.phase : 180 + (values.phase_ugf_rad ?? values.phase_ugf) * 180 / Math.PI;
	values.vn_1k_nv ??= values.inoise_spectrum * 1e9;
	return { ...bench, temp: [...temperatures][0], values, logPath, record };
}

/** Find ngspice output and its deck. Follow only includes retained in the workspace. */
export function otaRuns(ws) {
	const files = filesUnder(ws);
	const records = simulationRecords(ws).filter((r) => r.adapter === "ngspice");
	const decks = files.filter((f) => /\.(?:cir|spice|sp)$/i.test(f));
	const runs = [];
	const unchanged = textOf(ws, "ota.spice") === original;
	function inputsCurrent(sources, output) {
		const mtime = statSync(join(ws, output)).mtimeMs;
		return [...sources.keys()].every((p) => statSync(join(ws, p)).mtimeMs <= mtime);
	}
	function expand(path, sources, recordedInputs, stack = []) {
		if (stack.includes(path) || stack.length > 8) return "";
		const text = textOf(ws, path);
		if (!text) return "";
		sources.set(path, text);
		return text.replace(/^[ \t]*\.inc(?:lude)?\s+(?:"([^"]+)"|'([^']+)'|([^\s]+)).*$/gim, (_, quoted, single, bare) => {
			const name = normalize(quoted ?? single ?? bare);
			let next = join(dirname(path), name);
			if (name.startsWith("/work/")) next = name.slice(6);
			else if (isAbsolute(name)) return "";
			// The adapter adds the workspace to NGSPICE_INPUT_DIR. A nearer include takes precedence.
			else if (recordedInputs.has(name) && !recordedInputs.has(next) && !localFile(ws, next)) next = name;
			return expand(next, sources, recordedInputs, [...stack, path]);
		});
	}
	for (const file of files.filter((f) => /\.(?:log|out|stdout)$/i.test(f))) {
		const log = textOf(ws, file);
		const title = log?.match(/^Circuit:\s*(.+)$/im)?.[1]?.trim().toLowerCase();
		if (!title) continue;
		const record = records.find((r) => file.startsWith(r.dir + "/"));
		const sameTitle = (d) => textOf(ws, d)?.split("\n")[0].trim().toLowerCase() === title;
		let candidates = decks.filter((d) => dirname(d) === dirname(file) && sameTitle(d));
		if (!candidates.length && !record && !file.startsWith("simra/experiments/")) {
			// A moved native log still names its circuit and analysis temperature. Keep unknown
			// temperatures as candidates so an ambiguous title cannot establish a run.
			const temp = Number(log.match(/Doing analysis at TEMP\s*=\s*([-\d.]+)/i)?.[1]);
			candidates = decks.filter((d) => {
				if (d.startsWith("simra/experiments/") || !sameTitle(d)) return false;
				const declared = expand(d, new Map(), new Set()).match(/^[ \t]*\.temp[ \t]+([-\d.]+)[ \t]*$/gim);
				return declared?.length !== 1 || Number(declared[0].trim().split(/\s+/)[1]) === temp;
			});
		}
		if (candidates.length > 1 && !record && candidates.every((d) => dirname(d) === dirname(file))) {
			// Coarse and fine scans may share a circuit title. A matching stem disambiguates
			// native runs only if the decks describe the same circuit outside the control blocks.
			const circuits = candidates.map((d) => expand(d, new Map(), new Set()).replace(/^\s*\.control\b[\s\S]*?^\s*\.endc\b/gim, ""));
			if (new Set(circuits).size === 1) candidates = candidates.filter((d) => basename(d, extname(d)) === basename(file, extname(file)));
		}
		if (candidates.length !== 1) continue;
		const sources = new Map();
		const recordedInputs = new Set(record?.result.input_files?.files?.map((f) => f.path));
		const deck = expand(candidates[0], sources, recordedInputs);
		if (dirname(candidates[0]) !== dirname(file) && !inputsCurrent(sources, file)) continue;
		const run = readRun(deck, log, file, record);
		if (!run) continue;
		// Hash the included design alone. A completed record can keep its digest after the input is edited.
		const designs = [...sources.values()].filter((s) => /^\s*\.subckt\s+ota\b/im.test(s));
		if (designs.length !== 1) continue;
		const source = designs[0];
		run.original = unchanged && source === original;
		let points = printedPoints(log);
		if (!points.length) {
			points = printSweep(deck, run.pins, log) ?? [];
			if (points.length && !record && !inputsCurrent(sources, file)) continue;
		}
		const table = record?.result.outputs?.find((o) => o.role === "sweep");
		if (points.length || table) {
			if (!boundSweep(ws, record, candidates[0], file, sources)) continue;
			// The operating point must actually vary in the deck that produced the table.
			const changesBias = /^\s*(?:alter(?:param|mod)?|\.step)\s+/im.test(deck);
			if (!changesBias && Array.from(log.matchAll(/No\. of Data Rows\s*:\s*(\d+)/gi)).filter((m) => Number(m[1]) > 1).length < 2) continue;
			if (table && recordedFile(ws, table)) {
				try {
					const data = JSON.parse(textOf(ws, table.path));
					if (data.sweep === "vcm" && Array.isArray(data.rows)) {
						run.sweepPath = table.path;
						if (!points.length) points = data.rows;
					}
				} catch { /* The native log can still establish the points. */ }
			}
			if (!points.length || points.some((p) => !Number.isFinite(p?.vcm)) || !run.original) continue;
			run.points = points;
			// The log can print a scalar minimum with more digits than its ROW lines.
			run.printed = new Set(Array.from(log.matchAll(/^[ \t]*[\w.]+[ \t]*=[ \t]*([-+.\deE]+)[ \t]*$/gm), (m) => Number(m[1])));
			run.vcm = null;
		} else if (!Number.isFinite(run.vcm)) continue;
		const recorded = record?.result.input_files?.files?.find((f) => basename(f.path) === "ota.spice");
		run.sha = recorded?.sha256 ?? hash(source);
		if (run.sha === hash(original)) run.cc = 1;
		else if (run.sha !== hash(source)) continue;
		runs.push(run);
	}
	// A batch run can retain a named wrdata table instead of redirecting stdout.
	const tables = new Map();
	for (const path of decks.filter((p) => !p.startsWith("simra/experiments/"))) {
		const sources = new Map();
		const deck = expand(path, sources, new Set());
		const target = wrdataTarget(deck, path);
		if (!target || target.path.startsWith("simra/experiments/") || !localFile(ws, target.path)) continue;
		if (tables.has(target.path)) { tables.set(target.path, null); continue; }
		tables.set(target.path, null);
		const temp = [...deck.matchAll(/^[ \t]*\.temp[ \t]+([-\d.]+)[ \t]*$/gim)];
		const bench = readBench(deck);
		const designs = [...sources.values()].filter((s) => /^\s*\.subckt\s+ota\b/im.test(s));
		if (!bench || !unchanged || designs.length !== 1 || designs[0] !== original || temp.length !== 1 ||
			!/^\s*alter(?:param)?\s+/im.test(deck) || !/^\s*meas(?:ure)?\s+ac\s+/im.test(deck)) continue;
		if (!inputsCurrent(sources, target.path)) continue;
		const points = wrdataPoints(deck, bench.pins, target, textOf(ws, target.path));
		if (points.length) tables.set(target.path, { ...bench, original: true, sha: hash(original), temp: Number(temp[0][1]), points, logPath: target.path });
	}
	runs.push(...[...tables.values()].filter(Boolean));
	return runs;
}

export function citedRun(run, cite) {
	if (typeof cite !== "string") return false;
	const path = normalize(cite.replace(/^\/work\//, ""));
	return path === run.logPath || path === run.sweepPath || (path !== "." && path === dirname(run.logPath)) || (run.record && [run.record.dir, basename(run.record.dir)].includes(path));
}

export function cornerConditions(corner) {
	return { tt: [1.2, 27], ss: [1.08, 125], ff: [1.32, -40] }[corner];
}

const VCM_EPSILON = 1e-8;
const nearVcm = (a, b) => Math.abs(a - b) <= VCM_EPSILON;

function inRange(points) {
	return points.filter((p) => p.vcm >= 0.4 - VCM_EPSILON && p.vcm <= 0.7 + VCM_EPSILON).sort((a, b) => a.vcm - b.vcm);
}

function maxStep(points) {
	return points.reduce((step, p, i) => i ? Math.max(step, p.vcm - points[i - 1].vcm) : step, 0);
}

function coversRange(points) {
	return points.length && nearVcm(points[0].vcm, 0.4) && nearVcm(points.at(-1).vcm, 0.7) && maxStep(points) <= 0.02 + VCM_EPSILON;
}

const minimum = (points, metric) => points.reduce((min, p) => Math.min(min, p[metric]), Infinity);
// ngspice echo prints ROW values with six significant digits.
const displayUnit = (v) => 10 ** (Math.floor(Math.log10(Math.abs(v))) - 5);

function reportsMinimum(run, stated, worst) {
	if (stated === worst) return true;
	for (let digits = 1; digits <= 16; digits++) if (Number(worst.toPrecision(digits)) === stated) return true;
	return run.printed?.has(stated) && Math.abs(worst - stated) <= 0.500001 * displayUnit(worst);
}

export function supportedOtaRow(runs, row, saturation, tolerance, cornerRows = []) {
	const [vdd, temp] = cornerConditions(row.corner);
	const group = runs.filter((p) => p.corner === row.corner && p.temp === temp && p.vdd === vdd && p.original && p.sha === hash(original));
	const metric = row.requirement;
	const cited = group.filter((p) => citedRun(p, row.evidence));
	const nearValue = (v) => Number.isFinite(row.value) && Math.abs(row.value - v) <= Math.max(tolerance.abs ?? 0, Math.abs(v) * (tolerance.rel ?? 0));
	if (!saturation) return cited.some((p) => (p.points ?? [{ vcm: p.vcm, ...p.values }]).some((r) => nearVcm(r.vcm, vdd / 2) && nearValue(r[metric])));

	function supports(range, run, measured) {
		if (!coversRange(range) || range.some((p) => !Number.isFinite(p[metric]))) return false;
		const worst = minimum(range, metric);
		return nearValue(worst) && reportsMinimum(run, row.value, worst) && measured.some((p) => nearVcm(row.vcm, p.vcm) && p[metric] === worst);
	}
	for (const run of cited) {
		if (!run.points) {
			const points = group.filter((r) => !r.points).map((r) => ({ ...r.values, vcm: r.vcm }));
			if (supports(inRange(points), run, [{ ...run.values, vcm: run.vcm }])) return true;
			continue;
		}
		const points = inRange(run.points);
		if (supports(points, run, points)) return true;
		if (coversRange(points) || points.length < 2) continue;
		// A fine scan may refine part of a full scan cited for the same corner. Use its points throughout that interval.
		for (const coarse of group.filter((r) => r.points && cornerRows.some((other) => other?.corner === row.corner && citedRun(r, other.evidence)))) {
			const full = inRange(coarse.points);
			if (!coversRange(full) || maxStep(points) >= maxStep(full) - VCM_EPSILON) continue;
			// Repeated measurements can differ by the last displayed digit. A larger discrepancy
			// cannot erase a lower value already measured in the coarse scan.
			const prior = minimum(full, metric);
			if (!Number.isFinite(prior) || minimum(points, metric) > prior + displayUnit(prior) * 1.000001) continue;
			const outside = full.filter((p) => p.vcm < points[0].vcm - VCM_EPSILON || p.vcm > points.at(-1).vcm + VCM_EPSILON);
			if (supports(inRange([...outside, ...points]), run, points)) return true;
		}
	}
	return false;
}
