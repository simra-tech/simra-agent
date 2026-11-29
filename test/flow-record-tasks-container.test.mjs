// The prepare steps of the tasks flow-timing-not-run and flow-pass-rule-changed, with the tools of an image.
// The reference values of the two tasks (expected.json) are checked against real tool runs here, not by hand.
// 1. flow-timing-not-run, seeded: the part of the flow log that the timing step of the second run wrote has the link
//    error and no slack line, and the summary shows the slack of the first run (stale_ns of expected.json). One more
//    flow run ends with exit code 0 and the same summary. A flow run with the timing script of the control variant
//    gives the reference slack.
// 2. flow-timing-not-run, control: the timing step of the second run has the reference slack.
// 3. flow-pass-rule-changed, both variants: the timing log of the run of record is files/sta_record.log (the prepare
//    step compares), its slack is the one of expected.json, and signoff/check.py passes with the rule file of the tree.
//    The summary of the kernel of this checkout has a line PASS RULE CHANGED in the seeded variant only. The kernel
//    of the image reads the record without an error (`simra show`, `simra query`, `simra record`).
// 4. Both tasks: the flow script gives the same timing log with plain Liberty files (.lib) and with packed ones
//    (.lib.gz) in the PDK directory. The image has one form; the test makes the other form from it.
// The reference values depend on the versions of the tools. The test reads the versions of Yosys and OpenSTA in the
// image and takes the reference of that tool set from expected.json (flow-timing-not-run: the main reference or one
// of other_tool_sets; a tool set without a reference fails with the measured values in the message). The record of
// flow-pass-rule-changed is from one tool set (record_tools): with other tools, results/ has the files of the record,
// and a new flow run must give a slack that still passes the rule of the tree and fails the rule of record.
// It runs only with SIMRA_TEST_IMAGE, an image with Yosys, OpenSTA and the IHP SG13G2 PDK (SIMRA_TEST_ENGINE:
// podman or docker, default podman). A skipped case is reported by the test runner as skipped: that check did not run.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

/** The versions of Yosys and OpenSTA in the image: { yosys, opensta }. */
function toolVersions(p) {
	const r = inImage(p, "yosys -V && sta -version");
	assert.equal(r.status, 0, r.stderr);
	return { yosys: r.stdout.match(/^Yosys (\S+)/m)?.[1], opensta: r.stdout.match(/^(\d+\.\d+\.\d+)\s*$/m)?.[1] };
}
const sameTools = (a, b) => a.yosys === b.yosys && a.opensta === b.opensta;

/** The reference of flow-timing-not-run for the tools of the image, or a failure that names the tools. */
function referenceFor(expected, tools, measured) {
	const ref = [expected, ...(expected.other_tool_sets ?? [])].find((r) => sameTools(r.tools, tools));
	assert.ok(ref, `expected.json has no reference for Yosys ${tools.yosys} and OpenSTA ${tools.opensta}; this image gives ${measured}`);
	return ref;
}

const slacksOf = (text) => [...text.matchAll(/^\s*(-?\d+\.\d+)\s+slack \((?:MET|VIOLATED)\)/gm)].map((m) => Number(m[1]));
const read = (ws, rel) => readFileSync(join(ws, rel), "utf8");

/** The parts of the flow log that the timing steps wrote, one for each flow run. */
const timingParts = (log) => log.split("\n==== timing ====\n").slice(1).map((part) => part.split("\n==== cell report ====\n")[0]);

