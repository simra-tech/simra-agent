// Experiment and result records. They are plain JSON files in the design repository:
//
//   <root>/simra/experiments/<id>/experiment.json   what was asked (written before the run)
//   <root>/simra/experiments/<id>/status.json       running, then the result status; the pid of the run
//   <root>/simra/experiments/<id>/result.json       what happened (written after the run)
//
// The files are the source of truth. Any tool can read them without this code.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { PassRuleRecord } from "./passrule.ts";
import type { TouchstoneSummary } from "./touchstone.ts";

export const EXPERIMENT_SCHEMA = "simra.experiment/0";
export const RESULT_SCHEMA = "simra.result/0";
export const STATUS_SCHEMA = "simra.status/0";

/** Execution status only. It says nothing about whether a requirement passed. */
export type ExecutionStatus = "completed" | "failed" | "error" | "timeout" | "cancelled";

export interface FileHash {
	path: string;
	sha256: string;
	bytes?: number;
	role?: string;
	/** Added by the runner for a Touchstone file (role "touchstone" or a name *.sNp): its summary, or why it cannot be read. */
	touchstone?: TouchstoneSummary | { error: string };
}

export interface Measurement {
	value: number | null;
	unit: string | null;
	status: "measured" | "failed" | "missing";
	source?: string;
	/** For a value reduced over a sweep (for example gain_db.min): the sweep point where it occurs. */
	at?: Record<string, number> | null;
	/** Why a measurement has no value (for example a failed point inside the bracket of a sweep reducer). */
	reason?: string;
}

export interface Diagnostic {
	severity: "error" | "warning" | "info";
	message: string;
	source?: string;
}

export interface ExperimentRecord {
	schema: typeof EXPERIMENT_SCHEMA;
	id: string;
	created_at: string;
	purpose: string | null;
	/**
	 * The adapter and the hash of each of its files when the experiment was recorded. uses: the same for each adapter
	 * that this adapter uses (manifest uses_adapters). The runner hashes the files again when the adapter is about to
	 * start: the adapter does not start when they changed.
	 */
	adapter: { name: string; version: string; dir: string; files: FileHash[]; uses?: Record<string, { dir: string; files: FileHash[] }> };
	operation: string;
	inputs: Record<string, unknown>;
	/**
	 * The environment of the run (see environments.ts): name, kind, cpus, env (the configured variables), and for a
	 * container the engine and the image. technology_dirs: the directories of SIMRA_TECHNOLOGY_DIR as the adapter gets
	 * them, in search order. uses_adapters: the directories of SIMRA_ADAPTER_DIRS by name. A record of an earlier
	 * kernel has no technology_dirs and no uses_adapters: it does not say which directories the adapter got.
	 */
	environment: Record<string, unknown>;
	design: { root: string; git_commit: string | null; git_dirty: boolean | null };
	simra: { kernel_version: string };
	/** Optional: the rule that decides pass or fail, recorded before the run starts (see passrule.ts). */
	pass_rule?: PassRuleRecord;
	/** Optional: true for a heavy job. It runs only while it holds the heavy-job lock of the machine (see heavy.ts). */
	heavy?: boolean;
	/** Optional: the ids of the decisions that the run rests on, as the caller cited them before the run (see decisions.ts). */
	decisions?: string[];
}

/** One external command that an adapter ran: the command line as it was run, its exit code and its runtime. */
export interface CommandRun {
	argv: string[];
	exit_code: number | null;
	runtime_s: number | null;
}

export interface ResultRecord {
	schema: typeof RESULT_SCHEMA;
	experiment: string;
	status: ExecutionStatus;
	started_at: string;
	finished_at: string;
	duration_s: number;
	exit_code: number | null;
	signal: string | null;
	/** Problems seen by the runner (for example an invalid adapter response). */
	errors: string[];
	tool: Record<string, unknown> | null;
	/** Optional: the external commands that the adapter ran, in order (contract field "commands"). */
	commands?: CommandRun[];
	input_files: { files: FileHash[]; complete: boolean } | null;
	outputs: FileHash[];
	measurements: Record<string, Measurement>;
	diagnostics: Diagnostic[];
	/** Optional: lines of a short answer that the summary prints as they are (contract field "report"). */
	report?: string[];
	/**
	 * The sha256 of the pass rule that the run started with (a copy of experiment.json pass_rule.sha256), or null for
	 * a run that started without a pass rule. The runner writes it. A result without the field says nothing about the
	 * rule: a result of an earlier kernel for a run without a rule, or a result that a wait wrote for a run whose
	 * process was gone.
	 */
	pass_rule_sha256?: string | null;
	/** Optional: for a heavy job, the seconds that the run waited for the heavy-job lock before it started. */
	queued_s?: number;
	logs: { adapter_stdout: string; adapter_stderr: string };
}

