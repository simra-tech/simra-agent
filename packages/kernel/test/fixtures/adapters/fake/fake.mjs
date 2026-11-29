// Test adapter. inputs.mode: ok | failed | crash | invalid-json | wrong-contract | bad-exit | sleep | slow | values
// "slow": the response of "ok" after inputs.seconds seconds.
// "values": inputs.values {name: number | null} become the measurements, with units from inputs.units.
// "values" also takes inputs.at {name: {sweep: value}}: the "at" of that measurement (a sweep point).
// "values" and "failed" also take inputs.diagnostics, the diagnostics of the response.
// "values" also takes inputs.report: the lines of the response field "report".
// "image": the response of "ok" with inputs.count (default 1) PNG outputs work/render-<n>.png of role "image"
// (a 1 x 1 pixel PNG each, or inputs.bytes zero bytes each), and a work/render.json output without a role.
// "affinity": the response of "ok" after inputs.seconds (default 0); the report line is the CPU list of the process.
// "sweep": inputs.table {sweep, columns, rows} becomes work/sweep.json, an output of role "sweep".
// "touchstone": inputs.files {name: text} become files of the work directory and outputs of role "touchstone".
// "tool": the adapter starts a tool process and waits for it; then the response of "ok". The tool writes its pid to
// inputs.pid_file and stays for inputs.seconds (default 60). At SIGTERM the tool writes inputs.stopped_file, with
// "watch_exists": whether the path inputs.watch was there at that time, and ends.
// Operation pack_propose: an invented pack for inputs.pdk (no file read); inputs.mode "nopack" proposes nothing.
// Operation pack_check: one item per corner of the section "fake" of the pack file inputs.pack; a corner named
// "bad" fails with class simulator; the item reference_build is not run.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const request = JSON.parse((await import("node:fs")).readFileSync(process.argv[2], "utf8"));
const mode = request.inputs.mode;
const respond = (body) => writeFileSync(request.response_path, JSON.stringify(body));
const ok = {
	contract: "simra.adapter/0",
	status: "completed",
	tool: { name: "fake", version: "1" },
	input_files: { files: [], complete: true },
	outputs: [],
	measurements: { x: { value: 1.5, unit: "V", status: "measured" } },
	diagnostics: [],
};

