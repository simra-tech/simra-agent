import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import * as runner from "../evals/run-arm.mjs";

function temp(t) {
	const dir = mkdtempSync(join(tmpdir(), "arm-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("reserveRun claims distinct directories for the same timestamp", (t) => {
	const runs = temp(t);
	const first = runner.reserveRun(runs, "task", "pi", "today");
	const second = runner.reserveRun(runs, "task", "pi", "today");
	assert.equal(basename(first), "task-pi-today");
	assert.notEqual(first, second);
	writeFileSync(join(first, "marker"), "first");
	assert.equal(existsSync(join(second, "marker")), false);
});
