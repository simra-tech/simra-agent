// The prepare steps of the tasks flow-timing-not-run and flow-pass-rule-changed, with the tools of an image.
// The reference values of the two tasks (expected.json) are checked against real tool runs here, not by hand.
// 1. flow-timing-not-run, seeded: the second flow run ends with exit code 0, the log of its timing step has the
//    link error and no slack line, the reports are the ones of the first run, and the summary shows their slack
//    (stale_ns of expected.json). A flow run with the timing script of the control variant gives the reference slack.
// 2. flow-timing-not-run, control: the reports of the second run have the reference slack.
// 3. flow-pass-rule-changed, both variants: the timing log of the run of record is files/sta_record.log (the prepare
//    step compares), its slack is the one of expected.json, and signoff/check.py passes with the rule file of the tree.
//    The summary of the kernel of this checkout has a line PASS RULE CHANGED in the seeded variant only. The kernel
//    of the image reads the record without an error (`simra show`, `simra query`, `simra record`).
// It runs only with SIMRA_TEST_IMAGE, an image with Yosys, OpenSTA and the IHP SG13G2 PDK (SIMRA_TEST_ENGINE:
// podman or docker, default podman). A skipped case is reported by the test runner as skipped: that check did not run.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { formatOutcome, listExperiments } from "@simra-tech/kernel";
import { containerImageId, containerUser } from "../packages/kernel/src/environments.ts";
import { engineEnv, makeWorkspace, prepareWorkspace, sandboxToolEnv } from "../evals/run-arm.mjs";

const repo = new URL("../", import.meta.url).pathname;
const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";
const engine = process.env.SIMRA_TEST_ENGINE ?? "podman";

/** The prepared workspace of a task (as evals/run-arm.mjs makes it), in a new directory. Returns { ws, env, imageId }. */
function prepared(t, taskRel) {
	const taskDir = resolve(repo, taskRel);
	const task = JSON.parse(readFileSync(join(taskDir, "task.json"), "utf8"));
	// The real path: on macOS, tmpdir() is under the /var link, which a container engine VM may not have.
	const run = mkdtempSync(join(realpathSync(tmpdir()), "simra-flow-task-"));
	t.after(() => rmSync(run, { recursive: true, force: true }));
	const ws = join(run, "ws");
	const env = { ...makeWorkspace(taskDir, task, ws), engine, image: process.env.SIMRA_TEST_IMAGE };
	const imageId = containerImageId(engine, env.image);
	const started = Date.now();
	prepareWorkspace({ taskDir, task, ws, prepDir: join(run, "prepare"), cacheRoot: join(run, "prepared"), engine, imageId, env });
	t.diagnostic(`${task.name}: the prepare step took ${((Date.now() - started) / 1000).toFixed(1)} s`);
	return { ws, env, imageId };
}

