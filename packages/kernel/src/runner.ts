// Local job runner. It runs one experiment to the end and writes its records.
// A blocking run ends when the adapter exits. A detached run continues in a supervisor process (see runDetachedWorker),
// and waitExperiments waits for it.
//
// Contract with the adapter (simra.adapter/0): the runner writes request.json and starts the adapter with its
// path as the only argument. The adapter writes response.json. See CONTRIBUTING.md.

import { telemetry } from "./telemetry.ts";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, createWriteStream, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import kernelPackage from "../package.json" with { type: "json" };
import { loadConfig } from "./config.ts";
import { buildInvocation } from "./environments.ts";
import {
	type CommandRun,
	createExperimentDir,
	finishStatus,
	readStatus,
	writeStatus,
	EXPERIMENT_SCHEMA,
	experimentDir,
	type ExecutionStatus,
	type ExperimentRecord,
	type FileHash,
	newExperimentId,
	loadExperiment,
	RESULT_SCHEMA,
	type ResultRecord,
	readJson,
	type StatusRecord,
	writeJsonAtomic,
} from "./records.ts";
import { runtimeEstimate, type RuntimeEstimate } from "./estimate.ts";
import { acquireHeavyLock, formatHolder, type HeavyLock, heavyLockDir, heavyQueue, isHeavyOperation } from "./heavy.ts";
import { writeInboxMarker } from "./inbox.ts";
import { type PassRuleInput, recordPassRule } from "./passrule.ts";
import { citeDecisions } from "./decisions.ts";
import { describeTouchstone, isTouchstoneEntry } from "./touchstone.ts";

export const CONTRACT = "simra.adapter/0";
export const KERNEL_VERSION: string = kernelPackage.version;
/** true in the simra binary: Bun embeds its modules in the virtual folder /$bunfs. */
const IN_BINARY = import.meta.url.includes("$bunfs");
/** The folder with adapters/ and technologies/: the release folder of the binary (the real path), or the repository. */
const INSTALL_DIR = IN_BINARY ? dirname(realpathSync(process.execPath)) : fileURLToPath(new URL("../../..", import.meta.url));
export const BUILTIN_ADAPTER_DIR = join(INSTALL_DIR, "adapters");
/** The technology packs (PDK data for adapters, see technologies/README.md). */
export const BUILTIN_TECHNOLOGY_DIR = join(INSTALL_DIR, "technologies");

export interface AdapterManifest {
	contract: string;
	name: string;
	version: string;
	/** Command line. "{adapter_dir}" is replaced with the adapter directory. The request path is appended. */
	command: string[];
	operations: Record<string, { description: string }>;
	/** Other adapters whose code this adapter imports (their directories are mounted and named in SIMRA_ADAPTER_DIRS). */
	uses_adapters?: string[];
}

export interface RunOptions {
	root: string;
	adapter: string;
	operation: string;
	inputs: Record<string, unknown>;
	environment?: string;
	purpose?: string;
	timeoutS?: number;
	/** A CPU list ("4-7,9") that replaces the cpus of the environment for this run. */
	cpus?: string;
	/**
	 * Blocking run only: abort stops the adapter, and the run is recorded as cancelled. A signal that is aborted before
	 * the adapter starts gives the same record, and the adapter does not start.
	 */
	signal?: AbortSignal;
	/** Run the experiment in a supervisor process and return at once (status "running"). */
	detached?: boolean;
	/** The rule that decides pass or fail (a text or a file). It is recorded in experiment.json before the run starts. */
	passRule?: PassRuleInput;
	/**
	 * A heavy job: it runs only while it holds the heavy-job lock of the machine, and it waits in the queue of the lock
	 * with the status "queued". Default: true when heavy_operations of the configuration names the operation.
	 */
	heavy?: boolean;
	/**
	 * The decisions that the run rests on (ids of simra/decisions, or the start or end of an id). They are recorded in
	 * experiment.json. The run does not start when a cited class A decision waits for the owner, or when the owner
	 * reversed a cited decision.
	 */
	decisions?: string[];
}

export interface RunOutcome {
	id: string;
	dir: string;
	experiment: ExperimentRecord;
	result: ResultRecord;
	/** The runtimes of earlier runs of the same kind (see runtimeEstimate), or null. */
	estimate: RuntimeEstimate | null;
}

/** A detached experiment just after its start. */
export interface DetachedOutcome {
	id: string;
	dir: string;
	experiment: ExperimentRecord;
	status: StatusRecord;
	estimate: RuntimeEstimate | null;
}

export function findAdapter(name: string, dirs: string[]): { dir: string; manifest: AdapterManifest } {
	for (const base of dirs) {
		const dir = join(base, name);
		const path = join(dir, "adapter.json");
		if (existsSync(path)) return { dir, manifest: readJson<AdapterManifest>(path) };
	}
	throw new Error(`adapter "${name}" not found in: ${dirs.join(", ")}`);
}

