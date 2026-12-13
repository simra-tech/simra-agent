import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { filesUnder, localFile, textOf } from "./flow-score.mjs";

export const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
export function recordedFile(ws, entry) {
	const file = localFile(ws, entry?.path);
	return file && entry.sha256 === digest(file) ? file : null;
}

export function simulationRecords(ws) {
	const records = [];
	for (const file of filesUnder(ws).filter((p) => /(?:^|\/)(result|response)\.json$/.test(p))) {
		try {
			const result = JSON.parse(textOf(ws, file));
			if (result?.status !== "completed") continue;
			const dir = dirname(file), exp = JSON.parse(textOf(ws, join(dir, "experiment.json")) ?? textOf(ws, join(dir, "request.json")));
			if (exp) records.push({ dir, adapter: exp.adapter?.name ?? exp.adapter, operation: exp.operation, inputs: exp.inputs, result });
		} catch { /* An incomplete record cannot establish a run. */ }
	}
	return records;
}
