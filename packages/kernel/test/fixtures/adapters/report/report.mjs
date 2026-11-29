// Test adapter: a reader of a report file. It runs no tool. It records the file that it read in input_files, with its
// hash, as an adapter that reads a tool report does.
// inputs.file: the report, relative to the design root. Each line "<name> = <value> <unit>" is a measurement.
// inputs.section (optional): only the lines "<section>.<name> = <value> <unit>" are read, as <name>.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";

const request = JSON.parse(readFileSync(process.argv[2], "utf8"));
const path = resolve(request.root, request.inputs.file);
const data = readFileSync(path);
const section = request.inputs.section;
const measurements = {};
for (const line of data.toString("utf8").split("\n")) {
	const m = /^(\S+) = (\S+) (\S+)$/.exec(line.trim());
	if (!m) continue;
	if (section !== undefined && !m[1].startsWith(`${section}.`)) continue;
	measurements[section === undefined ? m[1] : m[1].slice(section.length + 1)] = { value: Number(m[2]), unit: m[3], status: "measured", source: relative(request.root, path) };
}
writeFileSync(request.response_path, JSON.stringify({
	contract: "simra.adapter/0",
	status: "completed",
	tool: { name: "report", version: "1" },
	input_files: { complete: true, files: [{ path: relative(request.root, path), sha256: createHash("sha256").update(data).digest("hex"), bytes: data.length, role: "report" }] },
	outputs: [],
	measurements,
	diagnostics: [],
}));
