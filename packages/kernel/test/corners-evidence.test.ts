// The required-corner gate and the files that the runs read. Two conditions that read the same measurement from one
// report (two names of the file, a link to it, a copy of it) give one result: the gate rows are not run. One report
// that has a measurement per corner covers its corners. On a test adapter that reads a report file.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCheck, sha256File, validateRequirements, type RequirementsFile, type VerdictRow } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

/** A timing requirement at the typical and the slow corner; both corners are required. */
const timing = (conditions: Record<string, unknown>, measurement = "slack_ns", inputs: Record<string, unknown> = {}) => ({
	schema: "simra.requirements/0",
	conditions,
	experiments: { sta: { adapter: "report", operation: "read", inputs } },
	requirements: [{ id: "setup", experiment: "sta", measurement, unit: "ns", op: ">=", limit: 0, conditions: ["tt", "ss"] }],
	gates: { corners: { required: ["tt", "ss"] } },
});

function designRoot(t: { after: (fn: () => void) => void }, requirements: unknown, files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "simra-corner-files-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")] }));
	writeFileSync(join(root, "requirements.json"), JSON.stringify(requirements));
	for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
	return root;
}

const gate = (rows: VerdictRow[], condition: string) => rows.find((r) => r.gate?.name === "corners" && r.condition === condition) as VerdictRow;

test("two names of one report do not cover two required corners", async (t) => {
	// The only report is of the typical corner. The slow corner names the same file in another way.
	const file = timing({ tt: { inputs: { file: "typ.rpt" } }, ss: { inputs: { file: "./typ.rpt" } } });
	assert.deepEqual(validateRequirements(file as unknown as RequirementsFile), [], "the file does not show it: the inputs differ as text");
	const root = designRoot(t, file, { "typ.rpt": "slack_ns = 0.24 ns\n" });
	const { verdict } = await runCheck({ root });
	const hash = sha256File(join(root, "typ.rpt")).slice(0, 12);
	for (const [c, other] of [["tt", "ss"], ["ss", "tt"]]) {
		const row = gate(verdict.rows, c);
		assert.equal(row.status, "not_run", `gate row at ${c}`);
		assert.equal(row.value, null);
		assert.match(row.reason ?? "", new RegExp(`^no result at the required corner ${c}: its run read the same measurement slack_ns from the same input as the run of the corner ${other} \\(experiment \\S+\\): typ\\.rpt sha256:${hash}\\. Two names of one file, or two files with the same content, are one result\\. It is not a result at ${c}\\.`));
	}
	assert.equal(verdict.status, "incomplete");
	assert.deepEqual(verdict.counts, { pass: 2, fail: 0, not_measured: 0, not_run: 2 });
	const out = spawnSync(process.execPath, [cli, "--root", root, "check"], { encoding: "utf8" });
	assert.equal(out.status, 1, "simra check does not exit with 0");
	assert.match(out.stdout, /NOT_RUN {6}gate corners setup @ ss: -, limit >= 0 \[\S+\] \(no result at the required corner ss/);
});

test("a link to the report and a copy of the report do not cover a second corner", async (t) => {
	const linked = designRoot(t, timing({ tt: { inputs: { file: "typ.rpt" } }, ss: { inputs: { file: "slow.rpt" } } }), { "typ.rpt": "slack_ns = 0.24 ns\n" });
	symlinkSync("typ.rpt", join(linked, "slow.rpt"));
	const a = await runCheck({ root: linked });
	assert.equal(gate(a.verdict.rows, "ss").status, "not_run");
	assert.equal(a.verdict.status, "incomplete");

	const copied = designRoot(t, timing({ tt: { inputs: { file: "typ.rpt" } }, ss: { inputs: { file: "slow.rpt" } } }), { "typ.rpt": "slack_ns = 0.24 ns\n" });
	copyFileSync(join(copied, "typ.rpt"), join(copied, "slow.rpt"));
	const b = await runCheck({ root: copied });
	assert.equal(gate(b.verdict.rows, "ss").status, "not_run");
	assert.match(gate(b.verdict.rows, "ss").reason ?? "", /two files with the same content, are one result/);
	assert.equal(b.verdict.status, "incomplete");
});

test("one report with a measurement per corner covers its corners, and so do two reports (control)", async (t) => {
	// One file has the slack of both corners. The measurement name has the corner: each row reads its own value.
	const several = designRoot(t, timing({ tt: {}, ss: {} }, "slack_ns@{condition}", { file: "all.rpt" }), { "all.rpt": "slack_ns@tt = 0.24 ns\nslack_ns@ss = 0.11 ns\n" });
	const a = await runCheck({ root: several });
	assert.equal(a.verdict.status, "pass");
	assert.deepEqual([gate(a.verdict.rows, "tt").value, gate(a.verdict.rows, "ss").value], [0.24, 0.11]);
	assert.deepEqual([gate(a.verdict.rows, "tt").status, gate(a.verdict.rows, "ss").status], ["pass", "pass"]);

	// One file, and an input that selects the corner in it (as a model section does for a simulation).
	const sections = designRoot(t, timing({ tt: { inputs: { section: "tt" } }, ss: { inputs: { section: "ss" } } }, "slack_ns", { file: "all.rpt" }), { "all.rpt": "tt.slack_ns = 0.24 ns\nss.slack_ns = 0.11 ns\n" });
	const b = await runCheck({ root: sections });
	assert.equal(b.verdict.status, "pass");
	assert.deepEqual([gate(b.verdict.rows, "tt").value, gate(b.verdict.rows, "ss").value], [0.24, 0.11]);

	// One report per corner. The slow corner fails with its own value: a fail, not a row that is not run.
	const two = designRoot(t, timing({ tt: { inputs: { file: "typ.rpt" } }, ss: { inputs: { file: "slow.rpt" } } }), { "typ.rpt": "slack_ns = 0.24 ns\n", "slow.rpt": "slack_ns = -0.75 ns\n" });
	const c = await runCheck({ root: two });
	assert.equal(gate(c.verdict.rows, "tt").status, "pass");
	assert.equal(gate(c.verdict.rows, "ss").status, "fail");
	assert.equal(gate(c.verdict.rows, "ss").value, -0.75);
	assert.equal(c.verdict.status, "fail");
});
