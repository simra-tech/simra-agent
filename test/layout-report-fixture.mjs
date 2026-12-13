import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

export function writeReport(file, gds, markers = 0) {
	const item = markers ? "<item><category>width</category><multiplicity>" + markers + "</multiplicity></item>" : "";
	writeFileSync(file, file.endsWith(".lyrdb") ? "<report-database><items>" + item + "</items></report-database>" : "fixture LVS database");
	writeFileSync(file + ".run", [hash(gds), hash(file), 0].join(" ") + "\n");
}

export async function matchingDatabase(_task, _file, _root, cell) {
	return { loaded: true, compared: true, match: true, top: { layout: cell } };
}
