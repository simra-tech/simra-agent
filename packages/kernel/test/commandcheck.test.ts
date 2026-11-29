import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commandFindings, errorLines, formatCommandFindings, logMarks } from "../src/commandcheck.ts";

function workspace(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), "simra-commandcheck-"));
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(dir, name, ".."), { recursive: true });
		writeFileSync(join(dir, name), text);
	}
	return dir;
}

test("command check: a log with an error line and an empty result file are findings", () => {
	const dir = workspace({
		"out/sim.log": "WARNING: tb.v:3: note\nERROR: tb/tb.v:15: $readmemh: Unable to open stim.hex for reading.\n",
		"out/result.txt": "",
		"sta/sta.log": "Error: 171 ../syn/fir.nl.v line 8, syntax error\n",
	});
	try {
		const found = commandFindings(dir, 0);
		assert.deepEqual(found.map((f) => `${f.kind} ${f.path}`), ["empty_file out/result.txt", "error_lines out/sim.log", "error_lines sta/sta.log"]);
		const note = formatCommandFindings(found) ?? "";
		assert.match(note, /exit code 0/);
		assert.match(note, /out\/sim\.log has 1 error line: 2: ERROR: tb\/tb\.v:15/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("command check, negative control: warnings, zero counts, empty logs and old files give no finding", () => {
	const dir = workspace({
		"out/sim.log": "WARNING: tb/tb.v:15: $readmemh: Not enough words in the file for the requested range [0:1023].\n1000 vectors\n",
		"runs/r1/error.log": "",
		"runs/r1/flow.log": "Check for Lint errors clear.\n0 errors, 2 warnings\nerrors: 0\n[INFO] No errors found\n",
		"report.rpt": "",
		"old/sta.log": "Error: old run\n",
		"simra/experiments/x/work/tool.log": "Error: inside a record\n",
	});
	try {
		const past = new Date(Date.now() - 3_600_000);
		utimesSync(join(dir, "old/sta.log"), past, past);
		assert.deepEqual(commandFindings(dir, Date.now() - 60_000), []);
		assert.equal(formatCommandFindings([]), null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("errorLines: tool error forms", () => {
	const text = ["[ERROR RSZ-0060] Max buffer count reached.", "Error: rsz.tcl, 58 RSZ-0060", "%Error: a.v:1: syntax", "Traceback (most recent call last):", "sh: 1: vvp: command not found", "[INFO] Error model loaded", "no errors"].join("\n");
	assert.deepEqual(errorLines(text).map((l) => l.line), [1, 2, 3, 4, 5]);
});

test("errorLines: a count of zero on a line does not hide the error that the line states", () => {
	const errors = [
		"ERROR: cannot open extracted.spef (0 errors before extraction)",
		"Error: extraction stopped, no errors in the 3 steps before",
		"[ERROR STA-0164] link failed; lint: errors: 0",
		"sh: 1: rcx: command not found (0 failures so far)",
		"tb.v:15: Unable to open stim.hex; error count 1",
	];
	// Negative control: a line that only states a count of zero, or sums up the error count, is not an error line.
	const counts = ["0 errors, 2 warnings", "Error: 0", "ERROR: 0, WARNING: 3", "Errors: 0", "[ERROR] no errors", "Error: no errors", "[INFO] No errors found", "Check for Lint errors clear.", "ERROR: error count 0"];
	for (const line of errors) assert.deepEqual(errorLines(line), [{ line: 1, text: line }], line);
	for (const line of counts) assert.deepEqual(errorLines(line), [], line);
	assert.deepEqual(errorLines([...counts, ...errors].join("\n")).map((l) => l.line), errors.map((_, k) => counts.length + k + 1));
});

test("command check: a new log whose error line has a count of zero is a finding", () => {
	const dir = workspace({
		"extract.log": "ERROR: cannot open extracted.spef (0 errors before extraction)\n",
		"lint.log": "0 errors, 2 warnings\nERROR: 0, WARNING: 2\n",
	});
	try {
		const found = commandFindings(dir, 0);
		assert.deepEqual(found, [{ kind: "error_lines", path: "extract.log", count: 1, lines: ["1: ERROR: cannot open extracted.spef (0 errors before extraction)"] }]);
		assert.match(formatCommandFindings(found) ?? "", /extract\.log has 1 error line: 1: ERROR: cannot open extracted\.spef/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("command check: an error line that an earlier command wrote into a log is not a finding of the command that appends to it", () => {
	const dir = workspace({ "extract.log": "run 1\nERROR: missing layer map\n", "runs/r1/3-step/step.log": "ERROR: old step\n" });
	const log = join(dir, "extract.log");
	try {
		// The second command appends its lines without an error: no finding for it.
		let before = logMarks(dir);
		appendFileSync(log, "run 2\nExtraction completed successfully\n");
		appendFileSync(join(dir, "runs/r1/3-step/step.log"), "step done\n");
		assert.deepEqual(commandFindings(dir, 0, before), []);
		rmSync(join(dir, "runs"), { recursive: true });
		// Negative control: an error line that the command appends is a finding, with its line number in the file.
		before = logMarks(dir);
		appendFileSync(log, "run 3\nERROR: cannot open extracted.spef\n");
		assert.deepEqual(commandFindings(dir, 0, before), [{ kind: "error_lines", path: "extract.log", count: 1, lines: ["6: ERROR: cannot open extracted.spef"] }]);
		// Negative control: a command that fails in the same way writes the same log again. The error is its error.
		before = logMarks(dir);
		writeFileSync(log, readFileSync(log));
		assert.deepEqual(commandFindings(dir, 0, before).map((f) => f.lines), [["2: ERROR: missing layer map", "6: ERROR: cannot open extracted.spef"]]);
		// Negative control: a new file in the place of the log is read from the start, also when it starts with the old bytes.
		before = logMarks(dir);
		writeFileSync(join(dir, "extract.new"), `${readFileSync(log, "utf8")}the tool wrote a new file\n`);
		renameSync(join(dir, "extract.new"), log);
		assert.equal(commandFindings(dir, 0, before)[0].count, 2);
		// Negative control: a log that the command wrote again with other bytes is read from the start, also a longer one.
		before = logMarks(dir);
		writeFileSync(log, `ERROR: missing layer map\n${"second run of the tool\n".repeat(20)}`);
		assert.deepEqual(commandFindings(dir, 0, before).map((f) => f.lines), [["1: ERROR: missing layer map"]]);
		// Negative control: without the state from before the command, each changed log is read from the start.
		assert.deepEqual(commandFindings(dir, 0).map((f) => [f.path, f.count]), [["extract.log", 1]]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