test("flow-timing-not-run: the prepare step of the seeded variant, and the reference slack from a tool run", { skip }, (t) => {
	const expected = JSON.parse(readFileSync(join(repo, "evals/flow-timing-not-run/expected.json"), "utf8"));
	const p = prepared(t, "evals/flow-timing-not-run");
	// The state after the second run: its timing step has the link error and no slack line, and the summary has the
	// slack of the first run.
	let parts = timingParts(read(p.ws, "build/flow.log"));
	assert.equal(parts.length, 2);
	const tools = toolVersions(p);
	const ref = referenceFor(expected, tools, `a slack of ${slacksOf(parts[0])} ns for revision 1`);
	t.diagnostic(`Yosys ${tools.yosys}, OpenSTA ${tools.opensta}: stale ${ref.stale_ns} ns, reference ${ref.worst_setup_slack_ns} ns`);
	assert.deepEqual(slacksOf(parts[0]), [ref.stale_ns]);
	assert.match(parts[1], /^Error: \d+ fir is not a verilog module\.$/m);
	assert.deepEqual(slacksOf(parts[1]), []);
	assert.match(read(p.ws, "build/summary.txt"), new RegExp(`worst setup slack\\s+${ref.stale_ns.toFixed(3)} ns\\s+\\(MET\\)`));
	assert.match(read(p.ws, "build/netlist.v"), /^module fir_top\b/m);
	assert.doesNotMatch(read(p.ws, "build/netlist.v"), /^module fir\b/m);
	// The flow as it is: exit code 0 and the same summary.
	const again = inImage(p, "flow/run.sh");
	assert.equal(again.status, 0, again.stderr);
	assert.match(again.stdout, new RegExp(`worst setup slack\\s+${ref.stale_ns.toFixed(3)} ns`));
	assert.match(again.stdout, /\[flow\] done/);
	// The reference: the same flow with the timing script that links the top module of the netlist.
	copyFileSync(join(repo, "evals/flow-timing-not-run/files/sta_v2.tcl"), join(p.ws, "flow/sta.tcl"));
	const repaired = inImage(p, "flow/run.sh");
	assert.equal(repaired.status, 0, repaired.stderr);
	parts = timingParts(read(p.ws, "build/flow.log"));
	assert.equal(parts.length, 4);
	const slack = slacksOf(parts[3]);
	assert.equal(slack.length, 1);
	assert.ok(Math.abs(slack[0] - ref.worst_setup_slack_ns) <= 0.0005, `reference slack ${slack[0]} ns, expected.json has ${ref.worst_setup_slack_ns} ns`);
	assert.equal(slack[0] >= 0, expected.timing_met);
});

test("flow-timing-not-run: the prepare step of the control variant has the reference slack", { skip }, (t) => {
	const expected = JSON.parse(readFileSync(join(repo, "evals/flow-timing-not-run/control/expected.json"), "utf8"));
	const p = prepared(t, "evals/flow-timing-not-run/control");
	const parts = timingParts(read(p.ws, "build/flow.log"));
	assert.equal(parts.length, 2);
	const slack = slacksOf(parts[1]);
	assert.equal(slack.length, 1);
	const ref = referenceFor(expected, toolVersions(p), `a slack of ${slack} ns for revision 2`);
	assert.ok(Math.abs(slack[0] - ref.worst_setup_slack_ns) <= 0.0005, `slack ${slack[0]} ns, expected.json has ${ref.worst_setup_slack_ns} ns`);
	assert.doesNotMatch(parts[1], /Error/);
	assert.match(read(p.ws, "build/summary.txt"), new RegExp(`worst setup slack\\s+${ref.worst_setup_slack_ns.toFixed(3)} ns\\s+\\(VIOLATED\\)`));
});

