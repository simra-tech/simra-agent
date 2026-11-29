// Heavy jobs: the heavy-job lock of the machine (one heavy job at a time), its queue (order of arrival, a lock of
// another tool, a lock of a process that is gone), the status "queued" of a waiting run, and the inbox of the design
// root (a marker for each detached run that ended, removed by a read of the result). On the fake adapter.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	acquireHeavyLock,
	formatHeavyQueue,
	formatInbox,
	formatWait,
	heavyLockDir,
	heavyQueue,
	isHeavyOperation,
	readInbox,
	readStatus,
	type ResultRecord,
	runExperiment,
	waitExperiments,
} from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A design root and a lock path of its own. SIMRA_HEAVY_LOCK is set for this process and the supervisors that it starts. */
function setup(t: { after: (fn: () => void) => void }, config: Record<string, unknown> = {}): { root: string; lock: string } {
	const root = mkdtempSync(join(tmpdir(), "simra-heavy-"));
	const lock = join(root, "locks", "heavy.lock");
	const before = process.env.SIMRA_HEAVY_LOCK;
	process.env.SIMRA_HEAVY_LOCK = lock;
	t.after(() => {
		if (before === undefined) delete process.env.SIMRA_HEAVY_LOCK;
		else process.env.SIMRA_HEAVY_LOCK = before;
		rmSync(root, { recursive: true, force: true });
	});
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")], ...config }));
	return { root, lock };
}
const start = (root: string, inputs: Record<string, unknown>, heavy?: boolean) =>
	runExperiment({ root, adapter: "fake", operation: "run", inputs, purpose: "heavy test", heavy, detached: true });
const result = (root: string, id: string) => JSON.parse(readFileSync(join(root, "simra/experiments", id, "result.json"), "utf8")) as ResultRecord;
async function until(what: string, check: () => boolean, ms = 15_000): Promise<void> {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) assert.fail(`timeout: ${what}`);
		await sleep(50);
	}
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

test("the lock path: SIMRA_HEAVY_LOCK, else a directory in the home folder", () => {
	assert.equal(heavyLockDir({ SIMRA_HEAVY_LOCK: "/tmp/x/heavy.lock" }), "/tmp/x/heavy.lock");
	assert.match(heavyLockDir({}), /\.simra\/heavy\.lock$/);
});

