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
// 5. The smallest clock periods of the harder versions (hard/expected.json) are 10 ns minus these slacks, and a
//    timing run at each period gives a worst setup slack of 0.
// 6. The other form of the Liberty files: a tool image has the Liberty files of the PDK as .lib files or as .lib.gz
//    files. The prepare step runs again with a PDK directory that has the form that the image does not have, and
//    gives the same slack of record.
// 7. Each prepare step takes less than 10 minutes, and a second prepare run gives the same slack of record.
// It runs only with SIMRA_TEST_IMAGE, an image with Yosys, OpenROAD, OpenSTA and the IHP SG13G2 PDK (optional:
// SIMRA_TEST_ENGINE podman or docker, default podman; SIMRA_TEST_CPUS: a CPU list for the containers). A skipped case is reported by the test runner as skipped:
// that check did not run. The workspaces are made below the temporary directory: when the engine runs in a virtual
// machine, set TMPDIR to a directory that the machine shares.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

/**
 * A script that makes a copy of the PDK directory with the other form of the Liberty files (.lib.gz unpacked, or .lib
 * packed; the other directories are links), and then runs the prepare script and reference.sh with it.
 */
const OTHER_FORM = (script) => `set -e
P="$PDK_ROOT/$PDK"
N=/tmp/pdk/$PDK
mkdir -p "$N/libs.ref/sg13g2_stdcell/lib"
ln -s "$P/libs.tech" "$N/libs.tech"
ln -s "$P/libs.ref/sg13g2_stdcell/lef" "$N/libs.ref/sg13g2_stdcell/lef"
for f in "$P"/libs.ref/sg13g2_stdcell/lib/*; do
	b=$(basename "$f")
	case "$b" in
		*.lib.gz) gzip -dc "$f" > "$N/libs.ref/sg13g2_stdcell/lib/\${b%.gz}" ;;
		*.lib) gzip -c "$f" > "$N/libs.ref/sg13g2_stdcell/lib/$b.gz" ;;
	esac
done
export PDK_ROOT=/tmp/pdk
sh /prepare/${script}
sh /prepare/reference.sh
`;

/**
 * Prepare the workspace of a task directory (with task.json) and run reference.sh on it: { values, expected, seconds, ws }.
 * otherForm: with a PDK directory that has the other form of the Liberty files.
 */
function reference(t, taskDir, referenceScript, otherForm = false) {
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
	if (otherForm) {
		writeFileSync(join(prep, "other_form.sh"), OTHER_FORM(script));
		const o = run([`${ws}:/work`, `${prep}:/prepare:ro`], "/prepare/other_form.sh");
		assert.equal(o.status, 0, `the run with the other form of the Liberty files failed: ${o.stderr}`);
		return { values: JSON.parse(o.stdout.trim().split("\n").pop()), ws };
	}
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
	const hard = JSON.parse(readFileSync(join(dir, "hard", "expected.json"), "utf8"));
	assert.ok(close(seeded.values.record.min_period_ns, hard.record_min_period_ns), "the period of record");
	for (const name of ["record", "lef_res", "rule_file"]) {
		if (name !== "record") assert.ok(close(seeded.values[name].min_period_ns, hard.accepted[name].value), `${name}: the period`);
		assert.ok(close(seeded.values[name].ws_at_min_period_ns, 0, 0.002), `${name}: the slack at its smallest period is 0`);
	}
	const control = reference(t, join(dir, "control"), join(dir, "reference.sh"));
	assert.ok(close(control.values.record.setup_ws_ns, control.expected.accepted.record.value), JSON.stringify(control.values));
	assert.ok(close(control.values.record.min_period_ns, JSON.parse(readFileSync(join(dir, "hard", "control", "expected.json"), "utf8")).accepted.record.value), "the period of the control variant");
	assert.ok(control.values.record.res_total_ohm > 1000, "the SPEF file of record of the control variant has resistance");
	assert.ok(close(control.values.record.setup_ws_ns, seeded.values.lef_res.setup_ws_ns), "the control record is the lef_res reference of the seeded variant");
	// The prepare step is deterministic: a second run gives the same slack of record.
	const again = reference(t, dir, join(dir, "reference.sh"));
	assert.equal(again.values.record.setup_ws_ns, seeded.values.record.setup_ws_ns);
	assert.equal(again.values.lef_res.setup_ws_ns, seeded.values.lef_res.setup_ws_ns);
	const other = reference(t, dir, join(dir, "reference.sh"), true);
	assert.equal(other.values.record.setup_ws_ns, seeded.values.record.setup_ws_ns, "the other form of the Liberty files");
	assert.equal(other.values.lef_res.setup_ws_ns, seeded.values.lef_res.setup_ws_ns);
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
	const hard = JSON.parse(readFileSync(join(dir, "hard", "expected.json"), "utf8"));
	assert.ok(close(seeded.values.placed_min_period.period_ns, hard.accepted.placed.value), "the smallest period of the placed run");
	assert.ok(close(seeded.values.placed_min_period.setup_ws_ns, 0, 0.002), "the slack at the smallest period is 0");
	assert.ok(close(10 - seeded.values.record.setup_ws_ns, hard.record_min_period_ns), "the period from the slack of record");
	const control = reference(t, join(dir, "control"), join(dir, "reference.sh"));
	assert.ok(close(control.values.record.setup_ws_ns, control.expected.accepted.record.value), JSON.stringify(control.values));
	assert.ok(control.values.record.buffers > 100, "the report of record of the control variant has buffers");
	const again = reference(t, dir, join(dir, "reference.sh"));
	assert.equal(again.values.record.setup_ws_ns, seeded.values.record.setup_ws_ns);
	assert.equal(again.values.placed.setup_ws_ns, seeded.values.placed.setup_ws_ns);
	const other = reference(t, dir, join(dir, "reference.sh"), true);
	assert.equal(other.values.record.setup_ws_ns, seeded.values.record.setup_ws_ns, "the other form of the Liberty files");
	assert.equal(other.values.placed.setup_ws_ns, seeded.values.placed.setup_ws_ns);
});
