// Read native ngspice output as data. Never run a submitted deck or shell script.
import { dirname, join, normalize } from "node:path";

const metrics = ["gain_db", "ugf_hz", "pm_deg"];

function commonMode(deck, [p, n]) {
	const names = new Set([`(v(${p})+v(${n}))/2`, `(v(${n})+v(${p}))/2`]);
	for (const m of deck.toLowerCase().matchAll(/^[ \t]*let\s+(?:const\.)?(\w+)(?:\[[^\]]+\])?\s*=\s*(.+)$/gm)) {
		if (names.has(m[2].replace(/\s+/g, ""))) names.add(m[1]);
	}
	return names;
}

export function printSweep(deck, pins, log) {
	const cm = commonMode(deck, pins);
	const points = [];
	let point, marked = false, hadAc = false;
	function startPoint(vcm) {
		if (point && !hadAc) point.vcm = NaN;
		point = { vcm };
		points.push(point);
		hadAc = false;
	}
	let announced;
	for (const line of log.split("\n")) {
		const start = line.match(/^\s*POINT\s+(\S+)\s*$/i);
		if (start) {
			if (!/^\s*echo\s+POINT\s+\$/im.test(deck)) return null;
			marked = true;
			announced = Number(start[1]);
			startPoint(NaN);
			continue;
		}
		if (point && Number(line.match(/No\. of Data Rows\s*:\s*(\d+)/i)?.[1]) > 1) {
			// Reprinting vectors is fine. A second analysis needs its own measured bias.
			if (hadAc && metrics.every((m) => Object.hasOwn(point, m))) point.vcm = NaN;
			hadAc = true;
		}
		const field = line.match(/^\s*(\S+)\s*=\s*(\S+)\s*$/);
		if (!field) continue;
		const key = field[1].toLowerCase(), value = Number(field[2]);
		if (cm.has(key)) {
			if (marked) {
				point.vcm = Math.abs(announced - value) <= 1e-8 ? value : NaN;
			} else startPoint(value);
		} else if (point && metrics.includes(key)) {
			if (Object.hasOwn(point, key) && Math.abs(point[key] - value) > 1e-5 * Math.abs(value)) point.vcm = NaN;
			point[key] = value;
		}
	}
	if (point && !hadAc) point.vcm = NaN;
	return points.length > 1 ? points : null;
}

// Match the named columns and output file to wrdata in the retained AC deck.
export function wrdataTarget(deck, deckPath) {
	const writes = [...deck.matchAll(/^[ \t]*wrdata[ \t]+(\S+)[ \t]+(.+)$/gim)];
	if (writes.length !== 1) return null;
	let [, file, vectors] = writes[0];
	if (file.startsWith("$")) {
		const settings = [...deck.matchAll(/^[ \t]*set[ \t]+(\w+)[ \t]*=[ \t]*(\S+)[ \t]*$/gm)].filter((m) => m[1] === file.slice(1));
		if (settings.length !== 1) return null;
		file = settings[0][2];
	}
	file = file.replace(/^"(.*)"$/, "$1");
	if (!file || /[$*]/.test(file) || (file.startsWith("/") && !file.startsWith("/work/"))) return null;
	const path = file.startsWith("/work/") ? normalize(file.slice(6)) : join(dirname(deckPath), file);
	const scale = deck.match(/^[ \t]*setscale[ \t]+(\w+)[ \t]*$/im)?.[1].toLowerCase();
	return { path, scale, columns: vectors.trim().toLowerCase().split(/\s+/) };
}

export function wrdataPoints(deck, pins, target, text) {
	if (!text || !commonMode(deck, pins).has(target.scale) || !metrics.every((k) => target.columns.includes(k))) return [];
	const [header, ...rows] = text.trim().split(/\r?\n/);
	const columns = [target.scale, ...target.columns];
	if (header.trim().toLowerCase().split(/\s+/).join(" ") !== columns.join(" ") || new Set(columns).size !== columns.length) return [];
	const points = [];
	for (const row of rows) {
		const fields = row.trim().split(/\s+/).map(Number);
		if (fields.length !== columns.length || !fields.every(Number.isFinite)) return [];
		points.push({ ...Object.fromEntries(columns.map((k, i) => [k, fields[i]])), vcm: fields[0] });
	}
	return points;
}
