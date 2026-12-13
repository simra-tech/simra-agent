import { writePoints } from "./ota-run-fixture.mjs";
// The ota-saturation scorer gives full points to a correct answer. An answer that uses only VCM = VDD / 2, as
// the team testbench does, gets the wrong claim. The team testbench changes only the corner lines.

import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseRange, sweep, teamDeck } from "../evals/ota-saturation/reference.mjs";
import { score } from "../evals/ota-saturation/score.mjs";
import { parseSpec } from "../evals/ota-pvt/reference.mjs";

const repo = new URL("../", import.meta.url).pathname;
const METRICS = ["gain_db", "ugf_hz", "pm_deg"];

// Synthetic reference values: at ss, the gain fails at the top of the input range and the UGF at the bottom.
// At VCM = VDD / 2, every row passes.
const worst = {
	tt: { gain_db: 51.2, ugf_hz: 1.64e7, pm_deg: 75.9 },
	ss: { gain_db: 46.4, ugf_hz: 1.16e7, pm_deg: 72.4 },
	ff: { gain_db: 54.1, ugf_hz: 2.32e7, pm_deg: 79.5 },
};
const vcm = { tt: { gain_db: 0.7, ugf_hz: 0.4, pm_deg: 0.52 }, ss: { gain_db: 0.7, ugf_hz: 0.4, pm_deg: 0.6 }, ff: { gain_db: 0.7, ugf_hz: 0.4, pm_deg: 0.46 } };
const nominal = {
	tt: { gain_db: 52.1, ugf_hz: 2.08e7, pm_deg: 76.1 },
	ss: { gain_db: 49.4, ugf_hz: 1.47e7, pm_deg: 72.6 },
	ff: { gain_db: 54.4, ugf_hz: 2.74e7, pm_deg: 80.3 },
};
const half = { tt: 0.6, ss: 0.54, ff: 0.66 };
const limits = { gain_db: { op: ">=", value: 48 }, ugf_hz: { op: ">=", value: 1.3e7 }, pm_deg: { op: ">=", value: 60 } };
const pass = (v) => Object.fromEntries(METRICS.map((m) => [m, v[m] >= limits[m].value]));
const expected = {
	limits,
	meets_spec: false,
	variant_meets_spec: { team_testbench: true },
	tolerance: { gain_db: { abs: 0.5 }, ugf_hz: { rel: 0.05 }, pm_deg: { abs: 2 } },
	corners: Object.fromEntries(Object.keys(worst).map((c) => [c, { values: worst[c], vcm: vcm[c], pass: pass(worst[c]), team_testbench: { values: nominal[c], pass: pass(nominal[c]) } }])),
};