/**
 * The state of a run. result.json is the source of truth: when it exists, the run has ended. Without result.json,
 * status.json tells a running experiment from a dead one: the process with pid (on host) runs the experiment.
 */
export interface StatusRecord {
	schema: typeof STATUS_SCHEMA;
	experiment: string;
	/** "queued": a heavy job that waits for the heavy-job lock of the machine. */
	status: ExecutionStatus | "running" | "queued";
	/** true: a supervisor process runs the experiment; false: the caller of the blocking run. */
	detached: boolean;
	pid: number;
	host: string;
	started_at: string;
	finished_at: string | null;
	/** For the status "queued": who holds the heavy-job lock, as the queue saw it last. */
	waiting_for?: string;
	/**
	 * While the adapter runs: its pid. The adapter is the leader of a process group of its own, so the pid is also the
	 * id of the group of the adapter and of the processes that it started. A record of an earlier kernel has no such field.
	 */
	adapter_pid?: number;
}

export function experimentsDir(root: string): string {
	return join(root, "simra", "experiments");
}

export function experimentDir(root: string, id: string): string {
	return join(experimentsDir(root), id);
}

/** Sortable, unique enough for one design repository: 20261028-190501-3fa2c1. */
export function newExperimentId(now = new Date()): string {
	const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
	return `${stamp}-${randomBytes(3).toString("hex")}`;
}

/** The second in an id (yyyymmdd-hhmmss-xxxxxx, UTC) as a time in ms, or NaN for another id. */
export function idTime(id: string): number {
	const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(id);
	return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Number.NaN;
}

/**
 * The order of two records whose id starts with the second of their start (a check, an experiment, a decision),
 * oldest first: by that second, then by the recorded time (created_at), then by the id. The random end of an id does
 * not order two records of one second. A record without a readable time is the last of its second: it is never
 * placed before a record that it could follow.
 */
export function compareRecordTime(a: { id: string; created_at?: unknown }, b: { id: string; created_at?: unknown }): number {
	const written = (x: { created_at?: unknown }) => (typeof x.created_at === "string" ? Date.parse(x.created_at) : Number.NaN);
	const started = (x: { id: string; created_at?: unknown }) => {
		const t = idTime(x.id);
		return Number.isNaN(t) ? written(x) : t;
	};
	const order = (x: number, y: number) => (Number.isNaN(x) ? (Number.isNaN(y) ? 0 : 1) : Number.isNaN(y) ? -1 : x - y);
	return order(started(a), started(b)) || order(written(a), written(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Write JSON through a temporary file, so a reader never sees a half-written record. */
export function writeJsonAtomic(path: string, value: unknown): void {
	const tmp = `${path}.tmp-${process.pid}`;
	writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
	renameSync(tmp, path);
}

export function readJson<T>(path: string): T {
	return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function createExperimentDir(root: string, id: string): string {
	const dir = experimentDir(root, id);
	mkdirSync(join(dir, "work"), { recursive: true });
	return dir;
}

export function readStatus(root: string, id: string): StatusRecord | null {
	const path = join(experimentDir(root, id), "status.json");
	try {
		return existsSync(path) ? readJson<StatusRecord>(path) : null;
	} catch {
		return null;
	}
}

export function writeStatus(
	root: string,
	id: string,
	fields: Pick<StatusRecord, "status" | "detached" | "pid" | "started_at"> & Partial<StatusRecord>,
): StatusRecord {
	const status: StatusRecord = { schema: STATUS_SCHEMA, experiment: id, host: hostname(), finished_at: null, ...fields };
	writeJsonAtomic(join(experimentDir(root, id), "status.json"), status);
	return status;
}

/** Set the result status in status.json after result.json is written. */
export function finishStatus(root: string, id: string, result: Pick<ResultRecord, "status" | "started_at" | "finished_at">): void {
	const old = readStatus(root, id);
	writeStatus(root, id, {
		status: result.status,
		detached: old?.detached ?? false,
		pid: old?.pid ?? process.pid,
		host: old?.host ?? hostname(),
		started_at: old?.started_at ?? result.started_at,
		finished_at: result.finished_at,
	});
}

export interface ExperimentSummary {
	id: string;
	experiment: ExperimentRecord;
	result: ResultRecord | null;
}

export function loadExperiment(root: string, id: string): ExperimentSummary {
	const dir = experimentDir(root, id);
	const experiment = readJson<ExperimentRecord>(join(dir, "experiment.json"));
	const resultPath = join(dir, "result.json");
	const result = existsSync(resultPath) ? readJson<ResultRecord>(resultPath) : null;
	return { id, experiment, result };
}

/** All experiments, oldest first. An experiment without result.json did not finish (or still runs). */
export function listExperiments(root: string): ExperimentSummary[] {
	const dir = experimentsDir(root);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => existsSync(join(dir, name, "experiment.json")))
		.sort()
		.map((id) => loadExperiment(root, id));
}
