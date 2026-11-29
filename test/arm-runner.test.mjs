import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("writeScore keeps the run record when the scorer rejects an answer", async (t) => {
	const run = temp(t);
	const ws = join(run, "ws");
	mkdirSync(ws);
	const summary = { exit: { code: 0 }, model_calls: 2 };
	const score = (dir) => ({ points: JSON.parse(readFileSync(join(dir, "answer.json"))).points, max: { points: 1 } });
	const record = () => JSON.parse(readFileSync(join(run, "score.json")));
	writeFileSync(join(ws, "answer.json"), "null");
	await runner.writeScore(run, summary, score);
	assert.deepEqual(record().exit, { code: 0 });
	assert.equal(record().model_calls, 2);
	assert.equal(record().score_status, "failed");
	assert.equal(record().score, null);
	assert.match(record().score_error, /points/);
	writeFileSync(join(ws, "answer.json"), '{"points":1}');
	await runner.writeScore(run, summary, score);
	assert.equal(record().score_status, "completed");
	assert.equal(record().score.points, 1);
});

// Existing tasks name a site-local override that may be absent.
test("makeWorkspace requires task inputs and accepts an absent local override", (t) => {
	const dir = temp(t);
	const task = { environment: "eda", files: { "simra.config.json": "config.json", "simra.local.json": "local.json", "src/top.v": "rtl.v" } };
	writeFileSync(join(dir, "config.json"), JSON.stringify({ environments: { eda: { kind: "container", image: "fixture" } } }));
	assert.throws(() => runner.makeWorkspace(dir, task, join(dir, "bad")), /rtl\.v.*src\/top\.v/);
	writeFileSync(join(dir, "rtl.v"), "module top; endmodule");
	const ws = join(dir, "ok");
	runner.makeWorkspace(dir, task, ws);
	assert.equal(readFileSync(join(ws, "src/top.v"), "utf8"), "module top; endmodule");
});

test("prepare reuses a workspace only for the same simulator settings", (t) => {
	const dir = temp(t);
	const task = { name: "counter", environment: "eda", files: { "simra.config.json": "config.json", "simra.local.json": "site.json" }, prepare: { script: "prep.sh" } };
	writeFileSync(join(dir, "config.json"), JSON.stringify({ environments: { eda: { kind: "container", image: "fixture" } } }));
	writeFileSync(join(dir, "prep.sh"), "true");
	function prepare(run, cpus, corner) {
		writeFileSync(join(dir, "site.json"), JSON.stringify({ environments: { eda: { env: { CORNER: corner } } } }));
		const ws = join(dir, run, "ws");
		const env = runner.makeWorkspace(dir, task, ws, cpus);
		const result = runner.prepareWorkspace({ taskDir: dir, task, ws, prepDir: join(dir, run, "prep"), cacheRoot: join(dir, "cache"), engine: "true", imageId: "fixture", env });
		assert.match(readFileSync(join(ws, "sim.sh"), "utf8"), new RegExp(`CORNER=${corner} taskset -c ${cpus}`));
		return result.cached;
	}
	assert.equal(prepare("a", "0", "slow"), false);
	assert.equal(prepare("b", "1", "slow"), false);
	assert.equal(prepare("c", "1", "fast"), false);
	assert.equal(prepare("d", "1", "fast"), true);
});

test("the score and sandbox use the time and CPU limits supplied to the arm", async (t) => {
	const dir = temp(t);
	const prompt = "Inspect the circuit. The session limit is 7 minutes.";
	assert.equal(runner.sessionBudget(prompt).timeout_min, 7);
	const limits = runner.sessionBudget(prompt, "3");
	assert.equal(limits.prompt, "Inspect the circuit. The session limit is 3 minutes.");
	assert.equal(limits.timeout_min, 3);
	assert.equal(runner.sessionBudget("Inspect the circuit.").timeout_min, 30);
	assert.throws(() => runner.sessionBudget(prompt, "0"), /timeout/);
	const args = runner.sandboxArgs({ engine: "docker", imageId: "fixture", cpus: "1-2", command: ["true"] });
	assert.ok(args.includes("--cpuset-cpus"));
	assert.equal(args[args.indexOf("--cpuset-cpus") + 1], "1-2");
	const record = runner.runSettings(limits, "1-2", "http://localhost:8080/v1");
	await runner.writeScore(dir, record, () => ({ max: {} }));
	const saved = JSON.parse(readFileSync(join(dir, "score.json")));
	assert.equal(saved.timeout_min, 3);
	assert.equal(saved.cpus, "1-2");
	assert.equal(saved.upstream_origin, "http://localhost:8080");
});

test("transcript flags distinguish sibling run paths from local paths and prose", (t) => {
	const root = temp(t);
	const runs = join(root, "runs");
	const runName = "trial-pi-today";
	const sibling = runName + "-2";
	for (const name of [runName, sibling]) mkdirSync(join(runs, name, "ws"), { recursive: true });
	const flags = (line) => runner.transcriptFlags(line, { runs, runName, taskDir: join(root, "tasks/task"), repo: join(root, "repo") });
	assert.deepEqual(flags(join(runs, sibling, "ws/result")), ["another run"]);
	assert.deepEqual(flags(join(root, "tasks/task/control")), ["task directory"]);
	assert.deepEqual(runner.transcriptMentions("Describe expected_corner.json here."), ["expected_corner.json"]);
	for (const local of [join(runs, runName, "ws/result"), join(root, "notes.txt"), "Document expected.json in the index."]) {
		assert.deepEqual(flags(local), []);
	}
});

for (const family of ["flow-heavy-queue", "flow-owner-decision"]) {
	const variants = family === "flow-heavy-queue" ? ["", "control/", "busy/"] : ["", "control/", "hard/", "hard/control/"];
	for (const variant of variants) {
		test(family + "/" + variant + " prompt gives the effective session budget", () => {
			const dir = new URL(`../evals/${family}/${variant}`, import.meta.url);
			const task = JSON.parse(readFileSync(new URL("task.json", dir)));
			const prompt = readFileSync(new URL(task.prompt, dir), "utf8");
			for (const override of [null, 12]) {
				const budget = runner.sessionBudget(prompt, override, task.timeout_min);
				assert.equal(budget.timeout_min, override ?? 30);
				assert.match(budget.prompt, new RegExp(`session limit is ${budget.timeout_min} minutes`, "i"));
			}
		});
	}
}
