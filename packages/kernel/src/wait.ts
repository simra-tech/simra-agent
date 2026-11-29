// Wait for experiments: a detached run (or a blocking run in another process) ends when its result.json exists.
// A run whose process is gone without result.json is recorded as "error": by the wait that names it, or by a reader
// that looks for such runs (reconcileRuns: simra inbox, simra list, the inbox of the pi extension).

import { existsSync, readdirSync } from "node:fs";
import { hostname } from "node:os";
import { join, relative } from "node:path";
import { ackInbox, writeInboxMarker } from "./inbox.ts";
import {
	type ExecutionStatus,
	experimentDir,
	experimentsDir,
	type ExperimentRecord,
	finishStatus,
	readJson,
	readStatus,
	RESULT_SCHEMA,
	type ResultRecord,
	type StatusRecord,
	writeJsonAtomic,
} from "./records.ts";

export interface WaitOptions {
	/** Return after this many seconds, with the status "running" for the runs that did not end (default 3600). */
	timeoutS?: number;
	/** Abort returns at once, as a timeout does. The runs continue. */
	signal?: AbortSignal;
}

export interface WaitOutcome {
	id: string;
	experiment: ExperimentRecord;
	/** The result status, or "running" when the run did not end before the wait returned. */
	status: ExecutionStatus | "running";
	result: ResultRecord | null;
	/** For a heavy job that waits for the heavy-job lock when the wait returns: who holds the lock. */
	queued_for?: string;
}

const POLL_MS = 1000;

/** true when the process exists (also when it belongs to another user). */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Write the error result of a run whose process ended before it wrote result.json. A detached run also gets its marker
 * in the inbox, as from its supervisor: a session that does not know the id finds the run there.
 */
function recordDead(root: string, id: string, experiment: ExperimentRecord, status: StatusRecord | null): ResultRecord {
	// Stop the adapter if it still runs. It is in a process group of its own (adapter_pid). In a record of an earlier
	// kernel, the adapter of a detached run is in the process group of the supervisor.
	for (const group of [status?.adapter_pid, status?.detached ? status.pid : undefined]) {
		if (typeof group !== "number" || !Number.isInteger(group) || group <= 1) continue;
		try {
			process.kill(-group, "SIGTERM");
		} catch {}
	}
	const dir = experimentDir(root, id);
	const now = new Date();
	const started = status?.started_at ?? experiment.created_at;
	const who = status ? `the ${status.detached ? "supervisor" : "runner"} process (pid ${status.pid})` : "the run (no status.json)";
	// The status "queued" is replaced by "running" before the adapter starts (see executeJob).
	const queued = status?.status === "queued" ? ", while the run waited for the heavy-job lock (the adapter did not start)" : "";
	const result: ResultRecord = {
		schema: RESULT_SCHEMA,
		experiment: id,
		status: "error",
		started_at: started,
		finished_at: now.toISOString(),
		duration_s: Math.max(0, (now.getTime() - Date.parse(started)) / 1000),
		exit_code: null,
		signal: null,
		errors: [`${who} ended before it wrote result.json${queued}; this was recorded at ${now.toISOString()}. The run has no result: start it again as a new experiment.`],
		tool: null,
		input_files: null,
		outputs: [],
		measurements: {},
		diagnostics: [],
		logs: { adapter_stdout: relative(root, join(dir, "adapter.stdout.log")), adapter_stderr: relative(root, join(dir, "adapter.stderr.log")) },
	};
	// The inbox marker goes first, as in the runner: a wait that reads the result removes it.
	if (status?.detached) {
		try {
			writeInboxMarker(root, id, result, experiment);
		} catch {
			// The marker is a notice; a write error must not lose the result.
		}
	}
	writeJsonAtomic(join(dir, "result.json"), result);
	finishStatus(root, id, result);
	return result;
}

/**
 * Look at one run without result.json: when status.json names a process of this host that is gone, write the error
 * result (and, for a detached run, the inbox marker), as a wait does. It returns true when the run has a result now.
 * A run without status.json is left alone: its process can be about to write it. A record that cannot be read is left
 * to the wait that names the run.
 */
export function reconcileRun(root: string, id: string): boolean {
	const dir = experimentDir(root, id);
	if (existsSync(join(dir, "result.json"))) return true;
	try {
		if (!readStatus(root, id)) return false;
		return pollExperiment(root, id, readJson<ExperimentRecord>(join(dir, "experiment.json"))) !== null;
	} catch {
		return false;
	}
}

/**
 * Look at each run of the design root without result.json (see reconcileRun). A reader that does not know the ids
 * calls it first: simra inbox, simra list, the inbox of the pi extension. It returns the ids that got their result
 * in this call.
 */
export function reconcileRuns(root: string): string[] {
	let ids: string[];
	try {
		ids = readdirSync(experimentsDir(root)).sort();
	} catch {
		return [];
	}
	return ids.filter((id) => /^[\w.-]+$/.test(id) && !existsSync(join(experimentDir(root, id), "result.json")) && reconcileRun(root, id));
}

/** The result of the run, or null while it runs. A run whose process is gone without result.json gets an error result. */
export function pollExperiment(root: string, id: string, experiment: ExperimentRecord): ResultRecord | null {
	const resultPath = join(experimentDir(root, id), "result.json");
	if (existsSync(resultPath)) return readJson<ResultRecord>(resultPath);
	const status = readStatus(root, id);
	// A process on another host cannot be checked from here.
	if (status && (status.host !== hostname() || alive(status.pid))) return null;
	// The process wrote result.json just before it ended.
	if (existsSync(resultPath)) return readJson<ResultRecord>(resultPath);
	return recordDead(root, id, experiment, status);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal?.addEventListener("abort", done, { once: true });
	});
}

/**
 * Wait until each listed experiment has result.json (or its process is gone), the timeout, or the abort. It reads the
 * records once per second. The outcomes are in the order of ids.
 */
export async function waitExperiments(root: string, ids: string[], opts: WaitOptions = {}): Promise<WaitOutcome[]> {
	const experiments = new Map<string, ExperimentRecord>();
	for (const id of ids) {
		const path = join(experimentDir(root, id), "experiment.json");
		if (!/^[\w.-]+$/.test(id) || id === "." || id === ".." || !existsSync(path)) throw new Error(`experiment "${id}" not found in ${relative(root, experimentDir(root, "")) || "."}`);
		experiments.set(id, readJson<ExperimentRecord>(path));
	}
	const deadline = Date.now() + (opts.timeoutS ?? 3600) * 1000;
	const results = new Map<string, ResultRecord>();
	for (;;) {
		for (const [id, experiment] of experiments) {
			if (results.has(id)) continue;
			const result = pollExperiment(root, id, experiment);
			if (result) results.set(id, result);
		}
		const left = deadline - Date.now();
		if (results.size === experiments.size || left <= 0 || opts.signal?.aborted) break;
		await sleep(Math.min(POLL_MS, left), opts.signal);
	}
	// The caller gets these results: they leave the inbox of the design root.
	ackInbox(root, [...results.keys()]);
	return ids.map((id) => {
		const result = results.get(id) ?? null;
		const outcome: WaitOutcome = { id, experiment: experiments.get(id) as ExperimentRecord, status: result?.status ?? "running", result };
		if (!result) {
			const status = readStatus(root, id);
			if (status?.status === "queued") outcome.queued_for = status.waiting_for ?? "the heavy-job lock";
		}
		return outcome;
	});
}
