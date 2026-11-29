import { join, normalize } from "node:path";
import { localFile, textOf } from "./flow-score.mjs";
import { within } from "./ota-corners/score.mjs";
import { recordedFile } from "./simulation-records.mjs";

function experimentSweep(ws, dir, byId) {
	const record = join(dir, "result.json");
	const usual = join(dir, "work/sweep.json");
	if (byId && !localFile(ws, record)) return textOf(ws, usual);
	try {
		const result = JSON.parse(textOf(ws, record));
		const sweeps = result.outputs.filter((o) => o.role === "sweep");
		if (result.status !== "completed" || sweeps.length !== 1) return null;
		const output = sweeps[0], path = normalize(output.path.replace(/^\/work\//, ""));
		if (!path.startsWith(dir + "/")) return null;
		if (output.sha256 ? !recordedFile(ws, output) : path !== usual) return null;
		return textOf(ws, path);
	} catch { return null; }
}

/** Read printed ngspice ROW lines, a saved sweep, or the sweep of a cited experiment. */
export function sweepReader(ws) {
	const cache = new Map();
	return (row, metric, tolerance) => {
		const cite = row.evidence;
		if (typeof cite !== "string" || !cite || /(?:^|\/)answer\.json$/.test(cite)) return false;
		if (!cache.has(cite)) {
			const record = cite.match(/^(?:\/work\/)?(simra\/experiments\/[\w-]+)\/result\.json$/);
			let text = record ? experimentSweep(ws, record[1], false) : textOf(ws, cite);
			if (!text && /^[\w-]+$/.test(cite)) text = experimentSweep(ws, join("simra/experiments", cite), true);
			let points;
			try { points = JSON.parse(text); } catch { /* Raw bench output. */ }
			if (!points) points = (text ?? "").split("\n").filter((l) => /^\s*ROW\s/i.test(l)).map((l) =>
				Object.fromEntries([...l.matchAll(/(\w+)\s*=\s*([-+\d.eE]+)/g)].map((m) => [m[1], Number(m[2])])));
			cache.set(cite, points);
		}
		const data = cache.get(cite);
		const points = Array.isArray(data) ? data : data[row.corner]?.sweep ?? data.rows;
		return Array.isArray(points) && points.some((p) => p?.vcm === row.vcm && Number.isFinite(p[metric]) && within(row.value, p[metric], tolerance));
	};
}
