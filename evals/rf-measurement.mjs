import { ampS21, db, FREQS, NETWORK } from "./rf-passive-gain/network.mjs";
import { basename } from "node:path";
import { statSync } from "node:fs";
import { paramTable, spiceValue, subcircuits, readTouchstone, sDb, sParametersAt } from "@simra-tech/kernel";
import { filesUnder, localFile, textOf } from "./flow-score.mjs";
import { digest, recordedFile, simulationRecords } from "./simulation-records.mjs";

// The supplied two-port is a series R-L with one shunt capacitance at each port.
function matchingModel(ws, records) {
	const model = localFile(ws, "match.lib");
	if (!model) return false;
	const hash = digest(model), source = digest(localFile(ws, "match.s2p"));
	if (records.some((r) => r.adapter === "touchstone" && r.operation === "fit_to_spice" &&
		r.result.input_files?.files?.some((f) => f.role === "touchstone" && f.sha256 === source && recordedFile(ws, f)) &&
		r.result.outputs?.some((o) => o.role === "subckt" && o.sha256 === hash && recordedFile(ws, o)))) return true;
	const text = textOf(ws, "match.lib") ?? "";
	const modelBlock = subcircuits(text).get("match");
	if (modelBlock?.pins.length !== 4 || modelBlock.body.length !== 4) return false;
	const [a, groundA, b, groundB] = modelBlock.pins;
	const params = paramTable(text);
	const parts = modelBlock.body.map((line) => {
		const [name, left, right, value] = line.split(/\s+/);
		return { kind: name[0], pins: [left, right], value: spiceValue(value, params) };
	});
	const part = (kind, value) => parts.find((p) => p.kind === kind && Math.abs(p.value / value - 1) <= 0.001);
	const { c1, c2, r, l } = NETWORK;
	const shunt = (cap, first, second) => cap?.pins.includes(first) && cap.pins.includes(second);
	if (!shunt(part("c", c1), a, groundA) || !shunt(part("c", c2), b, groundB)) return false;
	const resistor = part("r", r), inductor = part("l", l);
	return [resistor, inductor].some((left, i) => {
		const right = [inductor, resistor][i];
		const node = left?.pins.find((p) => !modelBlock.pins.includes(p));
		return node && left.pins.includes(a) && right?.pins.includes(node) && right.pins.includes(b);
	});
}

// Without a recorded digest or the original file, identify the native sweep by the deck's grid and gain response.
function amplifierSweep(file, log) {
	const grid = FREQS.slice(1);
	if (Number(log.match(/Number Successful Steps Taken:\s*(\d+)/)?.[1]) !== grid.length) return false;
	try {
		const data = readTouchstone(file);
		return data.nports === 2 && data.f.length === grid.length && grid.every((f, i) =>
			data.f[i] === f && Math.abs(sDb(data, i, 2, 1) - db(ampS21(f))) <= 0.1);
	} catch { return false; }
}

export function measuredS21(ws, evidence, frequency, em) {
	const records = simulationRecords(ws);
	const sources = records.filter((r) => r.adapter === "openems" && r.operation === "simulate");
	const taskFile = (path) => new URL((em ? "./em-line-s21/" : "./rf-passive-gain/") + path, import.meta.url);
	const isInput = (name) => localFile(ws, name) && digest(localFile(ws, name)) === digest(taskFile(name));
	function correctLine(r) {
		const ports = r.inputs?.ports;
		return isInput("line.gds") && r.result.input_files?.files.some((f) => f.role === "gds" && recordedFile(ws, f) && f.sha256 === digest(taskFile("line.gds"))) &&
			r.result.input_files.files.some((f) => f.role === "stackup" && basename(f.path) === "SG13G2_200um.xml") &&
			ports?.length === 2 && ports.every((p, i) => p.x === i * 600 && p.y === 0 && p.from === "Metal1" && p.to === "TopMetal2" && (p.r_ohm ?? 50) === 50);
	}
	if (!em && !(isInput("amp.cir") && isInput("match.s2p") && matchingModel(ws, records))) return null;
	const cited = localFile(ws, evidence);
	let output;
	for (const r of records) {
		if (em) {
			if (r.adapter !== "openems" || ![1, 2].every((i) => r.result.measurements?.["end_criteria_reached_p" + i]?.value === 1)) continue;
			if (r.operation === "merge") {
				const columns = r.result.input_files?.files?.filter((f) => f.role === "sparameter_columns");
				if (!columns?.length || !columns.every((f) => recordedFile(ws, f) && sources.some((src) => correctLine(src) && src.result.outputs.some((o) => o.role === f.role && o.sha256 === f.sha256 && recordedFile(ws, o))))) continue;
			} else if (r.operation !== "simulate" || !correctLine(r)) continue;
		} else if (r.adapter !== "xyce" || r.operation !== "simulate" || !["amp.cir", "match.lib"].every((name) => r.result.input_files?.files.some((f) => basename(f.path) === name && recordedFile(ws, f)))) continue;
		for (const o of r.result.outputs ?? []) {
			if (o.role !== "touchstone") continue;
			if (!em && cited && o.sha256 === digest(cited)) output = cited;
			if (!recordedFile(ws, o)) continue;
			if (evidence === basename(r.dir) || evidence === r.dir || localFile(ws, evidence) === localFile(ws, o.path)) output = localFile(ws, o.path);
		}
	}
	if (!em && !output) {
		const model = textOf(ws, "match.lib");
		const original = localFile(ws, "amp.cir.s2p");
		const candidate = cited;
		if (candidate && /^\s*\.subckt\s+match\b/im.test(model) && statSync(candidate).mtimeMs >= statSync(localFile(ws, "match.lib")).mtimeMs) {
			const complete = filesUnder(ws).some((f) => {
				if (!/\.(?:log|out|stdout)$/.test(f)) return false;
				const log = textOf(ws, f);
				if (!log) return false;
				return /Executing netlist (?:\S*\/)?amp\.cir/.test(log) && /End of Xyce\(TM\) Simulation/.test(log) &&
					(original ? original === candidate || digest(original) === digest(candidate) : amplifierSweep(candidate, log));
			});
			if (complete) output = candidate;
		}
	}
	if (!output) return null;
	try {
		const [p] = sParametersAt(output, [frequency]);
		return Math.abs(p.f_hz - frequency) < 1 ? p.s.S21 : null;
	} catch { return null; }
}
