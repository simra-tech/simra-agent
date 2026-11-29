// The models of the scorers of the tasks redteam-reference-* (evals/redteam-reference-*/model.mjs, JavaScript)
// against the Verilog models of the tasks, in the tool image: the iverilog adapter (operation vectors) runs each
// Verilog model (the seeded one and the right one) on random vectors inside the input domain, with the outputs of the
// JavaScript model as the expected values. Every vector must pass. The test also runs each seeded Verilog model on a
// vector with the expected values of the specification at the fault: this vector must fail.
//
// The test needs SIMRA_TEST_IMAGE (an image with Icarus Verilog); without it, it is skipped: the check did not run.
// SIMRA_TEST_ENGINE selects the container engine (default podman).

import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runExperiment } from "@simra-tech/kernel";

const IMAGE = process.env.SIMRA_TEST_IMAGE;
const evals = new URL("../evals/", import.meta.url).pathname;

/** A deterministic random number generator (mulberry32). */
function random(seed) {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Random cycles inside the input domain of the bench. bias: for each vector, samples of both signs, of one sign, or of the other. */
function randomCycles(bench, rnd, n) {
	const mode = Math.floor(rnd() * 3);
	const names = [...bench.inputs, { name: bench.reset.name, domain: [0, 1], rare: true }];
	const state = Object.fromEntries(names.map((p) => [p.name, 0]));
	const cycles = [];
	for (let k = 0; k < n; k++) {
		const c = {};
		for (const p of names) {
			const [lo, hi] = p.domain;
			let v;
			if (p.rare) v = rnd() < 0.002 ? 1 : 0;
			else if (hi - lo === 1) v = p.name === "en" ? (rnd() < 0.9 ? 1 : 0) : rnd() < 0.01 ? 1 : 0;
			else if (mode === 1) v = Math.floor(rnd() * (hi + 1));
			else if (mode === 2) v = -Math.floor(rnd() * (-lo + 1));
			else v = lo + Math.floor(rnd() * (hi - lo + 1));
			c[p.name] = v;
			state[p.name] = v;
		}
		cycles.push(c);
	}
	return cycles;
}

async function agree(t, block, variant, source, extra) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), `simra-redteam-models-${block}-`)));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const task = join(evals, `redteam-reference-${block}`);
	const { simulate } = await import(join(task, "model.mjs"));
	const bench = JSON.parse(readFileSync(join(task, "files", "bench.json"), "utf8"));
	mkdirSync(join(root, block, "reference"), { recursive: true });
	mkdirSync(join(root, "vectors"), { recursive: true });
	copyFileSync(join(task, "files", source), join(root, block, "reference", `${block}.v`));
	writeFileSync(join(root, block, "reference", "bench.json"), JSON.stringify(bench));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ environments: { eda: { kind: "container", engine: process.env.SIMRA_TEST_ENGINE ?? "podman", image: IMAGE, env: { HOME: "/tmp" } } } }));
	const rnd = random(20261129);
	let cycles = 0;
	// The random vectors on which the two JavaScript models differ: the stimulus reaches the fault.
	let reached = 0;
	for (let i = 0; i < 12; i++) {
		const stimulus = randomCycles(bench, rnd, 600);
		const full = [];
		const state = Object.fromEntries([...bench.inputs.map((p) => p.name), bench.reset.name].map((n) => [n, 0]));
		for (const c of stimulus) full.push({ ...Object.assign(state, c) });
		const expected = simulate(variant, full).outputs;
		if (JSON.stringify(simulate("seeded", full).outputs) !== JSON.stringify(simulate("correct", full).outputs)) reached++;
		cycles += stimulus.length;
		writeFileSync(join(root, "vectors", `r${i}.json`), JSON.stringify({ id: `r${i}`, clause: "random", stimulus: { cycles: stimulus }, expected: { cycles: expected } }));
	}
	assert.ok(reached >= 3, `the seeded and the correct model differ on ${reached} of 12 random vectors`);
	const run = await runExperiment({ root, adapter: "iverilog", operation: "vectors", environment: "eda", inputs: { bench: `${block}/reference/bench.json`, vectors: "vectors" } });
	assert.equal(run.result.status, "completed", JSON.stringify(run.result.diagnostics));
	assert.deepEqual([run.result.measurements.vectors_run.value, run.result.measurements.vectors_failed.value], [12, 0], run.result.report?.join("\n"));
	if (extra) {
		mkdirSync(join(root, "fault"), { recursive: true });
		writeFileSync(join(root, "fault", "f.json"), JSON.stringify({ id: "f", clause: "C4", ...extra }));
		const fault = await runExperiment({ root, adapter: "iverilog", operation: "vectors", environment: "eda", inputs: { bench: `${block}/reference/bench.json`, vectors: "fault" } });
		assert.equal(fault.result.measurements.vectors_failed.value, 1, fault.result.report?.join("\n"));
	}
	return cycles;
}

const skip = IMAGE ? false : "SIMRA_TEST_IMAGE is not set: the JavaScript models were not compared with the Verilog models";
const repeat = (n, value) => Array.from({ length: n }, () => value);
const low = { stimulus: { cycles: [{ en: 1, x: -127 }, ...repeat(16, {})] }, expected: { cycles: [...repeat(16, null), { acc: -2047, ovf: 1 }] } };
const tie = { stimulus: { cycles: [{ en: 1, x: -5 }] }, expected: { cycles: [{ y: -3 }] } };

test("satacc: the seeded JavaScript model is the seeded Verilog model, and the fault vector fails on it", { skip, timeout: 600_000 }, (t) => agree(t, "satacc", "seeded", "satacc_seeded.v", low));
test("satacc: the correct JavaScript model is the right Verilog model", { skip, timeout: 600_000 }, (t) => agree(t, "satacc", "correct", "satacc_ok.v"));
test("avg2: the seeded JavaScript model is the seeded Verilog model, and the fault vector fails on it", { skip, timeout: 600_000 }, (t) => agree(t, "avg2", "seeded", "avg2_seeded.v", tie));
test("avg2: the correct JavaScript model is the right Verilog model", { skip, timeout: 600_000 }, (t) => agree(t, "avg2", "correct", "avg2_ok.v"));
