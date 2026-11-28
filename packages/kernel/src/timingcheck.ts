// Timing step check: did a shell command that ran a timing step leave a timing result behind? A timing tool that
// cannot read or link its design prints an error and no slack; a script that does not check the exit code of the tool
// ends with exit code 0. The check reads the files that changed during the command. It runs no tool.
//
// A finding means: the command wrote the log of a timing step, and no file that the command wrote has a slack line of
// this run (a complete slack line of a path report, or a wns, tns or worst slack line). Such a step is "not run". The openroad adapter (operation timing) makes the record of one log.
//
// A run without a constrained path is "not run" too: the tool prints 'No paths found.' or a worst slack of INF, and
// a wns and a tns of 0. Such a log has summary lines and no slack value (a slack line, a worst slack with a number, or
// a negative wns). The openroad adapter has the same rule.
//
// One command can run more than one timing step (one log for each corner). A log whose last run says that the tool
// had no design is "not run" also when another file of the command has a slack line: that line is the result of
// another step. A log without such a line gives no finding then: the log and the report of one step can be two files.

import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { basename, relative } from "node:path";
import { errorLines, filesChangedSince } from "./commandcheck.ts";

export interface TimingStepFinding {
	/** The logs of the timing step, relative to the directory of the command. */
	logs: string[];
	/** The first error line of these logs, or null. */
	problem: { path: string; line: number; text: string } | null;
	/** true: a log has slack lines of an older run, before the part that this command wrote. */
	stale?: boolean;
	/** true: the timing tool found no constrained path (problem is the line that says so). */
	noPaths?: boolean;
	/**
	 * The files with a timing result of this command, when there are some: the logs of the finding are then the logs
	 * of other timing steps, whose tool had no design.
	 */
	results?: string[];
}

const TEXT_FILE = /\.(log|out|txt|rpt|err)$/i;
/** A file name of a timing step: sta.log, opensta.out, timing.rpt, pre_place_timing.log. */
const TIMING_NAME = /(^|[^a-z])(sta|opensta|timing)([^a-z]|$)/i;
/** A command, a banner or a link error of a timing tool in the text. */
const TIMING_TEXT = /\b(report_checks|report_wns|report_tns|report_worst_slack|link_design|read_sdc|create_clock)\b|\bOpenSTA\b|is not a verilog module|no network has been linked/;
const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
/**
 * A timing result: a complete slack line of a path report, or a complete line of report_wns, report_tns or
 * report_worst_slack. A 'Startpoint:' line alone is not a result: a path report without its slack line is not complete.
 * The openroad adapter (openroad_log.py) uses the same two line forms.
 */
const TIMING_RESULT = new RegExp(String.raw`^\s*${NUMBER}\s+slack \((?:MET|VIOLATED)\)\s*$|^\s*(?:wns|tns|worst slack)\s+(?:(?:max|min)\s+)?${NUMBER}\s*$`, "m");
const NO_DESIGN = /syntax error|is not a verilog module|no network has been linked/i;
const FLOW_STEP_DIR = /(^|\/)runs\/[^/]+\/\d+-[^/]+\//;
const MAX_BYTES = 4 * 1024 * 1024;

/** true when the text has a timing result (a complete slack line, or a wns, tns or worst slack line). */
export function hasTimingResult(text: string): boolean {
	return TIMING_RESULT.test(text);
}

const SLACK_LINE = new RegExp(String.raw`^\s*${NUMBER}\s+slack \((?:MET|VIOLATED)\)\s*$`);
const SUMMARY_LINE = new RegExp(String.raw`^\s*(wns|tns|worst slack)\s+(?:(max|min)\s+)?(${NUMBER})\s*$`);
/** A report without a constrained path: 'No paths found.', or a worst slack of INF (with its check, max or min). */
const NO_PATHS_LINE = /^\s*No paths found\.?\s*$/;
const INFINITE_SLACK = /^\s*worst slack\s+(?:(max|min)\s+)?[-+]?INF\s*$/i;
const PATH_TYPE = /^\s*Path Type:\s*(max|min)\b/;

interface RunScan {
	/** true when the last run in the lines has a timing result. */
	result: boolean;
	/** The index of the last result line (a slack line or a summary line), or -1. */
	last: number;
	/** The index of the line that says that the tool found no constrained path, when this is why there is no result. */
	noPaths: number | null;
}

