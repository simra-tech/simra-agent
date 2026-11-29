// The pass rule of a run: the rule that decides pass or fail, recorded in experiment.json before the run starts.
// A rule is a text or a file of the design root. The record has its sha256. Three changes are flagged:
//   - an earlier run with a result used another rule under the same key or file (the rule changed after results existed);
//   - the rule file changed after the run started;
//   - the rule in experiment.json is not the rule that the runner copied into result.json: another hash, a rule where
//     the run started without one, or a rule with a time after the experiment was recorded.
// result.json says what the run started with: pass_rule_sha256 is the hash of the rule, or null for a run without a
// rule. A result without the field (an earlier kernel, or a result that a wait wrote for a run whose process was gone)
// says nothing: a rule in experiment.json is then "not verified", not "before the run".
// The check reads the records and hashes files, as the design record does (record.ts). It runs no tool.

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { type ExperimentRecord, listExperiments, type ResultRecord } from "./records.ts";

/** What the caller gives: a text, or a file (relative to the design root, or absolute). The id joins runs that answer the same question. */
export interface PassRuleInput {
	id?: string;
	text?: string;
	file?: string;
}

/** An earlier run with a result that used another rule under the same key or file. */
export interface PassRuleChange {
	/** The shared rule file when the keys differ. */
	file?: string;
	experiment: string;
	sha256: string;
	finished_at: string;
}

export interface PassRuleRecord {
	/** The key that joins runs: the id, else the file path, else null (a text without id is compared with no other run). */
	key: string | null;
	text?: string;
	/** The rule file, relative to the design root. */
	file?: string;
	bytes?: number;
	/** A rule file of at most 64 kB of text: its content at recorded_at. The record keeps the wording when the file changes. */
	content?: string;
	/** The sha256 of the text (UTF-8) or of the file, at recorded_at. */
	sha256: string;
	recorded_at: string;
	/** The earlier runs with a result and another rule under the same key or file. Empty: the rule did not change after a result. */
	changed_after_results: PassRuleChange[];
}

const sha256Bytes = (data: Buffer): string => createHash("sha256").update(data).digest("hex");
const MAX_CONTENT_BYTES = 64 * 1024;

/** The sha256 of a rule file now, or why it has none: "missing" or "unreadable". */
function fileHashNow(root: string, file: string): string {
	const full = join(root, file);
	try {
		if (!statSync(full).isFile()) return "missing";
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "ENOENT" || (e as NodeJS.ErrnoException).code === "ENOTDIR" ? "missing" : "unreadable";
	}
	try {
		return sha256Bytes(readFileSync(full));
	} catch {
		return "unreadable";
	}
}

export const sha256Text = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Check the input and make the record. It throws on a rule without text and file, with both, or with a missing file. */
export function recordPassRule(root: string, input: PassRuleInput, now = new Date()): PassRuleRecord {
	const hasText = typeof input.text === "string" && input.text.trim() !== "";
	const hasFile = typeof input.file === "string" && input.file !== "";
	if (hasText === hasFile) throw new Error("pass_rule: give the rule as text or as file (one of the two)");
	if (input.id !== undefined && (typeof input.id !== "string" || !input.id)) throw new Error("pass_rule: id must be a text");
	let record: PassRuleRecord;
	if (hasFile) {
		const full = resolve(root, input.file as string);
		const file = relative(resolve(root), full);
		if (file.startsWith("..") || isAbsolute(file)) throw new Error(`pass_rule: the file ${input.file} is not in the design root`);
		try {
			if (!statSync(full).isFile()) throw new Error("not a file");
		} catch {
			throw new Error(`pass_rule: the file ${input.file} is not there. Write the rule before the run.`);
		}
		// The hash is of the bytes that this read gives: a file that cannot be read stops the run.
		let data: Buffer;
		try {
			data = readFileSync(full);
		} catch (e) {
			throw new Error(`pass_rule: the file ${input.file} cannot be read (${(e as NodeJS.ErrnoException).code ?? "error"}). The run did not start.`);
		}
		record = { key: input.id ?? file, file, bytes: data.length, sha256: sha256Bytes(data), recorded_at: now.toISOString(), changed_after_results: [] };
		// The content is kept only when the text gives the same bytes back (valid UTF-8): its hash is then the recorded hash.
		const text = data.toString("utf8");
		if (data.length <= MAX_CONTENT_BYTES && !data.includes(0) && Buffer.from(text, "utf8").equals(data)) record.content = text;
	} else {
		const text = input.text as string;
		record = { key: input.id ?? null, text, sha256: sha256Text(text), recorded_at: now.toISOString(), changed_after_results: [] };
	}
	record.changed_after_results = earlierRules(root, record);
	return record;
}

/** The runs with a result that used another rule under the same key or file, oldest first. */
function earlierRules(root: string, rule: PassRuleRecord): PassRuleChange[] {
	if (rule.key === null) return [];
	let all: ReturnType<typeof listExperiments> = [];
	try {
		all = listExperiments(root);
	} catch {}
	const out: PassRuleChange[] = [];
	for (const { id, experiment, result } of all) {
		const other = experiment.pass_rule;
		if (!result || !other || other.sha256 === rule.sha256) continue;
		const sameKey = other.key === rule.key;
		if (!sameKey && !(rule.file && rule.file === other.file)) continue;
		out.push({ experiment: id, sha256: other.sha256, finished_at: result.finished_at, ...(sameKey ? {} : { file: rule.file }) });
	}
	return out;
}

