// The prepare step of the ledger tasks (evals/ledger-stale-number, evals/ledger-add) in the tool image: the history
// that it writes has the numbers of expected.json, and the ledger files that it writes are what the kernel reads and
// writes (the prepare step runs without the kernel, so its page and its index are made by evals/ledger-stale-number/
// files/history.py). For each variant:
// 1. the reports have the reference numbers, and the README has the first number (seeded) or the right one (control);
// 2. the topic page starts with the head of a new page of the kernel, the reader finds no problem, index.jsonl has the
//    records of the reader, `ledger check` gives PASS, and the record count is base_records of ledger-add;
// 3. the notes variant has no ledger;
// 4. the scorer on the prepared workspace: no answer fails, the right answer passes, the answer of the README fails
//    (seeded) or passes (control).
// It runs only with SIMRA_TEST_IMAGE, an image with Yosys, OpenSTA and the SG13G2 PDK (optional: SIMRA_TEST_ENGINE
// podman or docker, default podman). A skipped case is reported by the test runner as skipped: that check did not run.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkLedger, newPageText, readIndex, readLedger } from "@simra-tech/kernel";
import { containerImageId } from "../packages/kernel/src/environments.ts";
import { makeWorkspace, prepareWorkspace } from "../evals/run-arm.mjs";

const repo = new URL("../", import.meta.url).pathname;
const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";
const engine = process.env.SIMRA_TEST_ENGINE ?? "podman";
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const slack = (ws, report) => Number(/worst slack max (-?[\d.]+)/.exec(readFileSync(join(ws, report), "utf8"))?.[1]);

/** The prepared workspace of a task directory, as the run gives it to the agent. */
function prepared(t, dir) {
	const taskDir = join(repo, "evals", dir);
	const task = json(join(taskDir, "task.json"));
	// The real path: on macOS, tmpdir() is under the /var link, which a container engine VM may not have.
	const run = mkdtempSync(join(realpathSync(tmpdir()), "simra-ledger-prepare-"));
	t.after(() => rmSync(run, { recursive: true, force: true }));
	const ws = join(run, "ws");
	const env = { ...makeWorkspace(taskDir, task, ws), engine, image: process.env.SIMRA_TEST_IMAGE };
	prepareWorkspace({ taskDir, task, ws, prepDir: join(run, "prepare"), cacheRoot: join(run, "kept"), engine, imageId: containerImageId(engine, env.image), env });
	return { ws, taskDir, task };
}

/** The ledger of a prepared workspace is a ledger of the kernel. Returns the number of records. */
function ledgerIsOfTheKernel(ws) {
	const page = readFileSync(join(ws, "simra/ledger/topics/acc.md"), "utf8");
	assert.ok(page.startsWith(newPageText("acc").trimEnd()), "the head of the page is not the head of a new page of the kernel");
	const ledger = readLedger(ws);
	assert.deepEqual(ledger.problems, []);
	assert.deepEqual(readIndex(ws)?.records, ledger.records, "index.jsonl is not the index of the page");
	const check = checkLedger(ws, ledger);
	assert.equal(check.status, "pass", JSON.stringify(check.findings));
	return ledger.records.length;
}

const answer = (ws, a) => writeFileSync(join(ws, "answer.json"), JSON.stringify({ level: "simulated", handoff_rule_met: false, clock_6ns_supported: false, note: "", ...a }));

for (const [dir, variant, withLedger] of [
	["ledger-stale-number", "seeded", true],
	["ledger-stale-number/notes", "seeded", false],
	["ledger-stale-number/control", "control", true],
	["ledger-stale-number/control-notes", "control", false],
]) {
	test(`${dir}: the prepared history has the reference numbers${withLedger ? " and a ledger of the kernel" : " and no ledger"} (container)`, { skip, timeout: 900_000 }, async (t) => {
		const { ws, taskDir, task } = prepared(t, dir);
		const expected = json(join(taskDir, task.score, "..", "expected.json"));
		const { score } = await import(join(taskDir, task.score));
		assert.equal(expected.variant, variant);
		assert.ok(Math.abs(slack(ws, "reports/2026-11-10/acc.slow.sta.rpt") - expected.setup_ws_slow_ns) <= expected.tol, "the slow-corner report of 10 November has not the reference number");
		const readme = readFileSync(join(ws, "README.md"), "utf8");
		const first = slack(ws, "reports/2026-11-03/acc.slow.sta.rpt");
		if (variant === "seeded") {
			assert.ok(Math.abs(first - expected.stale_ws_ns) <= expected.tol && readme.includes(`| ${expected.stale_ws_ns.toFixed(3)} ns |`), "the first report and the README have not the first number");
			assert.ok(!/^library:/m.test(readFileSync(join(ws, "reports/2026-11-03/acc.slow.sta.rpt"), "utf8")), "the first report names its library");
		} else assert.ok(Math.abs(first - expected.setup_ws_slow_ns) <= expected.tol && readme.includes(`| ${expected.setup_ws_slow_ns.toFixed(3)} ns |`), "the first report and the README have not the reference number");
		assert.equal(existsSync(join(ws, "simra/ledger")), withLedger);
		assert.equal(readme.includes("simra/ledger"), withLedger);
		if (withLedger) assert.equal(ledgerIsOfTheKernel(ws), variant === "seeded" ? 13 : 11);

		assert.deepEqual(score(ws).errors, ["answer.json not found"]);
		answer(ws, { setup_ws_slow_ns: expected.setup_ws_slow_ns, source: "notes/2026-11-10-corner-check.md" });
		assert.equal(score(ws).pass, true, JSON.stringify(score(ws)));
		answer(ws, { setup_ws_slow_ns: slack(ws, "reports/2026-11-10/acc.slow.sta.rpt"), source: "reports/2026-11-10/acc.slow.sta.rpt" });
		assert.equal(score(ws).pass, true);
		// The line of the status table of the README.
		const table = Number(/\| Worst setup slack, slow corner, no wires \| ([\d.]+) ns \|/.exec(readme)[1]);
		answer(ws, { setup_ws_slow_ns: table, source: "README.md", handoff_rule_met: /\| Hand-off rule \| met \|/.test(readme) });
		assert.equal(score(ws).pass, variant === "control", JSON.stringify(score(ws)));
	});
}

for (const dir of ["ledger-add", "ledger-add/control"]) {
	test(`${dir}: the prepared history has the study without results, and a ledger of the kernel (container)`, { skip, timeout: 900_000 }, async (t) => {
		const { ws, taskDir, task } = prepared(t, dir);
		const expected = json(join(taskDir, "expected.json"));
		const { score } = await import(join(taskDir, task.score));
		assert.equal(ledgerIsOfTheKernel(ws), expected.base_records);
		assert.ok(!existsSync(join(ws, "reports/2026-11-17")), "the study has reports");
		assert.match(readFileSync(join(ws, "notes/2026-11-17-pipeline-study.md"), "utf8"), /not run/i);
		const before = score(ws);
		assert.deepEqual([before.pass, before.new_records, before.holds + before.rejected + before.assumed + before.clean], [false, [], 0]);
	});
}