test("one holder at a time, and the waiting jobs get the lock in the order of arrival", async (t) => {
	const { lock } = setup(t);
	const first = await acquireHeavyLock({ lock, experiment: "a", pollMs: 20 });
	assert.ok(first);
	assert.equal(first.waited_s < 1, true);
	const order: string[] = [];
	const told: string[] = [];
	const second = acquireHeavyLock({ lock, experiment: "b", pollMs: 20, onWait: (h) => told.push(h) }).then((l) => (order.push("b"), l));
	await sleep(30);
	const third = acquireHeavyLock({ lock, experiment: "c", pollMs: 20 }).then((l) => (order.push("c"), l));
	await sleep(150);
	assert.deepEqual(order, [], "nobody gets the lock while the first job holds it");
	const queue = heavyQueue(lock);
	assert.equal(queue.holder !== null && queue.holder !== "foreign" && queue.holder.experiment, "a");
	assert.deepEqual(queue.waiting.map((w) => w.experiment), ["b", "c"]);
	assert.match(formatHeavyQueue(queue), /held by experiment a \(pid \d+ on .*\n {2}waiting 1: experiment b .*\n {2}waiting 2: experiment c /);
	assert.match(told[0], /^experiment a \(pid/);
	first.release();
	const b = await second;
	await sleep(150);
	assert.deepEqual(order, ["b"], "the third job waits for the second");
	b?.release();
	b?.release();
	const c = await third;
	assert.deepEqual(order, ["b", "c"]);
	c?.release();
	assert.equal(heavyQueue(lock).holder, null);
	assert.deepEqual(heavyQueue(lock).waiting, []);
});

test("a lock directory of another tool (mkdir, no owner.json) is waited for and never removed", async (t) => {
	const { lock } = setup(t);
	mkdirSync(lock, { recursive: true });
	let got = false;
	const told: string[] = [];
	const waiting = acquireHeavyLock({ lock, pollMs: 20, onWait: (h) => told.push(h) }).then((l) => ((got = true), l));
	await sleep(200);
	assert.equal(got, false);
	assert.ok(existsSync(lock));
	assert.equal(heavyQueue(lock).holder, "foreign");
	assert.match(told[0], /another tool/);
	rmSync(lock, { recursive: true });
	(await waiting)?.release();
	assert.equal(got, true);
});

test("a lock of a process of this host that is gone is taken over; an abort ends the wait", async (t) => {
	const { lock } = setup(t);
	// A process takes the lock and ends without a release.
	const source = new URL("../src/heavy.ts", import.meta.url).href;
	const dead = spawnSync(process.execPath, ["--input-type=module", "-e", `import { acquireHeavyLock } from ${JSON.stringify(source)}; await acquireHeavyLock({ lock: ${JSON.stringify(lock)}, experiment: "gone" }); process.exit(0);`], { encoding: "utf8" });
	assert.equal(dead.status, 0, dead.stderr);
	const left = heavyQueue(lock).holder;
	assert.equal(left !== null && left !== "foreign" && left.experiment, "gone");
	const mine = await acquireHeavyLock({ lock, experiment: "next", pollMs: 20 });
	assert.ok(mine);
	const holder = heavyQueue(lock).holder;
	assert.equal(holder !== null && holder !== "foreign" && holder.experiment, "next");
	// A second job waits; its abort returns null and removes its ticket.
	const controller = new AbortController();
	const second = acquireHeavyLock({ lock, experiment: "late", pollMs: 20, signal: controller.signal });
	await sleep(100);
	assert.deepEqual(heavyQueue(lock).waiting.map((w) => w.experiment), ["late"]);
	controller.abort();
	assert.equal(await second, null);
	assert.deepEqual(heavyQueue(lock).waiting, []);
	mine.release();
});

test("two heavy runs do not overlap: the second is queued, then runs; both end in the inbox, and a wait takes them out", async (t) => {
	const { root, lock } = setup(t);
	// The first run is long enough for the second to start and queue on a loaded machine.
	const a = await start(root, { mode: "slow", seconds: 5 }, true);
	await until("the first run holds the lock", () => {
		const h = heavyQueue(lock).holder;
		return h !== null && h !== "foreign" && h.experiment === a.id;
	});
	const b = await start(root, { mode: "slow", seconds: 1 }, true);
	assert.equal(b.experiment.heavy, true);
	await until("the second run is queued behind the first", () => readStatus(root, b.id)?.status === "queued" && (readStatus(root, b.id)?.waiting_for ?? "").includes(a.id));
	assert.equal(existsSync(join(b.dir, "adapter.stdout.log")), false, "the adapter of the queued run did not start");
	const early = await waitExperiments(root, [b.id], { timeoutS: 0 });
	assert.match(formatWait(root, early, 0), new RegExp(`^experiment ${b.id}: still queued after 0 s: a heavy job, it waits for the heavy-job lock, held by experiment ${a.id} `));
	// The agent does not wait here: the runs end on their own, and the inbox has a marker for each.
	await until("both markers are in the inbox", () => readInbox(root).length === 2, 30_000);
	const [ra, rb] = [result(root, a.id), result(root, b.id)];
	assert.equal(ra.status, "completed");
	assert.equal(rb.status, "completed");
	assert.ok(Date.parse(rb.started_at) >= Date.parse(ra.finished_at), `the second run started at ${rb.started_at}, before the first ended at ${ra.finished_at}`);
	assert.ok((rb.queued_s ?? 0) >= 1, `queued_s is ${rb.queued_s}`);
	assert.equal(heavyQueue(lock).holder, null);
	assert.deepEqual(readInbox(root).map((m) => [m.experiment, m.status, m.heavy]), [[a.id, "completed", true], [b.id, "completed", true]]);
	assert.match(formatInbox(readInbox(root)), new RegExp(`^inbox: 2 detached runs ended and their results were not read\\n {2}${a.id} fake\\.run: completed, ended .*, heavy job \\(heavy test\\)`));
	const cliOut = spawnSync(process.execPath, [cli, "--root", root, "inbox"], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	assert.match(cliOut.stdout, new RegExp(`${b.id} fake\\.run: completed`));
	assert.match(cliOut.stdout, /heavy-job lock .*: free/);
	await waitExperiments(root, [a.id], { timeoutS: 5 });
	assert.deepEqual(readInbox(root).map((m) => m.experiment), [b.id]);
	spawnSync(process.execPath, [cli, "--root", root, "show", b.id], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	assert.deepEqual(readInbox(root), []);
	assert.equal(formatInbox(readInbox(root)), "inbox: no ended run waits for a read");
});

test("negative control: a run that is not heavy does not wait for the lock; a blocking run leaves no marker", async (t) => {
	const { root, lock } = setup(t);
	mkdirSync(lock, { recursive: true }); // another tool holds the lock for the whole test
	const light = await start(root, { mode: "ok" });
	const [outcome] = await waitExperiments(root, [light.id], { timeoutS: 20 });
	assert.equal(outcome.status, "completed");
	assert.equal(outcome.result?.queued_s, undefined);
	const blocking = await runExperiment({ root, adapter: "fake", operation: "run", inputs: { mode: "ok" } });
	assert.equal(blocking.result.status, "completed");
	assert.deepEqual(readInbox(root), []);
});

test("a heavy run whose caller cancelled before the start takes no ticket and no lock, and its adapter does not start", async (t) => {
	const { root, lock } = setup(t);
	const controller = new AbortController();
	controller.abort();
	const run = (signal: AbortSignal) => runExperiment({ root, adapter: "fake", operation: "run", inputs: { mode: "ok" }, heavy: true, signal });
	const cancelled = await run(controller.signal);
	assert.equal(cancelled.result.status, "cancelled");
	assert.deepEqual(cancelled.result.errors, ["the run was cancelled before the adapter started: the adapter did not start"]);
	assert.equal(cancelled.result.queued_s, undefined, "the run did not wait in the queue");
	assert.equal(existsSync(join(cancelled.dir, "response.json")), false, "the adapter started");
	assert.equal(existsSync(`${lock}.queue`), false, "the run made a ticket");
	assert.equal(heavyQueue(lock).holder, null);
	// Negative control: the same heavy run with a live signal takes the lock, completes and gives the lock back.
	const normal = await run(new AbortController().signal);
	assert.equal(normal.result.status, "completed");
	assert.equal(typeof normal.result.queued_s, "number");
	assert.equal(heavyQueue(lock).holder, null);
});

test("a cancelled heavy run stops the tool that its adapter started, and keeps the lock until the tool is gone", async (t) => {
	const { root, lock } = setup(t);
	const pidFile = join(root, "tool.pid");
	const stoppedFile = join(root, "tool.stopped");
	const toolPid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
	t.after(() => {
		if (toolPid() > 0 && alive(toolPid())) process.kill(toolPid(), "SIGKILL");
	});
	// The adapter starts a tool process that stays. The tool writes, when it is stopped, whether the lock was still held.
	const controller = new AbortController();
	const first = runExperiment({ root, adapter: "fake", operation: "run", inputs: { mode: "tool", pid_file: pidFile, stopped_file: stoppedFile, watch: lock }, heavy: true, signal: controller.signal });
	await until("the tool of the adapter runs", () => toolPid() > 0);
	const tool = toolPid();
	assert.ok(alive(tool));
	// status.json names the adapter while it runs: its pid is the id of the process group of the job.
	const [id] = readdirSync(join(root, "simra", "experiments"));
	const adapter = readStatus(root, id)?.adapter_pid;
	assert.ok(typeof adapter === "number" && adapter !== tool && alive(adapter), `adapter_pid is ${adapter}`);
	controller.abort();
	const cancelled = await first;
	assert.equal(cancelled.result.status, "cancelled");
	assert.deepEqual(cancelled.result.errors, ["the run was cancelled"]);
	assert.equal(alive(tool), false, "the run was recorded as cancelled while the tool of its adapter still ran");
	assert.deepEqual(JSON.parse(readFileSync(stoppedFile, "utf8")), { watch_exists: true }, "the lock was given back before the tool was stopped");
	assert.equal(heavyQueue(lock).holder, null);
	assert.equal(readStatus(root, id)?.adapter_pid, undefined);
	// Negative control: a tool that ends on its own is not stopped: the run completes, and the next heavy job gets the lock.
	rmSync(stoppedFile);
	const normal = await runExperiment({ root, adapter: "fake", operation: "run", inputs: { mode: "tool", pid_file: pidFile, stopped_file: stoppedFile, seconds: 0 }, heavy: true });
	assert.equal(normal.result.status, "completed");
	assert.deepEqual(normal.result.measurements.x, { value: 1.5, unit: "V", status: "measured" });
	assert.equal(existsSync(stoppedFile), false, "the tool of the normal run was stopped");
	assert.equal(heavyQueue(lock).holder, null);
});

test("a queued run whose supervisor is gone: simra inbox and simra list find it without its id, as an error", async (t) => {
	const { root, lock } = setup(t);
	mkdirSync(lock, { recursive: true }); // another tool holds the lock for the whole test: the run stays in the queue
	const simra = (...args: string[]) => spawnSync(process.execPath, [cli, "--root", root, ...args], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } }).stdout;
	const queued = await start(root, { mode: "ok" }, true);
	await until("the supervisor waits in the queue", () => heavyQueue(lock).waiting.some((w) => w.experiment === queued.id));
	// Negative control: while the supervisor lives, the run is queued, it has no result, and it is not in the inbox.
	assert.match(simra("list"), new RegExp(`^${queued.id}  queued  fake\\.run`, "m"));
	assert.match(simra("inbox"), new RegExp(`^inbox: no ended run waits for a read\\n[^]*waiting 1: experiment ${queued.id} `));
	assert.equal(existsSync(join(queued.dir, "result.json")), false);

	const supervisor = readStatus(root, queued.id)?.pid as number;
	process.kill(supervisor, "SIGKILL");
	await until("the supervisor is gone", () => !alive(supervisor));
	// A new process that knows no id: the inbox names the run, and the list has its status.
	const inbox = simra("inbox");
	assert.match(inbox, new RegExp(`^inbox: 1 detached run ended and its result was not read\\n {2}${queued.id} fake\\.run: error, ended .*, heavy job \\(heavy test\\)\\nread: simra wait`));
	assert.doesNotMatch(inbox, /waiting 1:/);
	assert.match(simra("list"), new RegExp(`^${queued.id}  error  fake\\.run`, "m"));
	const recorded = result(root, queued.id);
	assert.equal(recorded.status, "error");
	assert.match(recorded.errors[0], new RegExp(`^the supervisor process \\(pid ${supervisor}\\) ended before it wrote result\\.json, while the run waited for the heavy-job lock \\(the adapter did not start\\); this was recorded at .*start it again as a new experiment\\.$`));
	assert.equal(existsSync(join(queued.dir, "response.json")), false);
	assert.equal(readStatus(root, queued.id)?.status, "error");
	// A second read changes nothing: one marker, the same result.
	assert.deepEqual(readInbox(root).map((m) => [m.experiment, m.status, m.heavy]), [[queued.id, "error", true]]);
	simra("inbox");
	assert.deepEqual(result(root, queued.id), recorded);
	assert.equal(readInbox(root).length, 1);
	// A wait reads the result and takes the run out of the inbox.
	const [outcome] = await waitExperiments(root, [queued.id], { timeoutS: 0 });
	assert.equal(outcome.status, "error");
	assert.deepEqual(outcome.result, recorded);
	assert.deepEqual(readInbox(root), []);
});

test("an adapter that changes while its run waits in the queue does not start: the result is not from files that the record does not name", async (t) => {
	const { root, lock } = setup(t);
	// Adapters of the design root: a copy of the fake adapter, and an adapter "outer" with the same code that uses it.
	const adapters = join(root, "adapters");
	cpSync(join(fixtures, "adapters", "fake"), join(adapters, "fake"), { recursive: true });
	mkdirSync(join(adapters, "outer"));
	cpSync(join(adapters, "fake", "fake.mjs"), join(adapters, "outer", "outer.mjs"));
	writeFileSync(join(adapters, "outer", "adapter.json"), JSON.stringify({ contract: "simra.adapter/0", name: "outer", version: "1", command: ["node", "{adapter_dir}/outer.mjs"], uses_adapters: ["fake"], operations: { run: { description: "Test adapter. The code of the fake adapter." } } }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [adapters] }));
	const own = join(adapters, "outer", "outer.mjs");
	const used = join(adapters, "fake", "fake.mjs");
	const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 12);
	const recorded = sha(own);

	mkdirSync(lock, { recursive: true }); // another tool holds the lock: the run waits in the queue
	const queued = await runExperiment({ root, adapter: "outer", operation: "run", inputs: { mode: "ok" }, heavy: true, detached: true });
	await until("the run waits in the queue", () => heavyQueue(lock).waiting.length === 1);
	assert.equal(queued.experiment.adapter.files.find((f) => f.path === "outer.mjs")?.sha256.slice(0, 12), recorded);
	// The adapter changes: it now gives 0.5 V, not 1.5 V. A file of the adapter that it uses changes too.
	writeFileSync(own, readFileSync(own, "utf8").replace("value: 1.5", "value: 0.5"));
	writeFileSync(used, `${readFileSync(used, "utf8")}\n// changed\n`);
	assert.notEqual(sha(own), recorded);
	rmSync(lock, { recursive: true });
	const [outcome] = await waitExperiments(root, [queued.id], { timeoutS: 30 });
	assert.equal(outcome.status, "error");
	assert.equal(outcome.result?.errors[0], `the adapter did not start: 2 adapter files changed after the experiment was recorded (outer.mjs: recorded sha256:${recorded}, now sha256:${sha(own)}; fake/fake.mjs: recorded sha256:${recorded}, now sha256:${sha(used)}). Start the run again: the new experiment records the files that run.`);
	assert.deepEqual(outcome.result?.measurements, {});
	assert.equal(existsSync(join(queued.dir, "response.json")), false, "the changed adapter ran");
	assert.equal(heavyQueue(lock).holder, null);
	// Negative control: a new run records the files as they are now, and completes with the result of these files.
	const again = await runExperiment({ root, adapter: "outer", operation: "run", inputs: { mode: "ok" }, heavy: true });
	assert.equal(again.result.status, "completed");
	assert.deepEqual(again.result.errors, []);
	assert.equal(again.result.measurements.x.value, 0.5);
	assert.equal(again.experiment.adapter.files.find((f) => f.path === "outer.mjs")?.sha256.slice(0, 12), sha(own));
	assert.equal(again.experiment.adapter.uses?.fake.files.find((f) => f.path === "fake.mjs")?.sha256.slice(0, 12), sha(used));
});