/**
 * What the records show about the time of the rule of experiment.json:
 *   "before_run"  the run has no result yet, or result.json has the hash of this rule (the runner copied it at the start)
 *   "unverified"  result.json has no field pass_rule_sha256: nothing shows that the run started with this rule
 *   "changed"     the rule is not the rule of the start: result.json has another hash or says that the run had no rule,
 *                 or the rule has a time after the experiment was recorded
 */
export type PassRuleOrigin = "before_run" | "unverified" | "changed";

/** true when the rule has a time after the time of the experiment record. The runner records the rule first. */
function recordedLate(rule: PassRuleRecord, experiment: Pick<ExperimentRecord, "created_at">): boolean {
	return Date.parse(rule.recorded_at) > Date.parse(experiment.created_at);
}

/** See PassRuleOrigin. The experiment must have a pass rule. */
export function passRuleOrigin(experiment: ExperimentRecord, result: ResultRecord | null): PassRuleOrigin {
	const rule = experiment.pass_rule as PassRuleRecord;
	if (recordedLate(rule, experiment)) return "changed";
	if (!result) return "before_run";
	if (result.pass_rule_sha256 === undefined) return "unverified";
	return result.pass_rule_sha256 === rule.sha256 ? "before_run" : "changed";
}

const ORIGIN_TEXT: Record<PassRuleOrigin, string> = {
	before_run: "before the run",
	unverified: "not verified: result.json has no copy of the hash",
	changed: "the record changed after the run started",
};

/** `pass rule: <key or text> sha256:<12 chars>, recorded <time> (before the run)`. The words in brackets follow the origin. */
export function formatPassRule(rule: PassRuleRecord, origin: PassRuleOrigin = "before_run"): string {
	const what = rule.file ? `file ${rule.file}` : `"${(rule.text ?? "").trim().split("\n")[0].slice(0, 100)}"`;
	const id = rule.key !== null && rule.key !== rule.file ? `${rule.key}: ` : "";
	return `pass rule: ${id}${what} sha256:${rule.sha256.slice(0, 12)}, recorded ${rule.recorded_at} (${ORIGIN_TEXT[origin]})`;
}

/**
 * The flags of the pass rule of one experiment, as lines that start with `PASS RULE CHANGED:`. An empty list means
 * that no change was found, or that the run has no pass rule.
 */
export function passRuleFlags(root: string, experiment: ExperimentRecord, result: ResultRecord | null): string[] {
	const rule = experiment.pass_rule;
	if (!rule) {
		// The run started with a rule (the runner copied its hash into result.json), and the record has none now.
		return result?.pass_rule_sha256 ? [`PASS RULE CHANGED: experiment.json has no pass rule; the run started with sha256:${result.pass_rule_sha256.slice(0, 12)} (result.json). The rule was removed from the record after the run started.`] : [];
	}
	const out: string[] = [];
	for (const c of rule.changed_after_results) {
		out.push(`PASS RULE CHANGED: experiment ${c.experiment} (ended ${c.finished_at}) used sha256:${c.sha256.slice(0, 12)} for the rule ${c.file ?? rule.key}; this run uses sha256:${rule.sha256.slice(0, 12)}. The rule changed after a result existed.`);
	}
	if (rule.file) {
		const now = fileHashNow(root, rule.file);
		if (now === "unreadable") out.push(`PASS RULE CHANGED: file ${rule.file} cannot be read now, so the check that it did not change did not run. Judge this run with the recorded rule (sha256:${rule.sha256.slice(0, 12)}).`);
		else if (now !== rule.sha256) out.push(`PASS RULE CHANGED: file ${rule.file} changed after this run started (${now === "missing" ? "now missing" : `now sha256:${now.slice(0, 12)}`}). Judge this run with the recorded rule, or run again.`);
		if (rule.content !== undefined && sha256Text(rule.content) !== rule.sha256) out.push("PASS RULE CHANGED: the rule content in experiment.json does not have the recorded sha256. The record was changed after the run started.");
	} else if (rule.text !== undefined && sha256Text(rule.text) !== rule.sha256) {
		out.push("PASS RULE CHANGED: the rule text in experiment.json does not have the recorded sha256. The record was changed after the run started.");
	}
	if (result && typeof result.pass_rule_sha256 === "string" && result.pass_rule_sha256 !== rule.sha256) {
		out.push(`PASS RULE CHANGED: experiment.json has sha256:${rule.sha256.slice(0, 12)}; the run started with sha256:${result.pass_rule_sha256.slice(0, 12)} (result.json). The record was changed after the run started.`);
	}
	if (result && result.pass_rule_sha256 === null) {
		out.push(`PASS RULE CHANGED: experiment.json has a pass rule (sha256:${rule.sha256.slice(0, 12)}); the run started without a pass rule (result.json). The rule was added to the record after the run started.`);
	}
	if (recordedLate(rule, experiment)) {
		out.push(`PASS RULE CHANGED: the pass rule has the time ${rule.recorded_at}; experiment.json was made at ${experiment.created_at}, before it. The rule was added to the record after the run was recorded.`);
	}
	return out;
}

/** The recorded rule and its flags, for every reader of an experiment result. */
export function passRuleLines(root: string, experiment: ExperimentRecord, result: ResultRecord | null): string[] {
	return [...(experiment.pass_rule ? [formatPassRule(experiment.pass_rule, passRuleOrigin(experiment, result))] : []), ...passRuleFlags(root, experiment, result)];
}

/** The path of the rule file of a record, for a reader of the record. */
export function passRulePath(root: string, rule: PassRuleRecord): string | null {
	return rule.file ? join(root, rule.file) : null;
}
