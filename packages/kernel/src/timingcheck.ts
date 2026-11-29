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
//
// A log is read in pieces, so a long log is checked like a short one. A file above MAX_BYTES is not read. When it has
// the name of a timing log, the finding names it as not read: the check does not leave it out.

import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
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
	/**
	 * The logs of logs that the check did not read, because they are above its size limit: files with the name of a
	 * timing log. The check does not know if their timing step has a result.
	 */
	notRead?: { path: string; bytes: number }[];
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
/** A file above this size is not read (a log is read in pieces, so the limit bounds the time of the check). */
const MAX_BYTES = 64 * 1024 * 1024;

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
/**
 * A word of each line form above, and of TIMING_TEXT and NO_DESIGN: a line without one of them matches none of them.
 * The scan of a long log tests most lines against this one expression only.
 */
const TIMING_WORD = /slack|wns|tns|No paths found|Path Type:|Startpoint:|syntax error|verilog module|network has been linked|report_|link_design|read_sdc|create_clock|OpenSTA/i;

interface Found {
	/** The index of the line in the part that was read (0 for its first line). */
	index: number;
	text: string;
}

interface RunScan {
	/** true when the last run in the lines has a timing result. */
	result: boolean;
	/** The line that says that the tool found no constrained path, when this is why there is no result. */
	noPaths: Found | null;
	/** The first line after the last result line that says that the tool had no design. */
	noDesign: Found | null;
	/** The first error line after the last result line. */
	error: Found | null;
	/** true when the lines have a result line (a slack line or a summary line). */
	resultLine: boolean;
	/** true when a line has a command, a banner or a link error of a timing tool. */
	timingText: boolean;
	/** The count of the lines. */
	lines: number;
}

/** The text of a line for a note: the lines are read as latin1 (one character for each byte). */
const shown = (line: string) => Buffer.from(line, "latin1").toString("utf8").trim().slice(0, 200);

/**
 * The timing result of the last run in a log, line by line (line is called for each line in order, then done). There
 * is a result when the lines have a result line, no line after the last result line says that the tool had no design
 * (a log that a script appends to can have the slack of an older run), and the tool found a constrained path. It
 * found none when a line says so and the lines have no slack value, or when the newest worst slack line of a check
 * (max or min) is INF after a slack value of that check. One check without a path next to a check with paths is a
 * result.
 */
function runScanner(): { line: (text: string) => void; done: () => RunScan } {
	let count = 0;
	let last = -1;
	let values = 0;
	let firstNoPaths: Found | null = null;
	let noDesign: Found | null = null;
	let error: Found | null = null;
	let check: string | null = null;
	let timingText = false;
	const lastValue = new Map<string, number>();
	const lastInfinite = new Map<string, Found>();
	const result = (k: number) => {
		last = k;
		noDesign = null;
		error = null;
	};
	return {
		line(text: string) {
			const k = count++;
			if (!TIMING_WORD.test(text)) {
				if (!error && errorLines(text).length) error = { index: k, text: shown(text) };
				return;
			}
			let m: RegExpExecArray | null;
			if (!timingText && TIMING_TEXT.test(text)) timingText = true;
			if (SLACK_LINE.test(text)) {
				result(k);
				values++;
				if (check) lastValue.set(check, k);
				check = null;
			} else if ((m = PATH_TYPE.exec(text))) {
				check = m[1];
			} else if ((m = SUMMARY_LINE.exec(text))) {
				result(k);
				// A wns is never above 0: a wns of 0 and a tns are not slack values.
				if (m[1] === "worst slack" || (m[1] === "wns" && Number(m[3]) < 0)) {
					values++;
					if (m[2]) lastValue.set(m[2], k);
				}
			} else if ((m = INFINITE_SLACK.exec(text))) {
				firstNoPaths ??= { index: k, text: shown(text) };
				if (m[1]) lastInfinite.set(m[1], { index: k, text: shown(text) });
			} else if (NO_PATHS_LINE.test(text)) {
				firstNoPaths ??= { index: k, text: shown(text) };
			} else if (text.startsWith("Startpoint:")) {
				check = null;
			} else {
				if (!noDesign && NO_DESIGN.test(text)) noDesign = { index: k, text: shown(text) };
				if (!error && errorLines(text).length) error = { index: k, text: shown(text) };
			}
		},
		done() {
			let noPaths: Found | null = firstNoPaths && values === 0 ? firstNoPaths : null;
			for (const [name, at] of lastInfinite) {
				const value = lastValue.get(name);
				if (noPaths === null && value !== undefined && value < at.index) noPaths = at;
			}
			return { result: noPaths === null && last >= 0 && noDesign === null, noPaths, noDesign, error, resultLine: last >= 0, timingText, lines: count };
		},
	};
}

