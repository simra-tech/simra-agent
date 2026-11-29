import { join } from "node:path";
import { textOf } from "./flow-score.mjs";
import { within } from "./ota-corners/score.mjs";

/** Read printed ngspice ROW lines, a saved sweep, or the sweep of a cited experiment. */
export function sweepReader(ws) {
	const cache = new Map();
	return (row, metric, tolerance) => {
		const cite = row.evidence;
		if (typeof cite !== "string" || !cite || /(?:^|\/)answer\.json$/.test(cite)) return false;
		if (!cache.has(cite)) {
			let text = textOf(ws, cite);
			if (!text && /^[\w-]+$/.test(cite)) text = textOf(ws, join("simra/experiments", cite, "work/sweep.json"));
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