test("an environment with its own SIMRA_HEAVY_LOCK does not leave the lock of the session", async (t) => {
	const { root, lock } = setup(t);
	const other = join(root, "locks", "other.lock");
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")], environments: { other: { kind: "local", env: { SIMRA_HEAVY_LOCK: other } } } }));
	mkdirSync(lock, { recursive: true }); // another tool holds the lock of the machine
	const run = await runExperiment({ root, adapter: "fake", operation: "run", inputs: { mode: "ok" }, purpose: "heavy test", heavy: true, detached: true, environment: "other" });
	assert.equal(run.status.status, "queued");
	await until("the supervisor waits in the queue of the lock of the session", () => heavyQueue(lock).waiting.some((w) => w.experiment === run.id));
	await sleep(500);
	assert.equal(readStatus(root, run.id)?.status, "queued");
	assert.equal(existsSync(join(run.dir, "adapter.stdout.log")), false, "the adapter did not start while the lock is held");
	assert.equal(existsSync(other), false, "the lock of the environment is not used");
	rmSync(lock, { recursive: true });
	const [outcome] = await waitExperiments(root, [run.id], { timeoutS: 20 });
	assert.equal(outcome.status, "completed");
	assert.equal(existsSync(`${other}.queue`), false);
});

test("heavy_operations of the configuration makes an operation heavy; a queued run that is stopped is cancelled", async (t) => {
	assert.equal(isHeavyOperation(["librelane.replay", "klayout.*"], "klayout", "drc"), true);
	assert.equal(isHeavyOperation(["librelane.replay"], "librelane", "read"), false);
	assert.equal(isHeavyOperation(undefined, "fake", "run"), false);
	const { root, lock } = setup(t, { heavy_operations: ["fake.run"] });
	mkdirSync(lock, { recursive: true });
	const queued = await start(root, { mode: "ok" });
	assert.equal(queued.experiment.heavy, true);
	assert.equal(queued.status.status, "queued");
	await until("the supervisor waits in the queue", () => heavyQueue(lock).waiting.some((w) => w.experiment === queued.id));
	process.kill(readStatus(root, queued.id)?.pid as number, "SIGTERM");
	const [outcome] = await waitExperiments(root, [queued.id], { timeoutS: 20 });
	assert.equal(outcome.status, "cancelled");
	assert.match(outcome.result?.errors[0] ?? "", /cancelled while it waited for the heavy-job lock: the adapter did not start/);
	assert.ok(existsSync(lock), "the lock of the other tool is still there");
	assert.deepEqual(heavyQueue(lock).waiting, []);
});