const PIECE_BYTES = 1024 * 1024;

/**
 * Calls line for each line of the bytes from start to end of an open file. It reads the file in pieces, so the size of
 * a log does not limit the check. false: the bytes have a 0 byte (the file is not a text file). A line above
 * PIECE_BYTES is given in parts.
 */
function eachLine(fd: number, start: number, end: number, line: (text: string) => void): boolean {
	const piece = Buffer.allocUnsafe(Math.max(1, Math.min(PIECE_BYTES, end - start)));
	let rest = "";
	for (let at = start; at < end; ) {
		const got = readSync(fd, piece, 0, Math.min(piece.length, end - at), at);
		if (got <= 0) break;
		if (piece.subarray(0, got).includes(0)) return false;
		at += got;
		const text = rest + piece.toString("latin1", 0, got);
		let from = 0;
		for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", from)) {
			line(text.slice(from, nl));
			from = nl + 1;
		}
		rest = text.slice(from);
		if (rest.length > PIECE_BYTES) {
			line(rest);
			rest = "";
		}
	}
	line(rest);
	return true;
}

interface FileScan {
	/** The part of the file that this command wrote: the whole file, or the bytes after the old ones. */
	run: RunScan;
	/** The count of the lines before that part. */
	headLines: number;
	/** true when the file has a command, a banner or a link error of a timing tool. */
	timingText: boolean;
	/** true when the file has a result line, in any part. */
	resultLine: boolean;
}

