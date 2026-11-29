// The operating-limit gate (gates.limits) is never left out of a verdict: a gate without an experiment is an error of
// the file, and a planned run of the gate that did not start gives a row that is not run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { limitsGateRows, type RequirementsFile, type ResultRecord, runCheck, sha256File, validateRequirements } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

// One requirement on the fake adapter (x = 1.5 V). The fake adapter is not an ngspice simulate or a xyce hb experiment.
const file = (gates: unknown, inputs: Record<string, unknown> = { mode: "ok" }) => ({
	schema: "simra.requirements/0",
	conditions: {},
	experiments: { bench: { adapter: "fake", operation: "run", inputs } },
	requirements: [{ id: "output", experiment: "bench", measurement: "x", unit: "V", op: ">=", limit: 1 }],
	...(gates ? { gates } : {}),
});

function designRoot(t: { after: (fn: () => void) => void }, requirements: unknown): string {
	const root = mkdtempSync(join(tmpdir(), "simra-limits-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")] }));
	writeFileSync(join(root, "requirements.json"), JSON.stringify(requirements));
	return root;
}

test("gates.limits without an experiment is an error of the file, not a check that passes without the gate", async (t) => {
	// No requirement cites an ngspice simulate or a xyce hb experiment: the default list of the gate is empty.
	const root = designRoot(t, file({ limits: {} }));
	const message = /gates\.limits: no requirement cites an ngspice simulate or a xyce hb experiment, so the gate has no experiment and would give no row\. Name the experiments of the gate in gates\.limits\.experiments, or remove the gate\./;
	assert.match(validateRequirements(file({ limits: {} }) as unknown as RequirementsFile).join("\n"), message);
	await assert.rejects(runCheck({ root }), message);
	const out = spawnSync(process.execPath, [cli, "--root", root, "check"], { encoding: "utf8" });
	assert.equal(out.status, 1);
	assert.match(out.stderr, message);
	assert.equal(existsSync(join(root, "simra", "experiments")), false, "no experiment started");
	// An empty list is the same fault.
	assert.match(validateRequirements(file({ limits: { experiments: [] } }) as unknown as RequirementsFile).join("\n"), /gates\.limits: experiments must list the experiments of the gate/);

	// Control: the same file without the gate passes, and a gate with an experiment is valid.
	const { verdict } = await runCheck({ root: designRoot(t, file(null)) });
	assert.equal(verdict.status, "pass");
	assert.deepEqual(validateRequirements(file({ limits: { experiments: ["bench"] } }) as unknown as RequirementsFile), []);
	const simulate = { ...file({ limits: {} }), experiments: { bench: { adapter: "ngspice", operation: "simulate", inputs: { deck: "tb.spice" } } } };
	assert.deepEqual(validateRequirements(simulate as unknown as RequirementsFile), [], "the default list has the ngspice simulate experiment");
});

test("gates.limits: a planned run that the check did not start gives a gate row that is not run", async (t) => {
	// One experiment at a time. The check is cancelled while the bench runs, before the run of the gate starts.
	const slow = file({ limits: { experiments: ["bench"] } }, { mode: "slow", seconds: 0.6 });
	const root = designRoot(t, slow);
	const stop = new AbortController();
	const running = runCheck({ root, signal: stop.signal, parallel: 1 });
	const experiments = join(root, "simra", "experiments");
	for (let i = 0; i < 500 && !(existsSync(experiments) && readdirSync(experiments).length > 0); i++) await new Promise((r) => setTimeout(r, 20));
	stop.abort();
	const { verdict } = await running;
	assert.equal(readdirSync(experiments).length, 1, "the run of the gate did not start");
	const gate = verdict.rows.filter((r) => r.gate?.name === "limits");
	assert.equal(gate.length, 1, "the gate has its row");
	assert.equal(gate[0].status, "not_run");
	assert.equal(gate[0].requirement, "gate limits");
	assert.equal(gate[0].gate?.stage, "bench");
	assert.equal(gate[0].experiment, null);
	assert.equal(gate[0].reason, "the check was cancelled before this experiment");
	assert.equal(verdict.status, "incomplete");
	assert.equal(verdict.counts.not_run, 2, "the row of the requirement and the row of the gate");

	// Control: the same check to its end. The run of the gate started, and its row names its experiment.
	const { verdict: whole } = await runCheck({ root: designRoot(t, slow), parallel: 1 });
	const row = whole.rows.filter((r) => r.gate?.name === "limits");
	assert.equal(row.length, 1);
	assert.notEqual(row[0].experiment, null);
	assert.notEqual(row[0].reason, "the check was cancelled before this experiment");
	assert.equal(whole.rows.find((r) => r.requirement === "output")?.status, "pass");
});

test("limitsGateRows: a run with its table gives the rows of the table; a run without a result gives one row that is not run", (t) => {
	const root = mkdtempSync(join(tmpdir(), "simra-limits-rows-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const dir = join(root, "simra", "experiments", "g1", "work");
	mkdirSync(dir, { recursive: true });
	const limit = { id: "mos_lv_vds_max", class: "mos_lv", quantity: "vds", op: "<=", limit: 1.6, source: "model card", assumption: null, description: null, at: "dc", value: 1.2, device: "m.x1.m1", status: "pass", reason: null };
	writeFileSync(join(dir, "limits.json"), JSON.stringify({ limits: [limit] }));
	const result = { status: "completed", outputs: [{ path: "simra/experiments/g1/work/limits.json", sha256: sha256File(join(dir, "limits.json")), role: "device_limits" }], measurements: {}, diagnostics: [] } as unknown as ResultRecord;
	const rows = limitsGateRows(
		[
			{ experiment: "bench", condition: "tt", id: "g1", result },
			{ experiment: "bench", condition: "ss", id: null, result: null },
		],
		root,
	);
	assert.deepEqual(rows.map((r) => [r.condition, r.requirement, r.status, r.experiment]), [["ss", "gate limits", "not_run", null], ["tt", "gate limits mos_lv_vds_max", "pass", "g1"]]);
	assert.equal(rows[0].reason, "the check was cancelled before this experiment");
});
