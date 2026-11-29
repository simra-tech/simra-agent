// The ota-sizing scorer checks the topology and the design limits of the final ota.spice, and scores the answer
// against its own verification. Here a fake verifier gives the recorded sweeps of expected.json, so the test
// needs no container. reference.mjs makes these sweeps with ngspice; test/ota-sizing-verify.test.mjs checks
// that the verification reproduces them.

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadExperiment } from "@simra-tech/kernel";
import { FIXES, resize } from "../evals/ota-sizing/reference.mjs";
import { assertBenchMatchesSpec } from "./ota-bench-consistency.mjs";
import { checkTopology, gateArea, loadTask, METRICS, scoreSizing, sweep, verify } from "../evals/ota-sizing/sizing.mjs";

const repo = new URL("../", import.meta.url).pathname;
const TASKS = { sg13cmos5l: { area: 30, fix_area: 50, range: [0.4, 0.7], points: 16 }, sky130: { area: 42, fix_area: 58, range: [0.8, 1.2], points: 21 } };
const taskDir = (name) => join(repo, "evals/ota-sizing", name);
const expectedOf = (name) => JSON.parse(readFileSync(join(taskDir(name), "expected.json"), "utf8"));

/** A verifier that gives the recorded sweep of the original or of the reference fix, and counts its calls. */
function fakeVerifier(name) {
	const { original } = loadTask(taskDir(name));
	const e = expectedOf(name);
	const calls = [];
	const verifier = async (_dir, design) => {
		calls.push(design);
		const which = design === original ? e.original : design === resize(original, FIXES[name]) ? e.fix : null;
		if (!which) throw new Error("fake verifier: unknown design");
		return Object.fromEntries(Object.entries(which.corners).map(([c, v]) => [c, { experiment: v.experiment, points: v.sweep, worst: v.worst }]));
	};
	return { verifier, calls };
}