/** The scan of one file, or null for a file that is not a text file. mark is its state from before the command. */
function scanFile(path: string, mark: LogMark | undefined): FileScan | null {
	const fd = openSync(path, "r");
	try {
		const size = fstatSync(fd).size;
		// The command appended to the log only when the old bytes are still there: a log that was written again, also a
		// longer one, is read from the start.
		let old = 0;
		if (mark !== undefined && size > mark.size) {
			const tail = Buffer.alloc(Math.min(TAIL_BYTES, mark.size));
			const got = readSync(fd, tail, 0, tail.length, mark.size - tail.length);
			if (tailHash(tail.subarray(0, got)) === mark.tail) old = mark.size;
		}
		const head = runScanner();
		if (old > 0 && !eachLine(fd, 0, old, head.line)) return null;
		const run = runScanner();
		if (!eachLine(fd, old, size, run.line)) return null;
		const before = head.done();
		const after = run.done();
		return { run: after, headLines: old > 0 ? before.lines - 1 : 0, timingText: before.timingText || after.timingText, resultLine: before.resultLine || after.resultLine };
	} finally {
		closeSync(fd);
	}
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
 * to, only the new part counts. A log is read in pieces, whatever its size is, up to maxBytes. A file above maxBytes
 * with the name of a timing log is not read: it is in logs and in notRead, because the check cannot say that its
 * step has a result.
 */
export function timingStepFinding(root: string, sinceMs: number, before?: Map<string, LogMark>, maxBytes = MAX_BYTES): TimingStepFinding | null {
	// One entry for each log of a timing step without a result of this command.
	const failed: { path: string; problem: TimingStepFinding["problem"]; stale: boolean; noPaths: boolean; noDesign: boolean }[] = [];
	const results: string[] = [];
	const notRead: { path: string; bytes: number }[] = [];
	for (const file of filesChangedSince(root, sinceMs)) {
		const path = relative(root, file.path);
		// The step directories of a LibreLane run are read by the librelane adapter (operation read), not here.
		if (!checked(path)) continue;
		if (file.size > maxBytes) {
			if (TIMING_NAME.test(basename(path))) notRead.push({ path, bytes: file.size });
			continue;
		}
		let scan: FileScan | null;
		try {
			scan = scanFile(file.path, before?.get(file.path));
		} catch {
			continue;
		}
		if (scan === null) continue;
		const { run, headLines } = scan;
		if (run.result) {
			results.push(path);
			continue;
		}
		// A file with a summary line is the output of a timing tool, whatever its name is.
		if (!TIMING_NAME.test(basename(path)) && !scan.timingText && run.noPaths === null) continue;
		const at = (found: Found) => ({ path, line: found.index + 1 + headLines, text: found.text });
		if (run.noPaths !== null) {
			failed.push({ path, problem: at(run.noPaths), stale: false, noPaths: true, noDesign: false });
			continue;
		}
		const first = run.noDesign ?? run.error;
		failed.push({ path, problem: first ? at(first) : null, stale: scan.resultLine, noPaths: false, noDesign: run.noDesign !== null });
	}
	const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
	failed.sort(byPath);
	notRead.sort(byPath);
	// Next to a file with a result, only a log whose tool had no design is a finding: it is the log of another step.
	const shownLogs = results.length ? failed.filter((f) => f.noDesign) : failed;
	if (shownLogs.length === 0 && notRead.length === 0) return null;
	// The line of a log without a constrained path comes first: it tells more than an error line of another log.
	const noPaths = shownLogs.find((f) => f.noPaths);
	return {
		logs: [...shownLogs.map((f) => f.path), ...notRead.map((n) => n.path)].sort(),
		problem: noPaths?.problem ?? shownLogs.find((f) => f.problem)?.problem ?? null,
		...(shownLogs.some((f) => f.stale) ? { stale: true } : {}),
		...(noPaths ? { noPaths: true } : {}),
		...(results.length ? { results: results.sort() } : {}),
		...(notRead.length ? { notRead } : {}),
	};
}

/** The note for the agent. */
export function formatTimingStepFinding(f: TimingStepFinding): string {
	const unread = new Set((f.notRead ?? []).map((n) => n.path));
	const notRead = (f.notRead ?? []).slice(0, 4).map((n) => `- ${n.path}: not read (${(n.bytes / 1e6).toFixed(1)} MB, above the size limit of the check). The check does not know if this timing step has a result: read the end of the log (the slack lines, or the error of the tool).`);
	const logs = f.logs.filter((l) => !unread.has(l)).slice(0, 4).join(", ");
	if (!logs) {
		const rows = ["", `Simra timing check: not run. The command ended with exit code 0 and wrote the log of a timing step (${f.logs.slice(0, 4).join(", ")}), and the check did not read it.`, ...notRead];
		rows.push("Record this timing step as not run, not as passed, until the end of the log shows its slack lines. The openroad adapter, operation timing, makes the record of a timing log.");
		return rows.join("\n");
	}
	if (f.results?.length) {
		const rows = ["", `Simra timing check: not run for ${logs}. The command ended with exit code 0 and wrote a timing result (${f.results.slice(0, 4).join(", ")}), but the log of another timing step (${logs}) says that the tool had no design.`];
		if (f.problem) rows.push(`- ${f.problem.path}:${f.problem.line}: ${f.problem.text}`);
		rows.push(...notRead);
		rows.push(`The slack lines of ${f.results.slice(0, 4).join(", ")} are not a result of the step of ${logs}. Record that step as not run, not as passed. Find why the tool had no design (the netlist that it read, the name of the top module), run the step again, and check that its new log has slack lines. The openroad adapter, operation timing, makes the record of a timing log.`);
		return rows.join("\n");
	}
	const rows = ["", `Simra timing check: not run. The command ended with exit code 0 and wrote the log of a timing step (${logs}), but no file that it wrote has a slack ${f.noPaths ? "value" : "line"} of this run.`];
	if (f.problem) rows.push(`- ${f.problem.path}:${f.problem.line}: ${f.problem.text}`);
	if (f.stale) rows.push("- The slack lines in the log are from an older run: the last run in the log has none.");
	rows.push(...notRead);
	if (f.noPaths) {
		rows.push("- The timing tool found no constrained path: it made no timing check. A wns or a tns of 0 in such a log is not a result.");
		rows.push("Record this timing step as not run, not as passed. Find why no path has a constraint (the clock definition, the port name of the clock, the SDC file that the tool read), run the step again, and check that the new log has slack lines. The openroad adapter, operation timing, makes the record of a timing log.");
		return rows.join("\n");
	}
	rows.push("Record this timing step as not run, not as passed. Timing reports in the tree are from an earlier run. Find why the tool had no design (the netlist that it read, the name of the top module), run the step again, and check that the new log has slack lines. The openroad adapter, operation timing, makes the record of a timing log.");
	return rows.join("\n");
}
