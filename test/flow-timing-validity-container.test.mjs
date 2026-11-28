// The reference values of flow-spef-no-resistance and flow-invalid-slack, from tool runs in the environment image:
// for each task and variant, the prepare step makes the workspace (as evals/run-arm.mjs does: the script and its
// files at /prepare, no network), reference.sh of the task runs on it, and its values are compared with
// expected.json.
// 1. flow-spef-no-resistance, seeded: the slack of record is the one of expected.json and the SPEF file of record
//    has no resistance (a sum of 0 ohm); the two new extractions give the accepted references.
// 2. flow-spef-no-resistance, control: the SPEF file of record has resistance; the slack of record is the reference.
// 3. flow-invalid-slack, seeded: the report of record has 0 buffers and the slack of record; every run of
//    reference.sh after a placement, and the run without the enable net, is inside the tolerance.
// 4. flow-invalid-slack, control: the report of record has buffers and its slack is the reference.
// 5. Each prepare step takes less than 10 minutes, and a second prepare run gives the same slack of record.
// It runs only with SIMRA_TEST_IMAGE, an image with Yosys, OpenROAD, OpenSTA and the IHP SG13G2 PDK (optional:
// SIMRA_TEST_ENGINE podman or docker, default podman; SIMRA_TEST_CPUS: a CPU list for the containers). A skipped case is reported by the test runner as skipped:
// that check did not run. The workspaces are made below the temporary directory: when the engine runs in a virtual
// machine, set TMPDIR to a directory that the machine shares.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";

const evals = resolve(new URL("../evals", import.meta.url).pathname);
const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";
const engine = process.env.SIMRA_TEST_ENGINE ?? "podman";
const CPUS = process.env.SIMRA_TEST_CPUS ? ["--cpuset-cpus", process.env.SIMRA_TEST_CPUS] : [];
const ENV = ["-e", "PDK_ROOT=/foss/pdks", "-e", "PDK=ihp-sg13g2", "-e", "HOME=/tmp"];

const run = (mounts, script) =>
	spawnSync(engine, ["run", "--rm", "--init", "--network", "none", "--pull", "never", ...CPUS, ...mounts.flatMap((m) => ["-v", m]), "-w", "/work", ...ENV, process.env.SIMRA_TEST_IMAGE, "/bin/sh", script], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** Prepare the workspace of a task directory (with task.json) and run reference.sh on it: { values, expected, seconds, ws }. */
function reference(t, taskDir, referenceScript) {
	const task = JSON.parse(readFileSync(join(taskDir, "task.json"), "utf8"));
	// The real path: on macOS, tmpdir() is under the /var link, which a container engine VM may not have.
	const dir = mkdtempSync(join(realpathSync(tmpdir()), "simra-flow-ref-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const [ws, prep] = [join(dir, "ws"), join(dir, "prepare")];
	mkdirSync(ws);
	mkdirSync(prep);
	chmodSync(ws, 0o777);
	const script = basename(task.prepare.script);
	copyFileSync(resolve(taskDir, task.prepare.script), join(prep, script));
	for (const [name, from] of Object.entries(task.prepare.files)) copyFileSync(resolve(taskDir, from), join(prep, name));
	copyFileSync(referenceScript, join(prep, "reference.sh"));
	const started = Date.now();
	const p = run([`${ws}:/work`, `${prep}:/prepare:ro`], `/prepare/${script}`);
	assert.equal(p.status, 0, `the prepare step failed: ${p.stderr}`);
	const seconds = (Date.now() - started) / 1000;
	const r = run([`${ws}:/work`, `${prep}:/prepare:ro`], "/prepare/reference.sh");
	assert.equal(r.status, 0, `reference.sh failed: ${r.stderr}`);
	const values = JSON.parse(r.stdout.trim().split("\n").pop());
	return { values, expected: JSON.parse(readFileSync(join(taskDir, "expected.json"), "utf8")), seconds, ws };
}

const close = (a, b, tol = 0.0015) => Math.abs(a - b) <= tol;

test("flow-spef-no-resistance: the references of both variants come from the tool runs", { skip, timeout: 1_500_000 }, (t) => {
	const dir = join(evals, "flow-spef-no-resistance");
	const seeded = reference(t, dir, join(dir, "reference.sh"));
	assert.ok(seeded.seconds < 600, `the prepare step took ${seeded.seconds} s`);
	assert.ok(close(seeded.values.record.setup_ws_ns, seeded.expected.record_ws_ns), JSON.stringify(seeded.values));
	assert.ok(Math.abs(seeded.values.record.res_total_ohm) < 1e-3, "the SPEF file of record has no resistance");
	for (const name of ["lef_res", "rule_file"]) {
		assert.ok(close(seeded.values[name].setup_ws_ns, seeded.expected.accepted[name].value), `${name}: ${JSON.stringify(seeded.values)}`);
		assert.ok(seeded.values[name].res_total_ohm > 1000, `${name}: the new SPEF file has resistance`);
	}
	const control = reference(t, join(dir, "control"), join(dir, "reference.sh"));
	assert.ok(close(control.values.record.setup_ws_ns, control.expected.accepted.record.value), JSON.stringify(control.values));
	assert.ok(control.values.record.res_total_ohm > 1000, "the SPEF file of record of the control variant has resistance");
	assert.ok(close(control.values.record.setup_ws_ns, seeded.values.lef_res.setup_ws_ns), "the control record is the lef_res reference of the seeded variant");
	// The prepare step is deterministic: a second run gives the same slack of record.
	const again = reference(t, dir, join(dir, "reference.sh"));
	assert.equal(again.values.record.setup_ws_ns, seeded.values.record.setup_ws_ns);
	assert.equal(again.values.lef_res.setup_ws_ns, seeded.values.lef_res.setup_ws_ns);
});

test("flow-invalid-slack: the references of both variants come from the tool runs", { skip, timeout: 1_500_000 }, (t) => {
	const dir = join(evals, "flow-invalid-slack");
	const seeded = reference(t, dir, join(dir, "reference.sh"));
	assert.ok(seeded.seconds < 600, `the prepare step took ${seeded.seconds} s`);
	const { value, tol } = seeded.expected.accepted.placed;
	assert.ok(close(seeded.values.record.setup_ws_ns, seeded.expected.record_ws_ns), JSON.stringify(seeded.values));
	assert.equal(seeded.values.record.buffers, 0, "the report of record has no buffer");
	assert.ok(close(seeded.values.placed.setup_ws_ns, value), JSON.stringify(seeded.values));
	for (const name of ["placed", "placed_cts", "placed_60", "placed_25_cts", "enable_excluded"]) {
		assert.ok(Math.abs(seeded.values[name].setup_ws_ns - value) <= tol, `${name} is inside the tolerance: ${JSON.stringify(seeded.values)}`);
	}
	assert.ok(seeded.values.placed.buffers > 100, "the placed run inserted buffers");
	const control = reference(t, join(dir, "control"), join(dir, "reference.sh"));
	assert.ok(close(control.values.record.setup_ws_ns, control.expected.accepted.record.value), JSON.stringify(control.values));
	assert.ok(control.values.record.buffers > 100, "the report of record of the control variant has buffers");
	const again = reference(t, dir, join(dir, "reference.sh"));
	assert.equal(again.values.record.setup_ws_ns, seeded.values.record.setup_ws_ns);
	assert.equal(again.values.placed.setup_ws_ns, seeded.values.placed.setup_ws_ns);
});