export function sha256File(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Hash every file of the adapter, so the record shows exactly which adapter code ran (see adapterChanges). */
function hashTree(dir: string): FileHash[] {
	const out: FileHash[] = [];
	const walk = (d: string) => {
		for (const name of readdirSync(d).sort()) {
			if (name === "__pycache__" || name === "node_modules") continue;
			const p = join(d, name);
			const st = statSync(p);
			if (st.isDirectory()) walk(p);
			else if (st.isFile()) out.push({ path: relative(dir, p), sha256: sha256File(p), bytes: st.size });
		}
	};
	walk(dir);
	return out;
}

/** The differences between the recorded files of a directory and its files now, one text per file. */
function treeChanges(dir: string, recorded: FileHash[]): string[] {
	const short = (hash: string) => `sha256:${hash.slice(0, 12)}`;
	let now: FileHash[];
	try {
		now = hashTree(dir);
	} catch (e) {
		return [`${dir}: cannot be read now (${(e as NodeJS.ErrnoException).code ?? "error"})`];
	}
	const before = new Map(recorded.map((f) => [f.path, f.sha256]));
	const after = new Map(now.map((f) => [f.path, f.sha256]));
	const out: string[] = [];
	for (const [path, hash] of before) {
		const current = after.get(path);
		if (current === undefined) out.push(`${path}: recorded ${short(hash)}, now missing`);
		else if (current !== hash) out.push(`${path}: recorded ${short(hash)}, now ${short(current)}`);
	}
	for (const [path, hash] of after) if (!before.has(path)) out.push(`${path}: not in the record, now ${short(hash)}`);
	return out;
}

/**
 * Compare the adapter files (and the files of the adapters that it uses) with the hashes of experiment.json. changed:
 * one text per file that differs. notRun: why the comparison did not run (the record cannot be read), else null.
 */
function adapterChanges(root: string, id: string): { changed: string[]; notRun: string | null } {
	let adapter: ExperimentRecord["adapter"];
	try {
		adapter = loadExperiment(root, id).experiment.adapter;
		if (!adapter || typeof adapter.dir !== "string" || !Array.isArray(adapter.files)) throw new Error("no adapter files in the record");
	} catch (e) {
		return { changed: [], notRun: `experiment.json cannot be read (${(e as Error).message})` };
	}
	const changed = treeChanges(adapter.dir, adapter.files);
	for (const [name, used] of Object.entries(adapter.uses ?? {})) {
		if (used && typeof used.dir === "string" && Array.isArray(used.files)) changed.push(...treeChanges(used.dir, used.files).map((c) => `${name}/${c}`));
	}
	return { changed, notRun: null };
}

export function gitState(root: string): ExperimentRecord["design"] {
	const git = (args: string[]) =>
		execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	try {
		const commit = git(["rev-parse", "HEAD"]);
		// Records under simra/ do not count as a design change.
		const dirty = git(["status", "--porcelain", "--", ".", ":(exclude)simra"]) !== "";
		return { root, git_commit: commit, git_dirty: dirty };
	} catch {
		return { root, git_commit: null, git_dirty: null };
	}
}

/** The facts that the runner needs to run a prepared experiment: in this process, or in a detached supervisor. */
interface Job {
	root: string;
	id: string;
	command: string;
	args: string[];
	timeout_s: number;
	/** The container engine, for a container environment: a stopped run also removes its container (by label). */
	engine?: string | null;
	/** true: the run waits for the heavy-job lock of the machine before the adapter starts. */
	heavy?: boolean;
	/**
	 * The heavy-job lock of the process that started the run. The supervisor of a detached run takes this lock: the
	 * variables of an environment (SIMRA_HEAVY_LOCK, HOME) do not give the run another lock.
	 */
	heavy_lock?: string;
	/** true: a supervisor runs the job. When it ends, the supervisor writes a marker in the inbox of the design root. */
	detached?: boolean;
	/** The sha256 of the pass rule of experiment.json, copied into result.json. */
	pass_rule_sha256?: string;
	/** The decisions that the run cites (full ids). They are checked again when the adapter is about to start. */
	decisions?: string[];
}

const JOB_FILE = "job.json";
/** The claim of the supervisor of a detached experiment: who runs it (pid, host) and since when. One experiment has one claim. */
const CLAIM_FILE = "supervisor.claim";
/** The arguments before a CLI command: none for the simra binary, the path of cli.ts for Node. */
const CLI_ARGS = IN_BINARY ? [] : [fileURLToPath(new URL("./cli.ts", import.meta.url))];

/**
 * The directories of the technology packs that the adapter searches, in order: the configured ones (technology_dirs),
 * then the built-in one. A configured directory that does not exist is an error. A path with ":" cannot be given,
 * because SIMRA_TECHNOLOGY_DIR separates the entries with ":".
 */
export function technologySearchPath(configured: string[]): string[] {
	for (const dir of configured) {
		if (!existsSync(dir)) throw new Error(`technology_dirs: directory not found: ${dir}`);
		if (dir.includes(":")) throw new Error(`technology_dirs: a path with ":" is not supported: ${dir}`);
	}
	const dirs = existsSync(BUILTIN_TECHNOLOGY_DIR) ? [...configured, BUILTIN_TECHNOLOGY_DIR] : [...configured];
	return [...new Set(dirs)];
}

/** Check the options, make the experiment directory, and write experiment.json and request.json. */
function prepareExperiment(opts: RunOptions): { job: Job; env: NodeJS.ProcessEnv; dir: string; experiment: ExperimentRecord } {
	const root = resolve(opts.root);
	const config = loadConfig(root);
	const envName = opts.environment ?? "local";
	const configured = config.environments[envName];
	if (!configured) {
		throw new Error(`environment "${envName}" is not defined. Known: ${Object.keys(config.environments).join(", ")}`);
	}
	if (opts.cpus !== undefined) parseCpuList(opts.cpus);
	const envConfig = opts.cpus === undefined ? configured : { ...configured, cpus: opts.cpus };
	const { dir: adapterDir, manifest } = findAdapter(opts.adapter, [...(config.adapter_dirs ?? []), BUILTIN_ADAPTER_DIR]);
	if (manifest.contract !== CONTRACT) {
		throw new Error(`adapter "${opts.adapter}" uses contract ${manifest.contract}; this kernel supports ${CONTRACT}`);
	}
	if (!manifest.operations[opts.operation]) {
		throw new Error(
			`adapter "${opts.adapter}" has no operation "${opts.operation}". Known: ${Object.keys(manifest.operations).join(", ")}`,
		);
	}

	const heavy = opts.heavy ?? isHeavyOperation(config.heavy_operations, opts.adapter, opts.operation);
	// The pass rule is checked and hashed before the experiment directory exists: a rule that cannot be read stops the run.
	const passRule = opts.passRule === undefined ? undefined : recordPassRule(root, opts.passRule);
	// The cited decisions are checked before the experiment directory exists: a class A decision that waits stops the run.
	const decisions = opts.decisions === undefined || (Array.isArray(opts.decisions) && opts.decisions.length === 0) ? undefined : citeDecisions(root, opts.decisions);
	const id = newExperimentId();
	const dir = experimentDir(root, id);
	const requestPath = join(dir, "request.json");
	const responsePath = join(dir, "response.json");
	const adapterCommand = [...manifest.command.map((part) => part.replaceAll("{adapter_dir}", adapterDir)), requestPath];
	// Build the invocation first: a configuration error must not leave an empty experiment behind.
	const technologyDirs = technologySearchPath(config.technology_dirs ?? []);
	const usedAdapterDirs = Object.fromEntries((manifest.uses_adapters ?? []).map((n) => [n, findAdapter(n, [...(config.adapter_dirs ?? []), BUILTIN_ADAPTER_DIR]).dir]));
	const invocation = buildInvocation({ name: envName, config: envConfig, root, adapterDir, adapterCommand, experimentId: id, technologyDirs, usedAdapterDirs });
	createExperimentDir(root, id);

	const experiment: ExperimentRecord = {
		schema: EXPERIMENT_SCHEMA,
		id,
		created_at: new Date().toISOString(),
		purpose: opts.purpose ?? null,
		adapter: { name: manifest.name, version: manifest.version, dir: adapterDir, files: hashTree(adapterDir), ...(Object.keys(usedAdapterDirs).length ? { uses: Object.fromEntries(Object.entries(usedAdapterDirs).map(([n, d]) => [n, { dir: d, files: hashTree(d) }])) } : {}) },
		operation: opts.operation,
		inputs: opts.inputs,
		environment: invocation.record,
		design: gitState(root),
		simra: { kernel_version: KERNEL_VERSION },
		...(passRule ? { pass_rule: passRule } : {}),
		...(heavy ? { heavy: true } : {}),
		...(decisions ? { decisions } : {}),
	};
	writeJsonAtomic(join(dir, "experiment.json"), experiment);
	writeJsonAtomic(requestPath, {
		contract: CONTRACT,
		experiment: id,
		adapter: manifest.name,
		operation: opts.operation,
		inputs: opts.inputs,
		root,
		work_dir: join(dir, "work"),
		response_path: responsePath,
	});
	const engine = invocation.record.kind === "container" ? (invocation.record as { engine: string }).engine : null;
	const job: Job = { root, id, command: invocation.command, args: invocation.args, timeout_s: opts.timeoutS ?? 3600, engine };
	if (heavy) {
		job.heavy = true;
		job.heavy_lock = heavyLockDir();
	}
	if (opts.detached) job.detached = true;
	if (passRule) job.pass_rule_sha256 = passRule.sha256;
	if (decisions) job.decisions = decisions;
	return { job, env: invocation.env, dir, experiment };
}

/** Run the adapter of a prepared experiment to the end and write result.json and the final status.json. */
async function executeJob(job: Job, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<ResultRecord> {
	const { root, id } = job;
	const dir = experimentDir(root, id);
	const responsePath = join(dir, "response.json");
	const stdoutPath = join(dir, "adapter.stdout.log");
	const stderrPath = join(dir, "adapter.stderr.log");
	// A heavy job waits for the heavy-job lock of the machine, with the status "queued". The watchdog of the run
	// (timeout_s) starts when the adapter starts.
	let lock: HeavyLock | null = null;
	let cancelledInQueue = false;
	// A caller that cancelled before this point gets no adapter, no ticket and no lock.
	let cancelledBeforeStart = signal?.aborted === true;
	if (job.heavy && !cancelledBeforeStart) {
		const queuedAt = new Date().toISOString();
		const queued = (holder: string) => {
			const old = readStatus(root, id);
			writeStatus(root, id, { status: "queued", detached: old?.detached ?? job.detached === true, pid: process.pid, started_at: old?.started_at ?? queuedAt, waiting_for: holder });
		};
		lock = await acquireHeavyLock({ experiment: id, root, signal, onWait: queued, lock: job.heavy_lock });
		if (lock) {
			const old = readStatus(root, id);
			writeStatus(root, id, { status: "running", detached: old?.detached ?? job.detached === true, pid: process.pid, started_at: old?.started_at ?? queuedAt });
		} else cancelledInQueue = true;
	}
	// The abort can come with the lock. From here to the listener of spawnAndWait no other code runs, so no abort is missed.
	if (!cancelledInQueue && signal?.aborted) cancelledBeforeStart = true;
	// The cited decisions are checked again when the adapter is about to start: the owner can answer while the run
	// waits in the queue. A decision that the owner reversed stops the run here.
	let refused: string | null = null;
	if (!cancelledInQueue && !cancelledBeforeStart && job.decisions?.length) {
		try {
			citeDecisions(root, job.decisions);
		} catch (e) {
			refused = `the adapter did not start: ${(e as Error).message.replace(/^the run did not start: /, "")}`;
		}
	}
	// The adapter files are hashed again when the adapter is about to start: the run can have waited in the queue, or
	// for its supervisor. An adapter that changed since experiment.json was written does not start: a result names the
	// files that produced it.
	let adapterNotChecked: string | null = null;
	if (!cancelledInQueue && !cancelledBeforeStart && refused === null) {
		const { changed, notRun } = adapterChanges(root, id);
		adapterNotChecked = notRun;
		if (changed.length) {
			refused = `the adapter did not start: ${changed.length === 1 ? "an adapter file" : `${changed.length} adapter files`} changed after the experiment was recorded (${changed.slice(0, 5).join("; ")}${changed.length > 5 ? "; ..." : ""}). Start the run again: the new experiment records the files that run.`;
		}
	}
	const started = new Date();
	let exit: SpawnResult;
	let containerLeft = false;
	let groupLeft = false;
	// The adapter is the leader of a process group of its own. Its pid goes to the owner record of the lock and to
	// status.json: when this process is killed, the lock stays while the group runs, and a wait can stop the group.
	const onSpawn = (pid: number) => {
		lock?.track({ pid, engine: job.engine ?? undefined });
		try {
			const old = readStatus(root, id);
			if (old) writeStatus(root, id, { ...old, adapter_pid: pid });
		} catch {
			// the pid is a help for a later wait; the job goes on
		}
	};
	try {
		exit = cancelledInQueue || cancelledBeforeStart
			? { code: null, signal: null, timedOut: false, cancelled: true, spawnError: null }
			: refused !== null
				? { code: null, signal: null, timedOut: false, cancelled: false, spawnError: null }
				: await spawnAndWait(job.command, job.args, { cwd: root, env, stdoutPath, stderrPath, timeoutS: job.timeout_s, signal, onSpawn });
		// A stopped run returns from spawnAndWait when no process of the adapter group is left. A heavy job keeps the
		// lock until then. A group that is still there after SIGKILL keeps the lock (see heavy.ts).
		groupLeft = exit.groupLeft === true;
		// A stopped engine client can leave its container running: remove the container of this experiment by its label.
		// A heavy job keeps the lock until this is done.
		// When the removal fails, the state of the container is not known: the lock is not given back (see heavy.ts).
		if ((exit.timedOut || exit.cancelled) && job.engine) containerLeft = !removeContainers(job.engine, id);
	} finally {
		lock?.release({ jobMayRun: containerLeft || groupLeft });
	}
	const finished = new Date();

	const result: ResultRecord = {
		schema: RESULT_SCHEMA,
		experiment: id,
		status: "error",
		started_at: started.toISOString(),
		finished_at: finished.toISOString(),
		duration_s: (finished.getTime() - started.getTime()) / 1000,
		exit_code: exit.code,
		signal: exit.signal,
		errors: [],
		tool: null,
		input_files: null,
		outputs: [],
		measurements: {},
		diagnostics: [],
		logs: { adapter_stdout: relative(root, stdoutPath), adapter_stderr: relative(root, stderrPath) },
	};
	// null states that the run started without a pass rule: a rule that is added to experiment.json later is seen.
	result.pass_rule_sha256 = job.pass_rule_sha256 ?? null;
	if (lock) result.queued_s = lock.waited_s;

	if (exit.spawnError) result.errors.push(`could not start the adapter: ${exit.spawnError}`);
	if (exit.timedOut) {
		result.status = "timeout";
		result.errors.push(`the adapter did not finish in ${job.timeout_s} s and was stopped`);
	} else if (exit.cancelled) {
		result.status = "cancelled";
		result.errors.push(
			cancelledInQueue
				? "the run was cancelled while it waited for the heavy-job lock: the adapter did not start"
				: cancelledBeforeStart
					? "the run was cancelled before the adapter started: the adapter did not start"
					: "the run was cancelled",
		);
	}
	if (adapterNotChecked !== null) result.errors.push(`the check that the adapter files are the recorded files did not run: ${adapterNotChecked}`);
	if (groupLeft) {
		result.errors.push(`a process that the adapter started did not end after SIGKILL (process group ${exit.group}): the stop of the job is not confirmed${lock ? "; the heavy-job lock stays until no process of the group is left" : ""}`);
	}
	if (containerLeft) {
		result.errors.push(`the container engine ${job.engine} did not answer: the check that the container of this run is gone did not run${lock ? "; the heavy-job lock stays until the engine reports no container with the label of this experiment" : ""}`);
	}
	if (exit.timedOut || exit.cancelled) {
		// the status and its message are set above
	} else if (refused !== null) {
		result.errors.push(refused);
	} else if (!existsSync(responsePath)) {
		result.errors.push(`the adapter wrote no response (exit code ${exit.code}); see ${result.logs.adapter_stderr}`);
	} else {
		applyResponse(result, responsePath, exit.code);
		annotateTouchstone(root, result);
	}

	// The inbox marker of a detached run is written before result.json: a wait that reads the result removes it.
	if (job.detached) {
		try {
			let experiment: ExperimentRecord | null = null;
			try {
				experiment = loadExperiment(root, id).experiment;
			} catch {}
			writeInboxMarker(root, id, result, experiment);
		} catch {
			// The marker is a notice; a write error must not lose the result.
		}
	}
	writeJsonAtomic(join(dir, "result.json"), result);
	finishStatus(root, id, result);
	return result;
}

export function runExperiment(opts: RunOptions & { detached: true }): Promise<DetachedOutcome>;
export function runExperiment(opts: RunOptions & { detached?: false }): Promise<RunOutcome>;
export function runExperiment(opts: RunOptions): Promise<RunOutcome | DetachedOutcome>;
/**
 * Run one experiment. By default the call waits until the run ends. With detached: true, a supervisor process runs
 * the experiment, and the call returns at once with the status "running". The supervisor writes result.json as the
 * blocking run does; waitExperiments waits for it.
 */
export async function runExperiment(opts: RunOptions): Promise<RunOutcome | DetachedOutcome> {
	const start = Date.now();
	const properties = { adapter: opts.adapter, operation: opts.operation, execution_mode: opts.detached ? "detached" : "blocking" };
	telemetry.capture("experiment_started", properties);
	try {
		const outcome = await runExperimentImpl(opts);
		if ("result" in outcome) telemetry.capture("experiment_completed", { ...properties, status: outcome.result.status, duration_ms: Date.now() - start });
		return outcome;
	} catch (error) {
		telemetry.capture("experiment_completed", { ...properties, status: "error", duration_ms: Date.now() - start });
		throw error;
	}
}

async function runExperimentImpl(opts: RunOptions): Promise<RunOutcome | DetachedOutcome> {
	const { job, env, dir, experiment } = prepareExperiment(opts);
	const { root, id } = job;
	const estimate = runtimeEstimate(root, experiment);
	if (opts.detached) {
		// The job file has no environment variables: the supervisor gets them from its process environment.
		writeJsonAtomic(join(dir, JOB_FILE), job);
		const out = openSync(join(dir, "supervisor.stdout.log"), "w");
		const err = openSync(join(dir, "supervisor.stderr.log"), "w");
		try {
			const child = spawn(process.execPath, [...CLI_ARGS, "run", "--detached-worker", dir], {
				cwd: root,
				env,
				detached: true,
				stdio: ["ignore", out, err],
			});
			// A start error without a pid is thrown here; a later error is seen by the next wait (no process).
			child.on("error", () => {});
			if (child.pid === undefined) throw new Error("could not start the supervisor process");
			child.unref();
			// A heavy job starts as "queued": its supervisor sets "running" when it holds the heavy-job lock.
			const status = writeStatus(root, id, { status: job.heavy ? "queued" : "running", detached: true, pid: child.pid, started_at: new Date().toISOString(), ...(job.heavy ? { waiting_for: formatHolder(heavyQueue().holder) } : {}) });
			return { id, dir, experiment, status, estimate };
		} finally {
			closeSync(out);
			closeSync(err);
		}
	}
	writeStatus(root, id, { status: "running", detached: false, pid: process.pid, started_at: new Date().toISOString() });
	const result = await executeJob(job, env, opts.signal);
	return { id, dir, experiment, result, estimate };
}

/**
 * The supervisor of a detached experiment (simra run --detached-worker <dir>). It runs the job of the directory to
 * the end. SIGTERM or SIGINT stops the adapter, and the run is recorded as cancelled.
 *
 * An experiment runs one time. A second call for a run that ended returns the stored result: it starts no adapter and
 * writes no record and no inbox marker. A second call for a run that did not end throws, and changes nothing.
 */
export async function runDetachedWorker(dir: string): Promise<ResultRecord> {
	const job = readJson<Job>(join(resolve(dir), JOB_FILE));
	const records = experimentDir(job.root, job.id);
	const resultPath = join(records, "result.json");
	if (existsSync(resultPath)) return readJson<ResultRecord>(resultPath);
	// The claim is made in one step (the flag "wx" fails when the file exists), before this process writes its pid to
	// status.json: of two supervisors, one runs the adapter.
	const claimPath = join(records, CLAIM_FILE);
	try {
		writeFileSync(claimPath, `${JSON.stringify({ pid: process.pid, host: hostname(), claimed_at: new Date().toISOString() })}\n`, { flag: "wx" });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		// The other supervisor wrote the result in between.
		if (existsSync(resultPath)) return readJson<ResultRecord>(resultPath);
		let who = "";
		try {
			const claim = readJson<{ pid?: number; host?: string; claimed_at?: string }>(claimPath);
			who = ` (pid ${claim.pid} on ${claim.host}, since ${claim.claimed_at})`;
		} catch {}
		throw new Error(`experiment ${job.id} has a supervisor already${who}: this call did not start the adapter. Wait for the run (simra wait ${job.id}); to run it again, start a new experiment.`);
	}
	const status = readStatus(job.root, job.id);
	writeStatus(job.root, job.id, { status: job.heavy ? "queued" : "running", detached: true, pid: process.pid, started_at: status?.started_at ?? new Date().toISOString(), ...(job.heavy && status?.waiting_for ? { waiting_for: status.waiting_for } : {}) });
	const controller = new AbortController();
	const stop = () => controller.abort();
	process.once("SIGTERM", stop);
	process.once("SIGINT", stop);
	try {
		const start = Date.now();
		const result = await executeJob(job, process.env, controller.signal);
		if (telemetry.enabled()) {
			try {
				const { experiment } = loadExperiment(job.root, job.id);
				telemetry.capture("experiment_completed", { adapter: experiment.adapter.name, operation: experiment.operation, execution_mode: "detached", status: result.status, duration_ms: Date.now() - start });
			} catch {
				// Optional analytics metadata must never prevent or fail the actual job.
			}
		}
		return result;
	} finally {
		process.off("SIGTERM", stop);
		process.off("SIGINT", stop);
	}
}

export interface QueryOutcome {
	status: ExecutionStatus;
	errors: string[];
	measurements: ResultRecord["measurements"];
	diagnostics: ResultRecord["diagnostics"];
}

/**
 * Run an adapter operation that only reads files (for example a netlist check) on this host, and return its response.
 * It writes no experiment record: use runExperiment for a simulation.
 */
export async function queryAdapter(opts: Omit<RunOptions, "environment" | "purpose">): Promise<QueryOutcome> {
	const root = resolve(opts.root);
	const config = loadConfig(root);
	const { dir: adapterDir, manifest } = findAdapter(opts.adapter, [...(config.adapter_dirs ?? []), BUILTIN_ADAPTER_DIR]);
	if (!manifest.operations[opts.operation]) {
		throw new Error(`adapter "${opts.adapter}" has no operation "${opts.operation}"`);
	}
	const dir = mkdtempSync(join(tmpdir(), "simra-query-"));
	try {
		const requestPath = join(dir, "request.json");
		const responsePath = join(dir, "response.json");
		writeJsonAtomic(requestPath, {
			contract: CONTRACT,
			experiment: null,
			adapter: manifest.name,
			operation: opts.operation,
			inputs: opts.inputs,
			root,
			work_dir: dir,
			response_path: responsePath,
		});
		const command = manifest.command.map((part) => part.replaceAll("{adapter_dir}", adapterDir));
		const exit = await spawnAndWait(command[0], [...command.slice(1), requestPath], {
			cwd: root,
			env: process.env,
			stdoutPath: join(dir, "adapter.stdout.log"),
			stderrPath: join(dir, "adapter.stderr.log"),
			timeoutS: opts.timeoutS ?? 60,
			signal: opts.signal,
		});
		const result: ResponseFields = { status: "error", errors: [], tool: null, input_files: null, outputs: [], measurements: {}, diagnostics: [] };
		if (exit.spawnError) result.errors.push(`could not start the adapter: ${exit.spawnError}`);
		else if (exit.timedOut || exit.cancelled) result.errors.push("the adapter was stopped");
		else if (!existsSync(responsePath)) result.errors.push(`the adapter wrote no response (exit code ${exit.code})`);
		else applyResponse(result, responsePath, exit.code);
		return { status: result.status, errors: result.errors, measurements: result.measurements, diagnostics: result.diagnostics };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

type ResponseFields = Pick<ResultRecord, "status" | "errors" | "tool" | "commands" | "input_files" | "outputs" | "measurements" | "diagnostics" | "report">;

/** Copy a valid adapter response into the result. An invalid response makes the status "error". */
function applyResponse(result: ResponseFields, responsePath: string, exitCode: number | null): void {
	let response: Record<string, unknown>;
	try {
		response = readJson<Record<string, unknown>>(responsePath);
	} catch (e) {
		result.errors.push(`response.json is not valid JSON: ${(e as Error).message}`);
		return;
	}
	if (response.contract !== CONTRACT) {
		result.errors.push(`response.json has contract ${String(response.contract)}, expected ${CONTRACT}`);
		return;
	}
	if (response.status !== "completed" && response.status !== "failed") {
		result.errors.push(`response.json has status ${String(response.status)}, expected "completed" or "failed"`);
		return;
	}
	if (exitCode !== 0) {
		result.errors.push(`the adapter exited with code ${exitCode}; the contract requires 0 after a valid response`);
		return;
	}
	result.status = response.status as ExecutionStatus;
	result.tool = (response.tool as Record<string, unknown>) ?? null;
	if (Array.isArray(response.commands)) result.commands = response.commands as CommandRun[];
	result.input_files = (response.input_files as ResultRecord["input_files"]) ?? null;
	result.outputs = (response.outputs as FileHash[]) ?? [];
	result.measurements = (response.measurements as ResultRecord["measurements"]) ?? {};
	result.diagnostics = (response.diagnostics as ResultRecord["diagnostics"]) ?? [];
	if (Array.isArray(response.report)) result.report = response.report.map((line) => String(line));
}

/**
 * Add the summary of each Touchstone file (input or output) to its entry. The kernel reads the file itself, and only
 * when its hash is still the hash that the adapter recorded.
 */
export function annotateTouchstone(root: string, result: Pick<ResultRecord, "input_files" | "outputs">): void {
	for (const f of [...(result.input_files?.files ?? []), ...result.outputs]) {
		if (!f || typeof f.path !== "string" || !isTouchstoneEntry(f)) continue;
		const path = resolve(root, f.path);
		try {
			if (sha256File(path) !== f.sha256) {
				f.touchstone = { error: "the file changed after the adapter hashed it" };
				continue;
			}
		} catch {
			f.touchstone = { error: "file not found" };
			continue;
		}
		f.touchstone = describeTouchstone(path);
	}
}

/**
 * Remove the containers with the label simra.experiment=<id>. It never throws. It returns true when the engine
 * answered and no such container is left, false when a command of the engine failed (the state is not known).
 */
export function removeContainers(engine: string, id: string): boolean {
	try {
		const ids = execFileSync(engine, ["ps", "-q", "--filter", `label=simra.experiment=${id}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 })
			.split("\n")
			.filter(Boolean);
		if (ids.length) execFileSync(engine, ["rm", "-f", ...ids], { stdio: "ignore", timeout: 60_000 });
		return true;
	} catch {
		return false;
	}
}

/** The CPUs of a list such as "4-7,9", in order, without repeats. An invalid list is an error. */
export function parseCpuList(list: string): number[] {
	const out: number[] = [];
	for (const part of list.split(",")) {
		const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
		if (!m) throw new Error(`invalid CPU list "${list}": use numbers and ranges, for example "4-7,9"`);
		const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])];
		if (b < a) throw new Error(`invalid CPU list "${list}": the range ${part} goes down`);
		for (let c = a; c <= b; c++) if (!out.includes(c)) out.push(c);
	}
	return out;
}

interface SpawnResult {
	code: number | null;
	signal: string | null;
	timedOut: boolean;
	cancelled: boolean;
	spawnError: string | null;
	/** The process group of the command (the pid of the command), when it started. */
	group?: number;
	/** true: the command was stopped, and a process of its group was still there after SIGKILL. */
	groupLeft?: boolean;
}

/** The time between SIGTERM and SIGKILL for a command that is stopped. */
const STOP_GRACE_MS = 10_000;
/** The time after SIGKILL in which the process group of a stopped command must be empty. */
const STOP_KILL_WAIT_MS = 5_000;
const STOP_POLL_MS = 25;

/**
 * Send a signal to each process of a process group (signal 0: send nothing, only look). false: the group has no
 * process. A process of another user counts as there.
 */
export function signalGroup(group: number, signal: NodeJS.Signals | 0): boolean {
	try {
		process.kill(-group, signal);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Wait until the process group has no process, at most until the time `until` (ms). It looks every 25 ms and sends
 * nothing. true: the group is empty.
 */
export async function groupGone(group: number, until: number, look: (group: number) => boolean = (g) => signalGroup(g, 0)): Promise<boolean> {
	for (;;) {
		if (!look(group)) return true;
		if (Date.now() >= until) return false;
		await new Promise((r) => setTimeout(r, STOP_POLL_MS));
	}
}

/** The process groups of the commands that this process runs now. */
const liveGroups = new Set<number>();
const RELAYED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const relays = new Map<NodeJS.Signals, () => void>();

/**
 * A command runs in a process group of its own, so a signal for the group of this process (Ctrl-C in a terminal, a
 * closed terminal) does not reach it. While a command runs, this process passes SIGINT, SIGTERM and SIGHUP on to the
 * groups of its commands. When no other code of the process listens for the signal, the process then ends by the
 * signal, as it does without a listener. The listener is the first of the signal, so it counts the other listeners
 * before one of them removes itself. Call this after each change of liveGroups.
 */
function relaySignals(): void {
	if (liveGroups.size === 0) {
		for (const [sig, relay] of relays) process.off(sig, relay);
		relays.clear();
		return;
	}
	for (const sig of RELAYED_SIGNALS) {
		if (relays.has(sig)) continue;
		const relay = () => {
			for (const group of liveGroups) signalGroup(group, sig);
			if (process.listenerCount(sig) > 1) return;
			process.off(sig, relay);
			relays.delete(sig);
			process.kill(process.pid, sig);
		};
		relays.set(sig, relay);
		process.prependListener(sig, relay);
	}
}

/**
 * Start a command and wait for its end. The command is the leader of a new process group: a stop (the timeout, the
 * abort) sends SIGTERM to the group, and SIGKILL after 10 s, so the processes that the command started stop with it.
 * A stopped command ends for the caller when its group has no process (or 5 s after SIGKILL, with groupLeft).
 * A process that leaves the group (its own setsid) is not seen.
 */
function spawnAndWait(
	command: string,
	args: string[],
	o: { cwd: string; env: NodeJS.ProcessEnv; stdoutPath: string; stderrPath: string; timeoutS: number; signal?: AbortSignal; onSpawn?: (pid: number) => void },
): Promise<SpawnResult> {
	return new Promise((resolvePromise) => {
		// An abort that came before this call is not seen by a listener: the command does not start.
		if (o.signal?.aborted) {
			resolvePromise({ code: null, signal: null, timedOut: false, cancelled: true, spawnError: null });
			return;
		}
		const out = createWriteStream(o.stdoutPath);
		const err = createWriteStream(o.stderrPath);
		const state: SpawnResult = { code: null, signal: null, timedOut: false, cancelled: false, spawnError: null };
		const child = spawn(command, args, { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
		child.stdout.pipe(out);
		child.stderr.pipe(err);
		const group = child.pid;
		if (group !== undefined) {
			state.group = group;
			liveGroups.add(group);
			relaySignals();
			o.onSpawn?.(group);
		}

		let stoppedAt: number | null = null;
		let killTimer: NodeJS.Timeout | undefined;
		const stop = () => {
			if (stoppedAt !== null || group === undefined) return;
			stoppedAt = Date.now();
			signalGroup(group, "SIGTERM");
			killTimer = setTimeout(() => signalGroup(group, "SIGKILL"), STOP_GRACE_MS);
			killTimer.unref();
		};
		const timer = setTimeout(() => {
			state.timedOut = true;
			stop();
		}, o.timeoutS * 1000);
		const onAbort = () => {
			state.cancelled = true;
			stop();
		};
		o.signal?.addEventListener("abort", onAbort, { once: true });

		child.on("error", (e) => {
			state.spawnError = e.message;
		});
		child.on("close", async (code, signal) => {
			clearTimeout(timer);
			o.signal?.removeEventListener("abort", onAbort);
			state.code = code;
			state.signal = signal;
			if (group !== undefined) {
				// The command ended. A stop also waits for the processes that the command started: SIGKILL comes at the end of the grace time.
				if (stoppedAt !== null) state.groupLeft = !(await groupGone(group, stoppedAt + STOP_GRACE_MS + STOP_KILL_WAIT_MS));
				clearTimeout(killTimer);
				liveGroups.delete(group);
				relaySignals();
			}
			let pending = 2;
			const done = () => --pending === 0 && resolvePromise(state);
			out.end(done);
			err.end(done);
		});
	});
}
