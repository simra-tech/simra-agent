// The unit of a row. A requirement with a unit is compared only with a value in that unit: a value without a unit is
// not measured, because the unit of the requirement says nothing about the number that the tool gave.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { evaluateRow, formatVerdict, type Requirement, type ResultRecord, runCheck, sha256File } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

// The fake adapter gives vout = 1.5 with the unit of inputs.units, or without a unit.
const requirements = (units: Record<string, string> | undefined, unit: string | undefined) => ({
	schema: "simra.requirements/0",
	conditions: {},
	experiments: { bench: { adapter: "fake", operation: "run", inputs: { mode: "values", values: { vout: 1.5 }, ...(units ? { units } : {}) } } },
	requirements: [{ id: "output", experiment: "bench", measurement: "vout", ...(unit ? { unit } : {}), op: ">=", limit: 1 }],
});

function designRoot(t: { after: (fn: () => void) => void }, file: unknown): string {
	const root = mkdtempSync(join(tmpdir(), "simra-unit-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")] }));
	writeFileSync(join(root, "requirements.json"), JSON.stringify(file));
	return root;
}

test("a value without a unit is not compared with a limit that has a unit", async (t) => {
	// The requirement is in V. The adapter gives 1.5 without a unit: it can be 1.5 mV.
	const root = designRoot(t, requirements(undefined, "V"));
	const { verdict } = await runCheck({ root });
	const [row] = verdict.rows;
	assert.equal(row.status, "not_measured");
	assert.equal(row.value, 1.5, "the value is shown");
	assert.equal(row.unit, null, "the unit of the requirement is not put on the value");
	assert.equal(row.margin, null);
	assert.match(row.reason ?? "", /^experiment \S+ gave vout without a unit, the requirement expects V\. A value without a unit is not compared with a limit in V\./);
	assert.match(row.reason ?? "", /inputs\.measurements \{"vout": "V"\}/);
	assert.equal(verdict.status, "incomplete");
	assert.match(formatVerdict(root, verdict), /^ {2}NOT_MEASURED output: 1\.5, limit >= 1 /m);
	const out = spawnSync(process.execPath, [cli, "--root", root, "check"], { encoding: "utf8" });
	assert.equal(out.status, 1, "simra check does not exit with 0");
	assert.match(out.stdout, /^check \S+: INCOMPLETE \(0 pass, 0 fail, 1 not measured, 0 not run/);
});

test("a value with the unit of the requirement, and a value without a unit for a requirement without a unit, are compared (control)", async (t) => {
	// The adapter gives the unit of the requirement.
	const volts = await runCheck({ root: designRoot(t, requirements({ vout: "V" }, "V")) });
	assert.equal(volts.verdict.status, "pass");
	assert.equal(volts.verdict.rows[0].unit, "V");
	assert.equal(volts.verdict.rows[0].margin, 0.5);
	// A count or a ratio: no unit on both sides.
	const plain = await runCheck({ root: designRoot(t, requirements(undefined, undefined)) });
	assert.equal(plain.verdict.status, "pass");
	assert.equal(plain.verdict.rows[0].unit, null);
	// A requirement without a unit takes the unit of the value.
	const taken = await runCheck({ root: designRoot(t, requirements({ vout: "V" }, undefined)) });
	assert.equal(taken.verdict.status, "pass");
	assert.equal(taken.verdict.rows[0].unit, "V");
	// Another unit is not compared, as before.
	const other = await runCheck({ root: designRoot(t, requirements({ vout: "mV" }, "V")) });
	assert.equal(other.verdict.rows[0].status, "not_measured");
	assert.match(other.verdict.rows[0].reason ?? "", /^unit is mV, the requirement expects V$/);
});

test("a sweep value (.min, .max) without a unit is not compared with a limit that has a unit", () => {
	const r: Requirement = { id: "gain", experiment: "ac", measurement: "gain_db", unit: "dB", op: ">=", limit: 50 };
	const result = (unit: string | null) => ({ status: "completed", outputs: [], diagnostics: [], measurements: { "gain_db.min": { value: 55, unit, status: "measured", at: { vcm: 0.4 } }, "gain_db.max": { value: 62, unit, status: "measured" } } }) as unknown as ResultRecord;
	const bare = evaluateRow(r, "tt", { id: "e1", result: result(null) }, "");
	assert.equal(bare.status, "not_measured");
	assert.match(bare.reason ?? "", /^experiment e1 gave gain_db\.min without a unit, the requirement expects dB\./);
	const empty = evaluateRow(r, "tt", { id: "e1", result: result("") }, "");
	assert.equal(empty.status, "not_measured", "an empty text is not a unit");
	const withUnit = evaluateRow(r, "tt", { id: "e1", result: result("dB") }, "");
	assert.equal(withUnit.status, "pass");
	assert.deepEqual(withUnit.at, { vcm: 0.4 });
});

test("a Monte Carlo statistic is compared only when the table has the unit of the requirement", (t) => {
	const root = mkdtempSync(join(tmpdir(), "simra-unit-mc-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const table = (id: string, unit: string | null): ResultRecord => {
		const dir = join(root, "simra", "experiments", id, "work");
		mkdirSync(dir, { recursive: true });
		const values = [0.001, -0.002, 0.003, 0.0, 0.002];
		writeFileSync(join(dir, "mc.json"), JSON.stringify({ measurements: { offset_v: unit }, seeds: values.map((v, i) => ({ seed: i + 1, status: "ok", dc: "newton", values: { offset_v: v } })) }));
		return { status: "completed", outputs: [{ path: `simra/experiments/${id}/work/mc.json`, sha256: sha256File(join(dir, "mc.json")), role: "monte_carlo" }], measurements: {}, diagnostics: [] } as unknown as ResultRecord;
	};
	const r = (unit?: string) => ({ id: "offset", experiment: "mc", kind: "monte_carlo", measurement: "offset_v", statistic: "abs_max", op: "<=", limit: 0.02, min_seeds: 4, ...(unit ? { unit } : {}) }) as Requirement;
	const bare = evaluateRow(r("V"), null, { id: "e1", result: table("e1", null) }, "", root);
	assert.equal(bare.status, "not_measured");
	assert.match(bare.reason ?? "", /^the Monte Carlo table of experiment e1 gave offset_v without a unit, the requirement expects V\./);
	const other = evaluateRow(r("V"), null, { id: "e2", result: table("e2", "mV") }, "", root);
	assert.equal(other.status, "not_measured");
	assert.equal(other.reason, "unit is mV, the requirement expects V");
	// Control: the unit of the requirement, and a requirement without a unit.
	assert.equal(evaluateRow(r("V"), null, { id: "e3", result: table("e3", "V") }, "", root).status, "pass");
	const plain = evaluateRow(r(), null, { id: "e1", result: table("e1", null) }, "", root);
	assert.equal(plain.status, "pass");
	assert.equal(plain.unit, null);
});