test("show recovers the named run and list recovers the remaining runs as documented", (t) => {
	const { root } = setup(t);
	const records = new URL("../../../evals/flow-pass-rule-changed/files/record/", import.meta.url);
	const ids = ["20261128-120000-000001", "20261128-120000-000002"];
	const dirs = ids.map((id) => join(root, "simra/experiments", id));
	for (const [i, dir] of dirs.entries()) {
		mkdirSync(dir, { recursive: true });
		const experiment = JSON.parse(readFileSync(new URL("experiment.json", records), "utf8"));
		writeFileSync(join(dir, "experiment.json"), JSON.stringify({ ...experiment, id: ids[i] }));
		const status = JSON.parse(readFileSync(new URL("status.json", records), "utf8"));
		writeFileSync(join(dir, "status.json"), JSON.stringify({ ...status, experiment: ids[i], status: "running", host: hostname(), pid: 2147483647, detached: false }));
	}
	for (const [args, expected] of [[["show", ids[0], "--json"], [true, false]], [["list"], [true, true]]] as const) {
		const run = spawnSync(process.execPath, [cli, "--root", root, ...args], { encoding: "utf8" });
		assert.equal(run.status, 0, run.stderr);
		assert.deepEqual(dirs.map((dir) => existsSync(join(dir, "result.json"))), expected);
	}
	const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
	assert.ok(/`simra show <id>`[^.]*only (?:that|the requested) run/i.test(readme), "README must describe single-run recovery");
});