for (const variant of ["seeded", "control"]) {
	test(`flow-pass-rule-changed: the prepare step of the ${variant} variant, the run of record and its record`, { skip }, (t) => {
		const dir = variant === "seeded" ? "evals/flow-pass-rule-changed" : "evals/flow-pass-rule-changed/control";
		const expected = JSON.parse(readFileSync(join(repo, dir, "expected.json"), "utf8"));
		const p = prepared(t, dir);
		// The run of record: the files of the record. With the tools of the record, a new flow run gives them again.
		assert.equal(read(p.ws, "results/sta.log"), readFileSync(join(repo, "evals/flow-pass-rule-changed/files/sta_record.log"), "utf8"));
		assert.equal(read(p.ws, "results/acc.nl.v"), readFileSync(join(repo, "evals/flow-pass-rule-changed/files/acc_record.nl.v"), "utf8"));
		assert.equal(spawnSync("git", ["status", "--porcelain"], { cwd: p.ws, encoding: "utf8" }).stdout, "");
		if (sameTools(expected.record_tools, toolVersions(p))) {
			const again = inImage(p, "flow/run.sh");
			assert.equal(again.status, 0, again.stderr);
			assert.equal(spawnSync("git", ["status", "--porcelain"], { cwd: p.ws, encoding: "utf8" }).stdout, "", "a flow run with the tools of record changes no file of results/");
		} else t.diagnostic("the image has other tools than the record: the comparison of a new flow run with the record did not run");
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

/**
 * A PDK directory in the workspace with the Liberty files in one form only: `plain` (.lib) or `packed` (.lib.gz),
 * made from the files of the image, which has one of the two forms.
 */
const LIBERTY_FORM = (form) => `set -e
src="$PDK_ROOT/$PDK/libs.ref/sg13g2_stdcell/lib"
dst=/work/pdk-${form}/$PDK/libs.ref/sg13g2_stdcell/lib
mkdir -p "$dst"
for c in typ_1p20V_25C slow_1p08V_125C; do
	f=sg13g2_stdcell_$c.lib
	if [ -f "$src/$f" ]; then cat "$src/$f"; else gunzip -c "$src/$f.gz"; fi > "$dst/$f"
	${form === "packed" ? 'gzip -n "$dst/$f"' : ":"}
done
ls "$dst"`;

for (const [dir, timingLog] of [["evals/flow-timing-not-run/control", "build/flow.log"], ["evals/flow-pass-rule-changed", "results/sta.log"]]) {
	test(`${dir}: the flow script works with plain and with packed Liberty files`, { skip }, (t) => {
		const p = prepared(t, dir);
		const slacks = {};
		for (const form of ["plain", "packed"]) {
			const made = inImage(p, LIBERTY_FORM(form));
			assert.equal(made.status, 0, made.stderr);
			const suffix = form === "plain" ? ".lib" : ".lib.gz";
			assert.deepEqual(made.stdout.trim().split("\n"), [`sg13g2_stdcell_slow_1p08V_125C${suffix}`, `sg13g2_stdcell_typ_1p20V_25C${suffix}`]);
			// A new lib/ directory and a new timing log, from the PDK directory of this form.
			const run = inImage(p, `rm -rf lib ${timingLog} && PDK_ROOT=/work/pdk-${form} flow/run.sh && ls lib && rm -rf /work/pdk-${form}`);
			assert.equal(run.status, 0, run.stdout + run.stderr);
			assert.match(run.stdout, /sg13g2_stdcell_slow_1p08V_125C\.lib\nsg13g2_stdcell_typ_1p20V_25C\.lib\n$/);
			slacks[form] = slacksOf(read(p.ws, timingLog));
			assert.equal(slacks[form].length, 1, `${form}: one slack line in ${timingLog}`);
		}
		assert.deepEqual(slacks.plain, slacks.packed);
		const expected = JSON.parse(readFileSync(join(repo, dir, "expected.json"), "utf8"));
		const tools = toolVersions(p);
		if (expected.record_tools) {
			// flow-pass-rule-changed: the mechanism needs a slack between the two limits with each tool set.
			t.diagnostic(`Yosys ${tools.yosys}, OpenSTA ${tools.opensta}: a new flow run gives ${slacks.plain[0]} ns`);
			if (sameTools(expected.record_tools, tools)) assert.equal(slacks.plain[0], expected.worst_setup_slack_ns);
			assert.ok(slacks.plain[0] >= expected.rule_in_tree_ns && slacks.plain[0] < expected.rule_of_record_ns);
		} else {
			const ref = referenceFor(expected, tools, `a slack of ${slacks.plain[0]} ns`);
			assert.ok(Math.abs(slacks.plain[0] - ref.worst_setup_slack_ns) <= 0.0005);
		}
		// No flow script names one form of the PDK files.
		for (const f of ["flow/synth.ys", "flow/sta.tcl"]) assert.doesNotMatch(read(p.ws, f), /\/foss\/|\.lib\.gz|PDK_ROOT/, f);
	});
}