if (request.operation === "pack_propose") {
	const pdk = request.inputs.pdk;
	const pack = { schema: "simra.technology/0", name: pdk.toLowerCase(), pdks: [pdk],
		fake: { [pdk]: { corners: request.inputs.corners ?? ["tt", "ss"], kit: "{pdk_root}/models" } } };
	const path = join(request.work_dir, "pack.proposed.json");
	if (mode !== "nopack") writeFileSync(path, JSON.stringify(pack, null, 2));
	const questions = ["Is the corner list right?"];
	respond({ ...ok, status: mode === "nopack" ? "failed" : "completed", measurements: {},
		tool: { name: "fake", version: "1", pack: mode === "nopack" ? null : pack, questions, facts: [], read_inside: [] },
		outputs: mode === "nopack" ? [] : [{ path, sha256: "0".repeat(64), bytes: 1, role: "technology" }],
		diagnostics: mode === "nopack" ? [{ severity: "error", message: "no pack proposed: no kit" }] : [],
		report: [`pack ${pack.name} for PDK ${pdk} from ${request.inputs.pdk_root ?? "(no pdk_root)"}`, "open questions: 1"] });
} else if (request.operation === "pack_check") {
	const pack = JSON.parse(readFileSync(request.inputs.pack, "utf8"));
	const corners = pack.fake?.[request.inputs.pdk]?.corners ?? [];
	const items = corners.map((c) => (c === "bad" ? { name: `simulate ${c}`, status: "fail", class: "simulator", reason: "invented failure" }
		: { name: `simulate ${c}`, status: "pass", value: 0.4 }));
	items.push({ name: "reference_build", status: "not run", reason: "the fake pack has no facts for this step" });
	const failed = items.some((i) => i.status === "fail");
	respond({ ...ok, status: failed ? "failed" : "completed", measurements: {},
		tool: { name: "fake", version: "1", check: { pack: pack.name, items } },
		diagnostics: failed ? [{ severity: "error", message: "1 check failed" }] : [] });
} else if (mode === "ok") respond(ok);
else if (mode === "values") {
	const measurements = {};
	for (const [name, value] of Object.entries(request.inputs.values ?? {})) {
		const unit = request.inputs.units?.[name] ?? null;
		measurements[name] = value === null ? { value: null, unit, status: "missing" } : { value, unit, status: "measured" };
		if (request.inputs.at?.[name]) measurements[name].at = request.inputs.at[name];
	}
	const report = request.inputs.report ? { report: request.inputs.report } : {};
	respond({ ...ok, measurements, diagnostics: request.inputs.diagnostics ?? [], ...report });
}
else if (mode === "affinity") {
	await new Promise((r) => setTimeout(r, 1000 * (request.inputs.seconds ?? 0)));
	const line = readFileSync("/proc/self/status", "utf8").split("\n").find((l) => l.startsWith("Cpus_allowed_list"));
	respond({ ...ok, report: [line.split(":")[1].trim()] });
}
else if (mode === "sweep") {
	const { createHash } = await import("node:crypto");
	const text = JSON.stringify(request.inputs.table);
	const path = join(request.work_dir, "sweep.json");
	writeFileSync(path, text);
	respond({ ...ok, outputs: [{ path, sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text), role: "sweep" }] });
}
else if (mode === "touchstone") {
	const { createHash } = await import("node:crypto");
	const outputs = Object.entries(request.inputs.files ?? {}).map(([name, text]) => {
		const path = join(request.work_dir, name);
		writeFileSync(path, text);
		return { path, sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text), role: "touchstone" };
	});
	respond({ ...ok, outputs });
}
else if (mode === "image") {
	const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
	const data = request.inputs.bytes ? Buffer.alloc(request.inputs.bytes) : png;
	const outputs = [];
	const entry = (name) => ({ path: join(request.work_dir, name), sha256: "0".repeat(64), bytes: data.length });
	writeFileSync(join(request.work_dir, "render.json"), "{}");
	outputs.push({ ...entry("render.json"), bytes: 2 });
	for (let n = 1; n <= (request.inputs.count ?? 1); n++) {
		writeFileSync(join(request.work_dir, `render-${n}.png`), data);
		outputs.push({ ...entry(`render-${n}.png`), role: "image" });
	}
	respond({ ...ok, outputs, report: outputs.filter((o) => o.role).map((o, i) => `[${i + 1}] image=${o.path}`) });
} else if (mode === "failed") respond({ ...ok, status: "failed", measurements: {}, diagnostics: request.inputs.diagnostics ?? [] });
else if (mode === "crash") {
	console.error("fake adapter: crash");
	process.exit(3);
} else if (mode === "invalid-json") writeFileSync(request.response_path, "{not json");
else if (mode === "wrong-contract") respond({ ...ok, contract: "other/1" });
else if (mode === "bad-exit") {
	respond(ok);
	process.exit(1);
} else if (mode === "tool") {
	const { spawn } = await import("node:child_process");
	const body = `const fs = require("node:fs");
const i = ${JSON.stringify(request.inputs)};
const there = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
process.on("SIGTERM", () => {
	if (i.stopped_file) fs.writeFileSync(i.stopped_file, JSON.stringify({ watch_exists: i.watch ? there(i.watch) : null }));
	process.exit(0);
});
fs.writeFileSync(i.pid_file, String(process.pid));
setTimeout(() => {}, 1000 * (i.seconds ?? 60));`;
	// The tool does not use the pipes of the adapter: the end of the adapter does not wait for it.
	spawn(process.execPath, ["-e", body], { stdio: "ignore" }).on("exit", () => respond(ok));
} else if (mode === "sleep") setTimeout(() => {}, 60_000);
else if (mode === "slow") setTimeout(() => respond(ok), (request.inputs.seconds ?? 1) * 1000);