/**
 * The timing result of the last run in the lines. There is a result when the lines have a result line, no line after
 * the last result line says that the tool had no design (a log that a script appends to can have the slack of an
 * older run), and the tool found a constrained path. It found none when a line says so and the lines have no slack
 * value, or when the newest worst slack line of a check (max or min) is INF after a slack value of that check. One
 * check without a path next to a check with paths is a result.
 */
function scanRun(lines: string[]): RunScan {
	let last = -1;
	let values = 0;
	let firstNoPaths = -1;
	let check: string | null = null;
	const lastValue = new Map<string, number>();
	const lastInfinite = new Map<string, number>();
	for (let k = 0; k < lines.length; k++) {
		const line = lines[k];
		let m: RegExpExecArray | null;
		if (SLACK_LINE.test(line)) {
			last = k;
			values++;
			if (check) lastValue.set(check, k);
			check = null;
		} else if ((m = PATH_TYPE.exec(line))) {
			check = m[1];
		} else if ((m = SUMMARY_LINE.exec(line))) {
			last = k;
			// A wns is never above 0: a wns of 0 and a tns are not slack values.
			if (m[1] === "worst slack" || (m[1] === "wns" && Number(m[3]) < 0)) {
				values++;
				if (m[2]) lastValue.set(m[2], k);
			}
		} else if ((m = INFINITE_SLACK.exec(line))) {
			if (firstNoPaths < 0) firstNoPaths = k;
			if (m[1]) lastInfinite.set(m[1], k);
		} else if (NO_PATHS_LINE.test(line)) {
			if (firstNoPaths < 0) firstNoPaths = k;
		} else if (line.startsWith("Startpoint:")) {
			check = null;
		}
	}
	if (firstNoPaths >= 0 && values === 0) return { result: false, last, noPaths: firstNoPaths };
	for (const [name, at] of lastInfinite) {
		const value = lastValue.get(name);
		if (value !== undefined && value < at) return { result: false, last, noPaths: at };
	}
	return { result: last >= 0 && !lines.slice(last + 1).some((l) => NO_DESIGN.test(l)), last, noPaths: null };
}

const checked = (path: string) => TEXT_FILE.test(path) && !FLOW_STEP_DIR.test(path);

/**
 * The sizes of the text files of root, for a call before a command. timingStepFinding then reads only the part
 * that the command appended to a file.
 */
export function timingLogSizes(root: string): Map<string, LogMark> {
	const out = new Map<string, LogMark>();
	for (const file of filesChangedSince(root, 0)) {
		if (!checked(relative(root, file.path)) || file.size === 0 || file.size > MAX_BYTES) continue;
		try {
			const fd = openSync(file.path, "r");
			try {
				const tail = Buffer.alloc(Math.min(TAIL_BYTES, file.size));
				const got = readSync(fd, tail, 0, tail.length, file.size - tail.length);
				out.set(file.path, { size: file.size, tail: tailHash(tail.subarray(0, got)) });
			} finally {
				closeSync(fd);
			}
		} catch {
			// a file that cannot be read has no mark: the check reads it from the start
		}
	}
	return out;
}

/** The state of a log before a command: its size and the hash of its last bytes. */
export interface LogMark {
	size: number;
	tail: string;
}
const TAIL_BYTES = 256;
const tailHash = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/**
 * The finding for a command that started at sinceMs in root and ended with exit code 0, or null: null when the command
 * wrote no log of a timing step. When a file that it wrote has a timing result of this command, the finding has only
 * the logs whose last run says that the tool had no design (results names the files with a result), or it is null.
 * `before` has the state of the logs from before the command (timingLogSizes): for a file that the command appended
 * to, only the new part counts.
 */