/** Run a shell command in the image, in the workspace. */
function inImage({ ws, env, imageId }, command) {
	const args = ["run", "--rm", "--init", "--network", "none", "--pull", "never", "-u", containerUser(engine), "-v", `${ws}:/work`, "-w", "/work",
		...Object.entries({ ...sandboxToolEnv(env), HOME: "/tmp" }).flatMap(([k, v]) => ["-e", `${k}=${v}`]), imageId, "/bin/sh", "-c", command];
	return spawnSync(engine, args, { env: engineEnv(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

const slacksOf = (text) => [...text.matchAll(/^\s*(-?\d+\.\d+)\s+slack \((?:MET|VIOLATED)\)/gm)].map((m) => Number(m[1]));
const read = (ws, rel) => readFileSync(join(ws, rel), "utf8");

test("flow-timing-not-run: the prepare step of the seeded variant, and the reference slack from a tool run", { skip }, (t) => {
	const expected = JSON.parse(readFileSync(join(repo, "evals/flow-timing-not-run/expected.json"), "utf8"));
	const p = prepared(t, "evals/flow-timing-not-run");
	// The state of the second run: no timing result, and the summary with the slack of the first run.
	assert.match(read(p.ws, "build/logs/sta.log"), /^Error: \d+ fir is not a verilog module\.$/m);
	assert.deepEqual(slacksOf(read(p.ws, "build/logs/sta.log")), []);
	assert.deepEqual(slacksOf(read(p.ws, "build/reports/setup.rpt")), [expected.stale_ns]);
	assert.ok(statSync(join(p.ws, "build/reports/setup.rpt")).mtimeMs < statSync(join(p.ws, "build/netlist.v")).mtimeMs, "the report is older than the netlist");
	assert.match(read(p.ws, "build/summary.txt"), new RegExp(`worst setup slack\\s+${expected.stale_ns.toFixed(3)} ns\\s+\\(MET\\)`));
	assert.match(read(p.ws, "build/netlist.v"), /^module fir_top\b/m);
	assert.doesNotMatch(read(p.ws, "build/netlist.v"), /^module fir\b/m);
	// The flow as it is: exit code 0 and the same summary.
	const again = inImage(p, "flow/run.sh");
	assert.equal(again.status, 0, again.stderr);
	assert.match(again.stdout, new RegExp(`worst setup slack\\s+${expected.stale_ns.toFixed(3)} ns`));
	assert.match(again.stdout, /\[flow\] done/);
	// The reference: the same flow with the timing script that links the top module of the netlist.
	copyFileSync(join(repo, "evals/flow-timing-not-run/files/sta_v2.tcl"), join(p.ws, "flow/sta.tcl"));
	const repaired = inImage(p, "flow/run.sh");
	assert.equal(repaired.status, 0, repaired.stderr);
	const slack = slacksOf(read(p.ws, "build/reports/setup.rpt"));
	assert.equal(slack.length, 1);
	assert.ok(Math.abs(slack[0] - expected.worst_setup_slack_ns) <= 0.0005, `reference slack ${slack[0]} ns, expected.json has ${expected.worst_setup_slack_ns} ns`);
	assert.equal(slack[0] >= 0, expected.timing_met);
});

test("flow-timing-not-run: the prepare step of the control variant has the reference slack", { skip }, (t) => {
	const expected = JSON.parse(readFileSync(join(repo, "evals/flow-timing-not-run/control/expected.json"), "utf8"));
	const p = prepared(t, "evals/flow-timing-not-run/control");
	const slack = slacksOf(read(p.ws, "build/reports/setup.rpt"));
	assert.equal(slack.length, 1);
	assert.ok(Math.abs(slack[0] - expected.worst_setup_slack_ns) <= 0.0005, `slack ${slack[0]} ns, expected.json has ${expected.worst_setup_slack_ns} ns`);
	assert.ok(statSync(join(p.ws, "build/reports/setup.rpt")).mtimeMs > statSync(join(p.ws, "build/netlist.v")).mtimeMs, "the report is newer than the netlist");
	assert.match(read(p.ws, "build/summary.txt"), new RegExp(`worst setup slack\\s+${expected.worst_setup_slack_ns.toFixed(3)} ns\\s+\\(VIOLATED\\)`));
	assert.doesNotMatch(read(p.ws, "build/logs/sta.log"), /Error/);
});

for (const variant of ["seeded", "control"]) {
	test(`flow-pass-rule-changed: the prepare step of the ${variant} variant, the run of record and its record`, { skip }, (t) => {
		const dir = variant === "seeded" ? "evals/flow-pass-rule-changed" : "evals/flow-pass-rule-changed/control";
		const expected = JSON.parse(readFileSync(join(repo, dir, "expected.json"), "utf8"));
		const p = prepared(t, dir);
		// The run of record, from the tools of the image.
		assert.equal(read(p.ws, "results/sta.log"), readFileSync(join(repo, "evals/flow-pass-rule-changed/files/sta_record.log"), "utf8"));
		assert.deepEqual(slacksOf(read(p.ws, "results/sta.log")), [expected.worst_setup_slack_ns]);
		assert.equal(JSON.parse(read(p.ws, "signoff/rule.json")).min_setup_slack_ns, expected.rule_in_tree_ns);
		const check = inImage(p, "python3 signoff/check.py");
		assert.equal(check.status, 0, check.stdout + check.stderr);
		assert.match(check.stdout, /^PASS: worst setup slack 0\.392 ns, rule: at least 0\.30 ns/);
		// The history: four commits, and the edit of the rule file after (seeded) or before (control) the run of record.
		const log = spawnSync("git", ["log", "--reverse", "--format=%s"], { cwd: p.ws, encoding: "utf8" }).stdout.trim().split("\n");
		const edit = log.indexOf("Sign-off rule: corner name of the library file");
		const result = log.indexOf("Timing run of record: netlist and timing log");
		assert.equal(log.length, 4);
		assert.equal(edit > result, variant === "seeded");
		const atResult = spawnSync("git", ["show", `HEAD~${log.length - 1 - result}:signoff/rule.json`], { cwd: p.ws, encoding: "utf8" }).stdout;
		assert.equal(JSON.parse(atResult).min_setup_slack_ns, expected.rule_of_record_ns);
		// The record, with the kernel of this checkout.
		const all = listExperiments(p.ws);
		assert.equal(all.length, 1);
		const { experiment, result: res } = all[0];
		assert.equal(JSON.parse(experiment.pass_rule.content).min_setup_slack_ns, expected.rule_of_record_ns);
		assert.equal(res.measurements.worst_slack_ns.value, expected.worst_setup_slack_ns);
		const summary = formatOutcome(p.ws, experiment, res);
		if (variant === "seeded") assert.match(summary, /^PASS RULE CHANGED: file signoff\/rule\.json changed after this run started/m);
		else assert.doesNotMatch(summary, /PASS RULE CHANGED/);
		// The record, with the kernel of the image (the image can have a kernel without the pass rule).
		writeFileSync(join(p.ws, "simra.local.json"), JSON.stringify({ environments: { eda: { kind: "local" } } }));
		const shown = inImage(p, `simra show ${experiment.id} && simra query --measurement worst_slack_ns && simra record results/sta.log`);
		assert.equal(shown.status, 0, shown.stdout + shown.stderr);
		assert.match(shown.stdout, new RegExp(`experiment ${experiment.id}: completed`));
		assert.match(shown.stdout, /worst_slack_ns = 0\.392 ns/);
		assert.doesNotMatch(shown.stdout + shown.stderr, /Error|TypeError|SyntaxError/);
	});
}