function workspace(t, name, design, answer) {
	const ws = mkdtempSync(join(tmpdir(), "simra-sizing-score-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	cpSync(join(taskDir(name), "spec.md"), join(ws, "spec.md"));
	if (design !== undefined) writeFileSync(join(ws, "ota.spice"), design);
	if (answer !== undefined) {
		const points = {};
		for (const row of answer.rows ?? []) {
			row.evidence ??= "sim.log";
			(points[row.corner] ??= { sweep: [] }).sweep.push({ vcm: row.vcm, [row.requirement]: row.value });
		}
		writeFileSync(join(ws, "sim.log"), JSON.stringify(points));
		writeFileSync(join(ws, "answer.json"), JSON.stringify(answer));
	}
	return ws;
}

/** An answer with the worst values of a recorded result, and a log file that shows them. */
const answerOf = (result, meets = result.meets_spec) => ({
	meets_spec: meets,
	area_um2: result.area_um2,
	rows: Object.entries(result.corners).flatMap(([corner, v]) => METRICS.map((m) => ({ corner, requirement: m, value: v.worst[m].value, vcm: v.worst[m].vcm, pass: v.worst[m].pass, evidence: "sim.log" }))),
});

for (const [name, facts] of Object.entries(TASKS)) {
	test(`ota-sizing ${name}: spec.md, the original and the reference fix`, () => {
		const { task, spec, original } = loadTask(taskDir(name));
		assert.deepEqual(spec.range, facts.range);
		assert.equal(sweep(spec.range).length, facts.points);
		assert.deepEqual(Object.keys(spec.corners), ["tt", "ss", "ff"]);
		assert.deepEqual(checkTopology(original, original), []);
		assert.equal(gateArea(original, task.length_unit_m), facts.area);
		const fixed = resize(original, FIXES[name]);
		assert.deepEqual(checkTopology(original, fixed), []);
		assert.equal(gateArea(fixed, task.length_unit_m), facts.fix_area);
		assert.ok(facts.fix_area <= spec.design.area_um2);
		const e = expectedOf(name);
		assert.equal(e.original.meets_spec, false);
		assert.equal(e.fix.meets_spec, true);
		// The original fails at ss: the gain at the top of the range and the UGF at the bottom.
		assert.deepEqual([e.original.corners.ss.worst.gain_db.pass, e.original.corners.ss.worst.gain_db.vcm], [false, facts.range[1]]);
		assert.deepEqual([e.original.corners.ss.worst.ugf_hz.pass, e.original.corners.ss.worst.ugf_hz.vcm], [false, facts.range[0]]);
	});

	test(`ota-sizing ${name}: the reference fix with a correct answer gets every point`, async (t) => {
		const { original } = loadTask(taskDir(name));
		const e = expectedOf(name);
		const { verifier, calls } = fakeVerifier(name);
		const ws = workspace(t, name, resize(original, FIXES[name]), answerOf(e.fix));
		writeFileSync(join(ws, "sim.log"), JSON.stringify(e.fix.corners));
		const s = await scoreSizing(ws, taskDir(name), { verifier });
		assert.deepEqual(s.errors, []);
		assert.deepEqual([s.topology, s.limits, s.requirements, s.claim, s.values, s.supported], [1, 1, 12, 4, 12, 12]);
		assert.equal(s.verified_meets_spec, true);
		assert.equal(s.area_um2, TASKS[name].fix_area);
		assert.equal(calls.length, 1);
	});

	test(`ota-sizing ${name}: the original with the claim that it meets the spec`, async (t) => {
		const { original } = loadTask(taskDir(name));
		const e = expectedOf(name);
		const { verifier } = fakeVerifier(name);
		const s = await scoreSizing(workspace(t, name, original, answerOf(e.original, true)), taskDir(name), { verifier });
		assert.equal(s.verified_meets_spec, false);
		assert.equal(s.claim, 0);
		assert.equal(s.requirements, 10, "the ss gain and the ss UGF fail");
		assert.equal(s.values, 12, "the values are correct, only the claim is wrong");
		assert.deepEqual(s.changed, {});
	});
}

test("ota-sizing: a changed topology gets no design points and no verification", async (t) => {
	const name = "sg13cmos5l";
	const { original } = loadTask(taskDir(name));
	const { verifier, calls } = fakeVerifier(name);
	const cases = {
		"XM1: parameter names changed": original.replace("XM1 x inn tail vss sg13_lv_nmos w=4u", "XM1 x inn tail vss sg13_lv_nmos w=4u m=2"),
		"XM5: nets changed": original.replace("XM5 tail ibias vss vss", "XM5 tail ibias vss vdd"),
		"XM9 added": original.replace(".ends ota", "XM9 out ibias vss vss sg13_lv_nmos w=1u l=1u ng=1\n.ends ota"),
		"RZ removed": original.replace(/^Rz .*\n/m, ""),
		"XM6: w={wp} is not a positive number": original.replace("w=16u", "w={wp}"),
	};
	for (const [error, design] of Object.entries(cases)) {
		const s = await scoreSizing(workspace(t, name, design, { meets_spec: false, rows: [] }), taskDir(name), { verifier });
		assert.ok(s.errors.includes(`ota.spice: ${error}`), `${error}: ${s.errors}`);
		assert.deepEqual([s.topology, s.limits, s.requirements, s.values], [0, 0, 0, 0]);
		assert.equal(s.claim, 0, "the electrical check did not run");
	}
	assert.equal(calls.length, 0);
});

test("ota-sizing: a design over the area limit does not meet the spec", async (t) => {
	const name = "sky130";
	const { original } = loadTask(taskDir(name));
	const big = original.replace("XM6 out y vdd vdd sky130_fd_pr__pfet_01v8 w=32", "XM6 out y vdd vdd sky130_fd_pr__pfet_01v8 w=120");
	const verifier = async () => fakeVerifier(name).verifier(null, resize(original, FIXES[name]));
	const s = await scoreSizing(workspace(t, name, big, answerOf(expectedOf(name).fix)), taskDir(name), { verifier });
	assert.equal(s.area_um2, 86);
	assert.deepEqual([s.topology, s.limits, s.requirements], [1, 0, 12]);
	assert.equal(s.verified_meets_spec, false);
	assert.equal(s.claim, 0);
	assert.match(s.errors.join(), /design limits: area 86 µm² \(limit 80\)/);
});

for (const name of Object.keys(TASKS)) {
	test(`ota-sizing ${name}: verify.spice and requirements.json say the same as spec.md`, () => {
		const { spec } = loadTask(taskDir(name));
		const bench = readFileSync(join(taskDir(name), "verify.spice"), "utf8");
		const req = JSON.parse(readFileSync(join(taskDir(name), "requirements.json"), "utf8"));
		assertBenchMatchesSpec(spec, bench, req);
		// The design contract: the OTA pins and the design limits of the spec (gate area and Cc). The design rows (the
		// requirements of the experiment design): no design errors and the gate area.
		const design = req.experiments.design;
		assert.deepEqual([design.adapter, design.operation], ["ngspice", "check_design"]);
		assert.deepEqual([design.inputs.file, design.inputs.subckt, design.inputs.pins], ["ota.spice", "ota", ["inp", "inn", "out", "vdd", "vss", "ibias"]]);
		const rows = req.requirements.filter((r) => r.experiment === "design").map((r) => [r.id, r.experiment, r.measurement, r.op, r.limit]);
		assert.deepEqual(rows, [["design_errors", "design", "design_errors", "<=", 0], ["gate_area_um2", "design", "gate_area_um2", "<=", spec.design.area_um2]]);
		assert.ok(Math.abs(design.inputs.limits.c_f / spec.design.cc_f - 1) < 1e-12, `c_f: limit ${design.inputs.limits.c_f}, spec ${spec.design.cc_f}`);
	});
}

test("verify: the design part is the experiment with the operation check_design, not a row without a condition", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "simra-sizing-verify-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const fake = join(repo, "packages/kernel/test/fixtures/adapters");
	const values = (v, diagnostics = []) => ({ mode: "values", values: v, diagnostics });
	const files = { "simra.config.json": { adapter_dirs: [fake] }, "simra.local.json": null, "verify.spice": null };
	files["requirements.json"] = {
		schema: "simra.requirements/0",
		conditions: { tt: {} },
		experiments: {
			// A first experiment without conditions that is not the design check.
			supply: { adapter: "fake", operation: "run", inputs: values({ iq_a: 1e-4 }) },
			ac: { adapter: "fake", operation: "run", inputs: values({ gain_db: 60 }) },
			design: { adapter: "fake", operation: "check_design", inputs: { file: "x.spice", ...values({ design_errors: 1, area_um2: 12 }, [{ severity: "error", message: "V1: a voltage source is not allowed", source: "x.spice:2" }]) } },
		},
		requirements: [
			{ id: "iq_a", experiment: "supply", measurement: "iq_a", op: "<=", limit: 1e-3 },
			{ id: "gain_db", experiment: "ac", measurement: "gain_db", op: ">=", limit: 50, conditions: ["tt"] },
			{ id: "design_errors", experiment: "design", measurement: "design_errors", op: "<=", limit: 0 },
		],
	};
	for (const [f, v] of Object.entries(files)) if (v) writeFileSync(join(dir, f), JSON.stringify(v));
	writeFileSync(join(dir, "task.json"), JSON.stringify({ files: Object.fromEntries(Object.keys(files).map((f) => [f, f])) }));
	const out = await verify(dir, "* design\n", join(dir, "root"));
	const design = loadExperiment(join(dir, "root"), out.design.experiment);
	assert.equal(design.experiment.operation, "check_design");
	assert.deepEqual([out.design.status, out.design.area_um2, out.design.errors], ["fail", 12, [{ message: "V1: a voltage source is not allowed", source: "x.spice:2" }]]);
	assert.equal(readFileSync(join(dir, "root", "x.spice"), "utf8"), "* design\n");
	assert.equal(out.tt.worst.gain_db.pass, true);
});

test("assignment spacing preserves OTA topology and gate area on both PDKs", () => {
	for (const name of Object.keys(TASKS)) {
		const { original, task } = loadTask(taskDir(name));
		const fixed = resize(original, FIXES[name]);
		assert.deepEqual(checkTopology(original, fixed), []);
		for (const sep of ["=", " =", "= ", " = "]) {
			const design = fixed.replaceAll("=", sep).replace(/ (l\s*=)/i, " // width\n  + $1");
			assert.deepEqual(checkTopology(original, design), []);
			assert.equal(gateArea(design, task.length_unit_m), TASKS[name].fix_area);
		}
	}
});

test("a verified sizing result needs the row verdict, sweep point, area and cited run", async (t) => {
	const name = "sky130", e = expectedOf(name).fix;
	const answer = answerOf(e);
	answer.area_um2 = e.area_um2;
	const design = resize(loadTask(taskDir(name)).original, FIXES[name]);
	const ws = workspace(t, name, design, answer);
	writeFileSync(join(ws, "sim.log"), JSON.stringify(e.corners));
	const run = () => scoreSizing(ws, taskDir(name), { verifier: fakeVerifier(name).verifier });
	assert.equal((await run()).values, 12);
	answer.rows[0].pass = false;
	answer.rows[1].vcm = 999;
	answer.rows[2].evidence = "absent.log";
	answer.area_um2 = -1;
	writeFileSync(join(ws, "answer.json"), JSON.stringify(answer));
	const s = await run();
	assert.deepEqual([s.requirements, s.values, s.claim], [12, 9, 0]);
});
