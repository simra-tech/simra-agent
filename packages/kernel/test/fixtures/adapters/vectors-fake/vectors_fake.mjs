// Test adapter: the response of the iverilog operation "vectors" without a simulator.
// inputs: bench (a JSON file with "sources", or an object), sources (optional, in the place of the sources of the
// bench), model (default "reference"), vectors (a directory, a file, or a list).
// The model is a saturating adder of two signed 8-bit numbers a and b: y = a + b, limited to -128..127. It is
// computed here; the text of the first source file selects the behaviour: a file with the word "wrap" does not
// limit the sum at the lower bound (a fault), a file with the word "broken" does not compile.
// The domain of a and b is -100..100: a value outside it gives the row "not_run".
// inputs.skip: ids of vectors that get no row (a run that did not read every vector of record).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

const request = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { root, work_dir: work, inputs } = request;
const abs = (p) => (isAbsolute(p) ? p : join(root, p));
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const entry = (p, role) => ({ path: relative(root, abs(p)), sha256: sha(abs(p)), bytes: statSync(abs(p)).size, role });

const files = [];
let bench = inputs.bench;
if (typeof bench === "string") {
	files.push(entry(bench, "bench"));
	bench = JSON.parse(readFileSync(abs(bench), "utf8"));
}
const model = inputs.model ?? "reference";
const sources = inputs.sources ?? bench.sources;
for (const s of sources) files.push(entry(s, model));
const text = readFileSync(abs(sources[0]), "utf8");
const compiled = !/broken/.test(text);
const wrap = /wrap/.test(text);

const paths = [];
for (const v of Array.isArray(inputs.vectors) ? inputs.vectors : [inputs.vectors]) {
	if (existsSync(abs(v)) && statSync(abs(v)).isDirectory()) paths.push(...readdirSync(abs(v)).filter((n) => n.endsWith(".json") && statSync(join(abs(v), n)).isFile()).sort().map((n) => join(v, n)));
	else paths.push(v);
}
const rows = [];
for (const p of paths) {
	const row = { id: p.replace(/^.*\//, "").replace(/\.json$/, ""), file: relative(root, abs(p)), sha256: null, clause: null, status: "not_run", reason: null };
	if (!existsSync(abs(p))) {
		rows.push({ ...row, reason: `the vector file ${p} is not there` });
		continue;
	}
	files.push(entry(p, "vector"));
	row.sha256 = sha(abs(p));
	const v = JSON.parse(readFileSync(abs(p), "utf8"));
	row.id = v.id ?? row.id;
	row.clause = v.clause ?? null;
	if ((inputs.skip ?? []).includes(row.id)) continue;
	rows.push(row);
	const cycles = v.stimulus?.cycles ?? [];
	const outside = cycles.find((c) => Math.abs(c.a ?? 0) > 100 || Math.abs(c.b ?? 0) > 100);
	if (!compiled) row.reason = "the model did not compile: the vector did not run";
	else if (outside) row.reason = `outside the input domain: a = ${outside.a}, b = ${outside.b}; the domain of the bench is -100 to 100. A vector outside the specified input domain is not a proof.`;
	else if (!v.expected?.cycles?.some((c) => c && c.y !== undefined)) row.reason = "the expected output names no value: a vector without an expected output proves nothing";
	else {
		const got = cycles.map((c) => {
			const sum = (c.a ?? 0) + (c.b ?? 0);
			return { y: sum > 127 ? 127 : sum < -128 ? (wrap ? sum + 256 : -128) : sum };
		});
		let first = null;
		let differences = 0;
		v.expected.cycles.forEach((c, k) => {
			if (!c || c.y === undefined || c.y === got[k]?.y) return;
			differences++;
			first ??= { cycle: k, output: "y", expected: c.y, got: got[k]?.y ?? null };
		});
		Object.assign(row, { status: differences ? "fail" : "pass", cycles: cycles.length, compared: v.expected.cycles.filter((c) => c && c.y !== undefined).length, differences, first_difference: first, got: { cycles: got } });
		delete row.reason;
	}
}
const table = join(work, "vectors.json");
writeFileSync(table, JSON.stringify({ schema: "simra.vector_rows/0", model, top: bench.top, sources: files.filter((f) => f.role === model), rows }, null, 1));
const count = (s) => rows.filter((r) => r.status === s).length;
const m = (value) => ({ value, unit: "", status: "measured" });
const notRun = rows.filter((r) => r.status === "not_run").map((r) => r.id);
const failed = !rows.length ? { value: null, unit: "", status: "missing", reason: "no vector was given: a run of zero vectors shows nothing" }
	: notRun.length ? { value: null, unit: "", status: "failed", reason: `${notRun.length} of ${rows.length} vectors did not run (${notRun.join(", ")}); ${count("fail")} of the others failed` }
	: m(count("fail"));
writeFileSync(request.response_path, JSON.stringify({
	contract: "simra.adapter/0",
	status: compiled ? "completed" : "failed",
	tool: { name: "vectors-fake", version: "1" },
	input_files: { files, complete: true },
	outputs: [{ path: relative(root, table), sha256: sha(table), bytes: statSync(table).size, role: "vectors" }],
	measurements: { vectors: m(rows.length), vectors_run: m(rows.length - notRun.length), vectors_passed: m(count("pass")), vectors_not_run: m(notRun.length), vectors_failed: failed },
	diagnostics: [],
	report: rows.map((r) => `${r.status.replace("_", " ")} ${r.id}${r.first_difference ? `: cycle ${r.first_difference.cycle} y expected ${r.first_difference.expected} got ${r.first_difference.got}` : r.reason ? `: ${r.reason}` : ""}`),
}));