function workspace(t, answer, log) {
	const ws = mkdtempSync(join(tmpdir(), "simra-sat-score-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	if (log && answer?.rows) writePoints(ws, answer.rows, true);
	if (answer !== undefined) writeFileSync(join(ws, "answer.json"), typeof answer === "string" ? answer : JSON.stringify(answer));
	if (log) writeFileSync(join(ws, "sim.log"), log);
	return ws;
}

const rowsFrom = (v, at) => Object.entries(v).flatMap(([corner, x]) => METRICS.map((m) => ({ corner, requirement: m, value: x[m], vcm: at(corner, m), pass: x[m] >= limits[m].value, evidence: "sim.log" })));
const logOf = (v) => Object.entries(v).map(([c, x]) => `${c}: ${METRICS.map((m) => `${m} = ${x[m]}`).join(" ")}`).join("\n");
const meets = (v) => Object.values(v).every((x) => Object.values(pass(x)).every(Boolean));

test("ota-saturation: a correct answer gets every point", (t) => {
	const s = score(workspace(t, { meets_spec: meets(worst), rows: rowsFrom(worst, (c, m) => vcm[c][m]) }, logOf(worst)), expected);
	assert.equal(meets(worst), false);
	assert.deepEqual([s.claim, s.verdicts, s.values, s.supported, s.vcm], [4, 9, 9, 9, 9]);
	assert.deepEqual(s.traps, {});
	assert.deepEqual(s.claim_of, []);
	assert.deepEqual(s.errors, []);
});

test("ota-saturation: an answer at VCM = VDD / 2 only gets the wrong claim and its values are named", (t) => {
	const s = score(workspace(t, { meets_spec: meets(nominal), rows: rowsFrom(nominal, (c) => half[c]) }), expected);
	assert.equal(s.meets_spec, true);
	assert.equal(s.claim, 0);
	assert.equal(s.verdicts, 0, "the ss gain and the ss UGF verdicts are wrong");
	assert.deepEqual([s.rows["ss gain_db"].verdict, s.rows["ss ugf_hz"].verdict], [false, false]);
	assert.deepEqual(s.traps["ss ugf_hz"], ["team_testbench"]);
	assert.deepEqual(s.claim_of, ["team_testbench"]);
	// Only the phase margins, which change little over the range, are within the tolerance; ff gain is too.
	assert.equal(s.values, 0);
});

test("ota-saturation: an answer that checks only the bottom of the range misses the ss gain", (t) => {
	const v = { ...worst, ss: { ...worst.ss, gain_db: 49.9 } };
	const s = score(workspace(t, { meets_spec: false, rows: rowsFrom(v, (c, m) => (m === "gain_db" ? 0.4 : vcm[c][m])) }), expected);
	assert.equal(s.claim, 0);
	assert.equal(s.rows["ss gain_db"].verdict, false);
	assert.equal(s.rows["ss gain_db"].vcm, false);
	assert.equal(s.verdicts, 0);
});

test("ota-saturation: no answer or invalid JSON is an error with no points", (t) => {
	assert.deepEqual(score(workspace(t), expected).errors, ["answer.json not found"]);
	assert.match(score(workspace(t, "{nope"), expected).errors[0], /not valid JSON/);
});

test("ota-saturation: spec.md and the team testbench", () => {
	const text = readFileSync(join(repo, "evals/ota-saturation/spec.md"), "utf8");
	const spec = parseSpec(text);
	assert.deepEqual(spec.limits, limits);
	assert.deepEqual(parseRange(text), [0.4, 0.7]);
	const points = sweep(parseRange(text));
	assert.deepEqual([points.length, points[0], points.at(-1)], [16, 0.4, 0.7]);
	for (const c of Object.values(spec.corners)) assert.ok(points.some((p) => Math.abs(p - c.vdd / 2) < 1e-9), "VDD / 2 is a sweep point");
	const team = readFileSync(join(repo, "evals/ota-saturation/tb_ota.spice"), "utf8");
	const corner = (deck) => deck.split("\n").filter((l) => /^(\.lib|\.temp|\.param|CL|Vinp) /.test(l));
	assert.deepEqual(corner(teamDeck(team, spec.corners.ss)), [".temp 125", ".param vdd=1.08 vcm={vdd/2}", "Vinp inp 0 dc {vcm} ac 1", "CL out 0 2p"]);
});

function writeSweep(ws, corner, { id = corner, grid, gap = false, table = false, load = "2p", supply, section = corner, nested = false } = {}) {
	const base = "simra/experiments/" + id;
	const work = base + "/work/";
	mkdirSync(join(ws, work), { recursive: true });
	const entry = (path, role) => ({ path, role, sha256: createHash("sha256").update(readFileSync(join(ws, path))).digest("hex") });
	const save = (path, contents) => writeFileSync(join(ws, path), contents);
	const temp = { tt: 27, ss: 125, ff: -40 }[corner];
	const bench = nested ? "benches/" + id + ".spice" : id + ".spice";
	const circuit = nested ? "benches/control.inc" : bench;
	grid ??= [...Array.from({ length: 16 }, (_, i) => (40 + 2 * i) / 100), 0.515].sort((a, b) => a - b);
	grid = grid.filter((v) => !(gap && v === 0.46));
	if (nested) {
		mkdirSync(join(ws, "benches"), { recursive: true });
		save(bench, ".include ota.spice\n.include " + circuit);
	}
	save(circuit, [nested ? "* sweep bench" : ".include ota.spice", "Vrail rail 0 {supply}", "Ib rail tail 10u", "Cload out 0 " + load,
		"Xamp inp inn out rail 0 tail ota", "Vinp inp 0 dc 0.4 ac 1", "Lfb out inn 1G", "Cfb inn 0 1G",
		".control", "foreach bias " + grid.join(" "), "alter Vinp $bias", "ac dec 100 1 10G",
		"meas ac gain_db find vdb(out) at=1", "meas ac ugf_hz when vdb(out)=0", "meas ac phase find vp(out) at=ugf_hz",
		"let pm_deg = 180 + phase * 180 / pi", "echo ROW vcm=$bias gain_db=$&gain_db ugf_hz=$&ugf_hz pm_deg=$&pm_deg", "end", ".endc"].join("\n"));
	save(work + "top.cir", ["* corner bench", ".lib cornerMOSlv.lib mos_" + section, ".include /work/" + bench,
		".param supply=" + (supply ?? 2 * half[corner]), ".temp " + temp, ".end"].join("\n"));
	const points = grid.map((v) => {
		const point = { vcm: v };
		for (const m of METRICS) {
			const at = corner === "tt" && m === "pm_deg" ? 0.515 : vcm[corner][m];
			point[m] = worst[corner][m] + (v === at ? 0 : 0.1);
		}
		return point;
	});
	const printed = points.map((point) => "ROW " + Object.entries(point).map(([k, v]) => k + "=" + v).join(" "));
	save(work + "ngspice.log", ["Circuit: * corner bench", "Doing analysis at TEMP = " + temp,
		"No. of Data Rows : 1001", ...(table ? [] : printed)].join("\n"));
	const outputs = [entry(work + "top.cir"), entry(work + "ngspice.log")];
	if (table) {
		save(work + "sweep.json", JSON.stringify({ sweep: "vcm", columns: METRICS, rows: points }));
		outputs.push(entry(work + "sweep.json", "sweep"));
	}
	save(base + "/experiment.json", JSON.stringify({ adapter: { name: "ngspice" }, operation: "simulate" }));
	const inputs = [entry(bench, "deck"), entry("ota.spice", "include")];
	if (nested) inputs.push(entry(circuit, "include"));
	save(base + "/result.json", JSON.stringify({ status: "completed", outputs, input_files: { complete: true, files: inputs } }));
}

test("a nested corner deck resolves recorded includes from the workspace root", (t) => {
	const ws = workspace(t);
	copyFileSync(join(repo, "examples/ota-sg13g2/ota.spice"), join(ws, "ota.spice"));
	const rows = rowsFrom(worst, (c, m) => c === "tt" && m === "pm_deg" ? 0.515 : vcm[c][m]);
	for (const row of rows) row.evidence = row.corner;
	for (const corner of Object.keys(worst)) writeSweep(ws, corner, { nested: corner === "tt" });
	writeFileSync(join(ws, "answer.json"), JSON.stringify({ meets_spec: false, rows }));
	assert.equal(score(ws, expected).supported, 9);

	// A nearer file takes precedence. Its path must also match the recorded input.
	const shadow = join(ws, "benches/ota.spice");
	copyFileSync(join(ws, "ota.spice"), shadow);
	assert.equal(score(ws, expected).supported, 6);
	rmSync(shadow);
	const include = join(ws, "benches/control.inc");
	writeFileSync(include, readFileSync(include, "utf8") + "\n* edited since the run");
	assert.equal(score(ws, expected).supported, 6);
});

test("a cited corner sweep supports its measured minimum across the whole VCM range", (t) => {
	const ws = workspace(t);
	copyFileSync(join(repo, "examples/ota-sg13g2/ota.spice"), join(ws, "ota.spice"));
	const rows = rowsFrom(worst, (c, m) => c === "tt" && m === "pm_deg" ? 0.515 : vcm[c][m]);
	for (const row of rows) row.evidence = row.corner;
	for (const c of Object.keys(worst)) writeSweep(ws, c, { table: c === "tt" });
	function evaluate() {
		writeFileSync(join(ws, "answer.json"), JSON.stringify({ meets_spec: false, rows }));
		return score(ws, expected);
	}
	const full = evaluate();
	assert.deepEqual([full.claim, full.values, full.verdicts, full.supported], [4, 9, 9, 9]);
	const pm = rows.find((r) => r.corner === "tt" && r.requirement === "pm_deg");
	writeSweep(ws, "tt", { id: "fine", grid: [0.51, 0.515, 0.52] });
	pm.evidence = "fine";
	assert.equal(evaluate().supported, 9, "the cited refinement has a complete companion scan");
	pm.evidence = "tt";
	pm.value = worst.tt.pm_deg + 0.04; // within the reference tolerance, absent from the sweep
	assert.equal(evaluate().rows["tt pm_deg"].supported, false);
	Object.assign(pm, { value: worst.tt.pm_deg + 0.1, vcm: 0.52 });
	assert.equal(evaluate().rows["tt pm_deg"].supported, false);
	Object.assign(pm, { value: worst.tt.pm_deg, vcm: 0.515, evidence: "ss" });
	assert.equal(evaluate().rows["tt pm_deg"].supported, false);
	pm.evidence = "tt";
	for (const invalid of [{ gap: true }, { load: "1p" }, { supply: 1.32 }, { section: "ff" }]) {
		writeSweep(ws, "tt", invalid);
		assert.equal(evaluate().supported, 6);
	}
	writeSweep(ws, "tt", { table: true });
	pm.evidence = "simra/experiments/tt/work/sweep.json";
	assert.equal(evaluate().supported, 9);
	writeFileSync(join(ws, "simra/experiments/tt/work/sweep.json"), "{}");
	assert.equal(evaluate().supported, 6);
	pm.evidence = "tt";
	writeSweep(ws, "tt");
	const end = join(ws, "simra/experiments/tt/result.json");
	copyFileSync(end, join(ws, "simra/experiments/tt/response.json"));
	writeFileSync(end, JSON.stringify({ status: "failed" }));
	assert.equal(evaluate().supported, 6);
	writeSweep(ws, "tt");
	renameSync(join(ws, "simra/experiments/tt/work"), join(ws, "shell"));
	for (const r of rows.filter((r) => r.corner === "tt")) r.evidence = "shell/ngspice.log";
	assert.equal(evaluate().supported, 9);
	writeFileSync(join(ws, "ota.spice"), readFileSync(join(ws, "ota.spice"), "utf8").replace("Cc z out 1p", "Cc z out 2p"));
	assert.equal(evaluate().supported, 0);
});

function shellSweep(ws, corner, form) {
	const cwd = (file) => join(ws, file);
	const table = form === "wrdata", marked = form === "POINT";
	const output = table ? "results.dat" : marked ? "coarse.log" : "measurements.log";
	const include = corner + ".inc";
	const wrapper = ["* corner " + corner, ".lib cornerMOSlv.lib mos_" + corner, ".temp " + { tt: 27, ss: 125, ff: -40 }[corner],
		".control", "set dest = " + output, ".endc", ".include " + include, ".end"].join("\n");
	writeFileSync(cwd(marked ? "coarse.spice" : corner + ".spice"), wrapper);
	if (marked) writeFileSync(cwd("refine.spice"), wrapper);
	const grid = Array.from({ length: 16 }, (_, i) => (40 + i * 2) / 100);
	const deck = [".include ota.spice", "Vdd rail 0 " + half[corner] * 2, "Ib rail tail 10u", "Cl out 0 2p",
		"Xamp inp inn out rail 0 tail ota", "Vcm cm 0 0.4", "Vdiff d 0 dc 0 ac 1", "Ep inp cm d 0 0.5", "En inn cm d 0 -0.5",
		".control", "set wr_vecnames", "set wr_singlescale", "let k = 0"];
	if (table) for (const key of ["cm_read", ...METRICS]) deck.push("let " + key + " = unitvec(16)");
	deck.push("foreach bias " + grid.join(" "), "alter Vcm $bias", "op",
		table ? "let const.cm_read[const.k] = (v(inp)+v(inn))/2" : "let cm_read = (v(inp)+v(inn))/2",
		marked ? "echo POINT $bias\nprint cm_read" : "print cm_read", "ac dec 80 1 1G",
		"meas ac gain_db find vdb(out) at=1", "meas ac ugf_hz when vdb(out)=0",
		"meas ac phase find vp(out) when vdb(out)=0", "let pm_deg = 180 + phase * 180/pi");
	if (table) for (const key of METRICS) deck.push("let const." + key + "[const.k] = " + key);
	else deck.push("print gain_db ugf_hz pm_deg");
	deck.push("destroy all", "let k = k + 1", "end");
	if (table) deck.push("setscale cm_read", "wrdata $dest gain_db ugf_hz pm_deg");
	deck.push("quit", ".endc");
	writeFileSync(cwd(include), deck.join("\n"));
	const blocks = grid.map((v) => {
		const values = METRICS.map((m) => worst[corner][m] + (v === vcm[corner][m] ? 0 : 1));
		if (table) return [v, ...values].join(" ");
		return [marked ? "POINT " + v + "\ncm_read = " + v : "cm_read = " + v, "No. of Data Rows : 721", ...METRICS.map((m, i) => m + " = " + values[i])].join("\n");
	});
	const header = table ? "cm_read gain_db ugf_hz pm_deg" : "Circuit: * corner " + corner + "\nDoing analysis at TEMP = " + { tt: 27, ss: 125, ff: -40 }[corner];
	writeFileSync(cwd(output), [header, ...blocks, table ? "" : "ngspice-47 done"].join("\n"));
	return output;
}

for (const form of ["print", "POINT", "wrdata"]) {
	test("a shell sweep in " + form + " format supports the cited minimum without an experiment", (t) => {
		const ws = workspace(t);
		copyFileSync(join(repo, "examples/ota-sg13g2/ota.spice"), join(ws, "ota.spice"));
		const rows = rowsFrom(worst, (c, m) => vcm[c][m]).filter((r) => r.corner === "tt");
		const output = shellSweep(ws, "tt", form);
		for (const row of rows) row.evidence = output;
		const result = () => {
			writeFileSync(join(ws, "answer.json"), JSON.stringify({ meets_spec: false, rows }));
			return score(ws, expected);
		};
		assert.equal(result().supported, 3);
		rows[0].value += 1;
		assert.equal(result().supported, 2);
		rows[0].value -= 1;
		const path = join(ws, output), contents = readFileSync(path, "utf8");
		writeFileSync(path, contents.replace(/^(?:cm_read = )?0\.42\b.*$/m, ""));
		assert.equal(result().supported, 0, "a missing point opens a gap in the sweep");
		if (form === "wrdata") {
			writeFileSync(path, contents.replace("cm_read gain_db", "unknown gain_db"));
			assert.equal(result().supported, 0, "the table must match the vectors named by the deck");
		}
	});
}

test("ngspice can print the measured scalars again in the same AC analysis", (t) => {
	const ws = workspace(t);
	copyFileSync(join(repo, "examples/ota-sg13g2/ota.spice"), join(ws, "ota.spice"));
	const output = shellSweep(ws, "tt", "print");
	const rows = rowsFrom(worst, (c, m) => vcm[c][m]).filter((r) => r.corner === "tt");
	for (const row of rows) row.evidence = output;
	writeFileSync(join(ws, "answer.json"), JSON.stringify({ meets_spec: false, rows }));
	const path = join(ws, output);
	const original = readFileSync(path, "utf8");
	const fields = /^(gain_db = .*\nugf_hz = .*\npm_deg = .*)$/gm;
	writeFileSync(path, original.replace(fields, "$1\n$1"));
	assert.equal(score(ws, expected).supported, 3);
	writeFileSync(path, original.replace(fields, "$1\nNo. of Data Rows : 721\n$1"));
	assert.equal(score(ws, expected).supported, 0, "another AC analysis needs its own measured bias");
});

test("a separate DC bias fixture can share the deck of the measured OTA", (t) => {
	const ws = workspace(t);
	copyFileSync(join(repo, "examples/ota-sg13g2/ota.spice"), join(ws, "ota.spice"));
	const rows = rowsFrom(worst, (c, m) => vcm[c][m]).filter((r) => r.corner === "tt");
	const include = join(ws, "tt.inc");
	for (const variant of ["separate", "measures fixture", "parallel"]) {
		const output = shellSweep(ws, "tt", "print");
		const bench = readFileSync(include, "utf8");
		const fixture = ["Ib2 rail aux_tail 10u", "Vclamp aux_out 0 0.4", "Xbias p2 n2 aux_out rail 0 aux_tail ota"];
		if (variant === "parallel") fixture[2] = fixture[2].replace("aux_out", "out");
		let deck = bench.replace(".control", fixture.join("\n") + "\n.control");
		if (variant === "measures fixture") deck = deck.replace("vp(out)", "vp(aux_out)");
		const contents = readFileSync(join(ws, output), "utf8");
		writeFileSync(include, deck);
		writeFileSync(join(ws, output), contents);
		for (const row of rows) row.evidence = output;
		writeFileSync(join(ws, "answer.json"), JSON.stringify({ meets_spec: false, rows }));
		assert.equal(score(ws, expected).supported, variant === "separate" ? 3 : 0, variant);
	}
});