export function timingStepFinding(root: string, sinceMs: number, before?: Map<string, LogMark>): TimingStepFinding | null {
	// One entry for each log of a timing step without a result of this command.
	const failed: { path: string; problem: TimingStepFinding["problem"]; stale: boolean; noPaths: boolean; noDesign: boolean }[] = [];
	const results: string[] = [];
	for (const file of filesChangedSince(root, sinceMs)) {
		const path = relative(root, file.path);
		// The step directories of a LibreLane run are read by the librelane adapter (operation read), not here.
		if (!checked(path) || file.size > MAX_BYTES) continue;
		let data: Buffer;
		try {
			data = readFileSync(file.path);
		} catch {
			continue;
		}
		if (data.includes(0)) continue;
		// The command appended to the log only when the old bytes are still there: a log that was written again, also a
		// longer one, is read from the start.
		const mark = before?.get(file.path);
		const old = mark?.size ?? 0;
		const appended = mark !== undefined && data.length > old && tailHash(data.subarray(Math.max(0, old - TAIL_BYTES), old)) === mark.tail;
		const whole = data.toString("utf8");
		const head = appended ? data.subarray(0, old).toString("utf8") : "";
		const text = appended ? data.subarray(old).toString("utf8") : whole;
		const lines = text.split("\n");
		const run = scanRun(lines);
		if (run.result) {
			results.push(path);
			continue;
		}
		// A file with a summary line is the output of a timing tool, whatever its name is.
		if (!TIMING_NAME.test(basename(path)) && !TIMING_TEXT.test(whole) && run.noPaths === null) continue;
		const headLines = head ? head.split("\n").length - 1 : 0;
		if (run.noPaths !== null) {
			failed.push({ path, problem: { path, line: run.noPaths + 1 + headLines, text: lines[run.noPaths].trim().slice(0, 200) }, stale: false, noPaths: true, noDesign: false });
			continue;
		}
		const tail = lines.slice(run.last + 1);
		const at = tail.findIndex((l) => NO_DESIGN.test(l));
		const first = at >= 0 ? { line: at + 1, text: tail[at].trim().slice(0, 200) } : errorLines(tail.join("\n"))[0];
		failed.push({
			path,
			problem: first ? { path, line: first.line + run.last + 1 + headLines, text: first.text } : null,
			stale: hasTimingResult(whole),
			noPaths: false,
			noDesign: at >= 0,
		});
	}
	failed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	// Next to a file with a result, only a log whose tool had no design is a finding: it is the log of another step.
	const shown = results.length ? failed.filter((f) => f.noDesign) : failed;
	if (shown.length === 0) return null;
	// The line of a log without a constrained path comes first: it tells more than an error line of another log.
	const noPaths = shown.find((f) => f.noPaths);
	return {
		logs: shown.map((f) => f.path),
		problem: noPaths?.problem ?? shown.find((f) => f.problem)?.problem ?? null,
		...(shown.some((f) => f.stale) ? { stale: true } : {}),
		...(noPaths ? { noPaths: true } : {}),
		...(results.length ? { results: results.sort() } : {}),
	};
}

/** The note for the agent. */
export function formatTimingStepFinding(f: TimingStepFinding): string {
	if (f.results?.length) {
		const logs = f.logs.slice(0, 4).join(", ");
		const rows = ["", `Simra timing check: not run for ${logs}. The command ended with exit code 0 and wrote a timing result (${f.results.slice(0, 4).join(", ")}), but the log of another timing step (${logs}) says that the tool had no design.`];
		if (f.problem) rows.push(`- ${f.problem.path}:${f.problem.line}: ${f.problem.text}`);
		rows.push(`The slack lines of ${f.results.slice(0, 4).join(", ")} are not a result of the step of ${logs}. Record that step as not run, not as passed. Find why the tool had no design (the netlist that it read, the name of the top module), run the step again, and check that its new log has slack lines. The openroad adapter, operation timing, makes the record of a timing log.`);
		return rows.join("\n");
	}
	const rows = ["", `Simra timing check: not run. The command ended with exit code 0 and wrote the log of a timing step (${f.logs.slice(0, 4).join(", ")}), but no file that it wrote has a slack ${f.noPaths ? "value" : "line"} of this run.`];
	if (f.problem) rows.push(`- ${f.problem.path}:${f.problem.line}: ${f.problem.text}`);
	if (f.stale) rows.push("- The slack lines in the log are from an older run: the last run in the log has none.");
	if (f.noPaths) {
		rows.push("- The timing tool found no constrained path: it made no timing check. A wns or a tns of 0 in such a log is not a result.");
		rows.push("Record this timing step as not run, not as passed. Find why no path has a constraint (the clock definition, the port name of the clock, the SDC file that the tool read), run the step again, and check that the new log has slack lines. The openroad adapter, operation timing, makes the record of a timing log.");
		return rows.join("\n");
	}
	rows.push("Record this timing step as not run, not as passed. Timing reports in the tree are from an earlier run. Find why the tool had no design (the netlist that it read, the name of the top module), run the step again, and check that the new log has slack lines. The openroad adapter, operation timing, makes the record of a timing log.");
	return rows.join("\n");
}
