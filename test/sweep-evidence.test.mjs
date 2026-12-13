import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sweepReader } from "../evals/sweep-evidence.mjs";

test("the sweep experiment ID and result file identify the same measured table", (t) => {
	const ws = mkdtempSync(join(tmpdir(), "sweep-citation-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	const dir = "simra/experiments/corner";
	mkdirSync(join(ws, dir, "work"), { recursive: true });
	const text = JSON.stringify({ sweep: "vcm", rows: [{ vcm: 0.5, gain_db: 52 }] });
	const table = dir + "/work/sweep.json";
	const output = { role: "sweep", path: table, sha256: createHash("sha256").update(text).digest("hex") };
	const record = dir + "/result.json";
	writeFileSync(join(ws, table), text);
	function save(status, outputs) {
		writeFileSync(join(ws, record), JSON.stringify({ status, outputs }));
	}
	function check(evidence) {
		return sweepReader(ws)({ corner: "tt", vcm: 0.5, value: 52, evidence }, "gain_db", { abs: 0.01 });
	}
	save("completed", [output]);
	assert.equal(check("corner"), true);
	assert.equal(check(record), true);
	assert.equal(check("/work/" + record), true);
	save("failed", [output]);
	assert.equal(check(record), false);
	save("completed", [{ ...output, sha256: "0".repeat(64) }]);
	assert.equal(check(record), false);
	writeFileSync(join(ws, "other.json"), text);
	save("completed", [{ ...output, path: "other.json" }]);
	assert.equal(check(record), false);
});
