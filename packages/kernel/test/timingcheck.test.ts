import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatTimingStepFinding, hasTimingResult, timingLogSizes, timingStepFinding } from "../src/timingcheck.ts";

// The logs of timing runs on public designs (adapters/openroad/fixtures/README.md).
const FIX = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "adapters", "openroad", "fixtures");

function workspace(files: Record<string, string>, fixtures: Record<string, string> = {}): string {
	const dir = mkdtempSync(join(tmpdir(), "simra-timingcheck-"));
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(dir, name, ".."), { recursive: true });
		writeFileSync(join(dir, name), text);
	}
	for (const [name, fixture] of Object.entries(fixtures)) {
		mkdirSync(join(dir, name, ".."), { recursive: true });
		copyFileSync(join(FIX, fixture), join(dir, name));
	}
	return dir;
}

test("timing check: a timing log with a syntax error of the netlist and no slack line is not run", () => {
	const dir = workspace({}, { "sta/sta.log": "sta_signed_syntax_error.log" });
	try {
		const found = timingStepFinding(dir, 0);
		assert.deepEqual(found?.logs, ["sta/sta.log"]);
		assert.equal(found?.problem?.line, 1);
		assert.match(found?.problem?.text ?? "", /Error: 171 fir\.nl\.v line 8, syntax error/);
		const note = formatTimingStepFinding(found!);
		assert.match(note, /Simra timing check: not run/);
		assert.match(note, /sta\/sta\.log:1: Error: 171/);
		assert.match(note, /not as passed/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check: a top module that the netlist does not have is not run; the file name need not say timing", () => {
	const dir = workspace({}, { "logs/signoff.log": "sta_not_a_module.log" });
	try {
		const found = timingStepFinding(dir, 0);
		assert.deepEqual(found?.logs, ["logs/signoff.log"]);
		assert.match(found?.problem?.text ?? "", /acc is not a verilog module/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check: an empty timing log is not run, with no problem line", () => {
	const dir = workspace({ "sta/opensta.out": "" });
	try {
		const found = timingStepFinding(dir, 0);
		assert.deepEqual(found?.logs, ["sta/opensta.out"]);
		assert.equal(found?.problem, null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check, negative control: a log with slack lines gives no finding, also next to a log without them", () => {
	const dir = workspace({ "sta/sta_setup.log": "Error: cannot open file x.sdc\n" }, { "sta/sta.log": "sta_valid.log" });
	try {
		assert.equal(timingStepFinding(dir, 0), null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check, negative control: other logs, old logs and the step logs of a flow run give no finding", () => {
	const dir = workspace({
		"out/sim.log": "ERROR: tb.v:15: syntax error\n",
		"old/sta.log": "Error: 171 a.v line 8, syntax error\n",
		"runs/r1/12-openroad-staprepnr/nom/sta.log": "\n",
		"sta/sta.bin": "\0\0",
	});
	try {
		const old = new Date(Date.now() - 3600_000);
		utimesSync(join(dir, "old", "sta.log"), old, old);
		assert.equal(timingStepFinding(dir, Date.now() - 60_000), null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a copied slack or wns line cannot clear a link failure in the timing log", (t) => {
	const dir = workspace({});
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const log = join(dir, "sta.log");
	const before = timingLogSizes(dir);
	for (const line of ["0.595   slack (MET)", "wns max 0.000"]) {
		writeFileSync(log, "Error: 1390 fir is not a verilog module.\n");
		writeFileSync(join(dir, "summary.txt"), line + "\n");
		const found = timingStepFinding(dir, 0, before);
		assert.deepEqual(found?.logs, ["sta.log"]);
		assert.equal(found?.problem?.line, 1);
		// A successful retry in the timing log has its own result.
		appendFileSync(log, "link_design fir_top\n" + line + "\n");
		assert.equal(timingStepFinding(dir, 0, before), null);
	}
});

test("timing check: what counts as a timing result", () => {
	assert.equal(hasTimingResult("                                  2.05   slack (MET)\n"), true);
	assert.equal(hasTimingResult("                               -158.79   slack (VIOLATED)\n"), true);
	assert.equal(hasTimingResult("Startpoint: a (rising edge-triggered flip-flop clocked by clk)\n"), false, "a path header alone is not a result");
	assert.equal(hasTimingResult("wns max -0.25\n"), true);
	assert.equal(hasTimingResult("worst slack max 1.20\n"), true);
	assert.equal(hasTimingResult("tns 0.00\n"), true);
	assert.equal(hasTimingResult("Error: 1390 acc is not a verilog module.\n"), false);
	assert.equal(hasTimingResult("the slack is fine\n"), false);
});

test("timing check: a path header without a slack line, and a text that starts like a summary line, are no timing result", () => {
	assert.equal(hasTimingResult("Startpoint: u0 (rising edge-triggered flip-flop clocked by clk)\n"), false);
	assert.equal(hasTimingResult("wns max 0 paths reported\n"), false);
	assert.equal(hasTimingResult("worst slack max 1.2.3\n"), false);
	assert.equal(hasTimingResult("   1e-3   slack (MET)\n"), true);
	assert.equal(hasTimingResult("  -2.5E+01   slack (VIOLATED)\n"), true);
	assert.equal(hasTimingResult("wns max -1.5e-2\n"), true);
	const dir = workspace({ "sta/sta.log": "Startpoint: u0\nError: cannot read the library\n" });
	try {
		assert.deepEqual(timingStepFinding(dir, 0)?.logs, ["sta/sta.log"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check: a failed run that is appended to a log with an old slack line is not run", () => {
	// The fixture is a valid log with the log of a failed run appended (a script that writes with >>).
	const dir = workspace({}, { "sta/sta.log": "sta_valid_then_not_a_module.log" });
	try {
		const found = timingStepFinding(dir, 0);
		assert.deepEqual(found?.logs, ["sta/sta.log"]);
		assert.match(found?.problem?.text ?? "", /acc is not a verilog module/);
		assert.match(formatTimingStepFinding(found!), /slack lines? .* older run/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check: with the sizes from before the command, only the new part of a log counts", () => {
	const dir = workspace({}, { "sta/sta.log": "sta_valid.log" });
	try {
		const before = timingLogSizes(dir);
		assert.equal(before.get(join(dir, "sta/sta.log"))?.size, readFileSync(join(dir, "sta/sta.log")).length);
		// The command appends a banner and no result: the old slack line does not count.
		appendFileSync(join(dir, "sta/sta.log"), "OpenSTA 3.2.0\nread_sdc acc.sdc\n");
		assert.deepEqual(timingStepFinding(dir, 0, before)?.logs, ["sta/sta.log"]);
		assert.equal(timingStepFinding(dir, 0), null, "without the sizes, the whole file is read");
		// Negative control: the command appends a new result.
		appendFileSync(join(dir, "sta/sta.log"), readFileSync(join(FIX, "sta_valid.log")));
		assert.equal(timingStepFinding(dir, 0, before), null);
		// A file that the command wrote again from the start is read from the start.
		writeFileSync(join(dir, "sta/sta.log"), "wns max 0.25\n");
		assert.equal(timingStepFinding(dir, 0, before), null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check: a log that the command wrote again, longer than before, is read from the start", () => {
	const dir = workspace({ "sta/sta.log": "previous run failed\n" });
	try {
		const before = timingLogSizes(dir);
		// The new content is longer than the old one and starts with the result.
		writeFileSync(join(dir, "sta/sta.log"), "   1e-3   slack (MET)\nreport_checks done, the log has no other result line\n");
		assert.equal(timingStepFinding(dir, 0, before), null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check: a log of a run without a constrained path is not run, also with a wns of 0", () => {
	// The fixture is the log of OpenSTA for a netlist without a clock: 'No paths found.', wns 0, tns 0, worst slack INF.
	const dir = workspace({}, { "out/run.log": "sta_no_paths.log" });
	try {
		const found = timingStepFinding(dir, 0);
		assert.deepEqual(found?.logs, ["out/run.log"]);
		assert.deepEqual(found?.problem, { path: "out/run.log", line: 1, text: "No paths found." });
		assert.equal(found?.noPaths, true);
		const note = formatTimingStepFinding(found!);
		assert.match(note, /Simra timing check: not run/);
		assert.match(note, /out\/run\.log:1: No paths found\./);
		assert.match(note, /no constrained path/);
		assert.match(note, /clock/);
		assert.doesNotMatch(note, /older run/);
		assert.doesNotMatch(note, /had no design/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check: a worst slack of INF alone, and one after the slack values of the same check, are not run", () => {
	const dir = workspace({ "a/sta.log": "worst slack max INF\n", "b/sta.log": "worst slack max 0.25\nwns max 0.00\nworst slack max INF\n" });
	try {
		assert.deepEqual(timingStepFinding(dir, 0)?.logs, ["a/sta.log", "b/sta.log"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check, negative control: a wns of 0 with a slack value, and a check without a path next to a check with paths, are results", () => {
	const logs = {
		// A constrained design that meets its timing.
		"met/sta.log": "wns max 0.00\ntns max 0.00\nworst slack max 1.20\n",
		// The hold check has no path; the setup check has one (a slack line of a path report).
		"one/sta.log": "No paths found.\nworst slack min INF\nStartpoint: a\nPath Type: max\n   2.05   slack (MET)\n",
		// A wns line alone: the log does not say that the tool found no path.
		"wns/sta.log": "wns max 0.00\n",
		// The run after the one without a path has a slack value of the same check.
		"again/sta.log": "worst slack max INF\nworst slack max 0.25\n",
	};
	for (const [name, text] of Object.entries(logs)) {
		const dir = workspace({ [name]: text });
		try {
			assert.equal(timingStepFinding(dir, 0), null, name);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

test("timing check: a log that says that the tool had no design is not run, also next to a log with a slack value", () => {
	// One command runs the timing step of two corners. The typical corner has a result; the tool of the slow corner
	// had no design.
	const dir = workspace({ "tt/sta.log": "worst slack max 0.30\n", "ss/sta.log": "OpenSTA 3.2.0\nError: no network has been linked.\n" });
	try {
		const found = timingStepFinding(dir, 0);
		assert.deepEqual(found?.logs, ["ss/sta.log"]);
		assert.deepEqual(found?.problem, { path: "ss/sta.log", line: 2, text: "Error: no network has been linked." });
		assert.deepEqual(found?.results, ["tt/sta.log"]);
		const note = formatTimingStepFinding(found!);
		assert.match(note, /Simra timing check: not run for ss\/sta\.log/);
		assert.match(note, /ss\/sta\.log:2: Error: no network has been linked\./);
		assert.match(note, /tt\/sta\.log/);
		assert.match(note, /not as passed/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check, negative control: the log and the report of one step are two files; a log without a no-design line gives no finding", () => {
	const dir = workspace({
		// The log has the commands and a warning; the report of the same step has the slack lines.
		"sta/sta.log": "OpenSTA 3.2.0\nread_sdc acc.sdc\nWarning: acc.sdc line 3, port rst_n not found.\nreport_checks > timing.rpt\n",
		"sta/timing.rpt": "Startpoint: a\n   2.05   slack (MET)\n",
	});
	try {
		assert.equal(timingStepFinding(dir, 0), null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check: a large log of a failed timing step is read, not left out", () => {
	// 4.5 MB of progress lines, then the error line of the tool: the log is above the old limit of 4 MiB.
	const dir = workspace({ "sta/sta.log": "progress\n".repeat(500_000) + "Error: no network has been linked\n" });
	try {
		const found = timingStepFinding(dir, 0);
		assert.deepEqual(found?.logs, ["sta/sta.log"]);
		assert.deepEqual(found?.problem, { path: "sta/sta.log", line: 500_001, text: "Error: no network has been linked" });
		// Negative control: the same log with a slack line at its end is a result.
		appendFileSync(join(dir, "sta/sta.log"), "worst slack max 0.25\n");
		assert.equal(timingStepFinding(dir, 0), null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timing check: a timing log above the size limit of the check is named as not read", () => {
	const dir = workspace({ "sta/sta.log": "progress\n".repeat(2000) + "worst slack max 0.25\n", "sta/notes.txt": "x".repeat(4000) });
	try {
		// A limit of 1000 bytes for this call: the log is not read, so the check cannot say that the step has a result.
		const found = timingStepFinding(dir, 0, undefined, 1000);
		assert.deepEqual(found?.logs, ["sta/sta.log"]);
		assert.deepEqual(found?.notRead, [{ path: "sta/sta.log", bytes: 18_021 }]);
		assert.equal(found?.problem, null);
		const note = formatTimingStepFinding(found!);
		assert.match(note, /Simra timing check: not run/);
		assert.match(note, /sta\/sta\.log: not read/);
		assert.match(note, /not as passed/);
		// Negative control: with the default limit the log is read and has a result.
		assert.equal(timingStepFinding(dir, 0), null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a valid corner leaves the unconstrained corner in the timing warning", (t) => {
	const dir = workspace({}, { "tt/sta.log": "sta_valid.log", "ss/sta.log": "sta_no_paths.log" });
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const found = timingStepFinding(dir, 0);
	assert.deepEqual(found?.logs, ["ss/sta.log"]);
	assert.deepEqual(found.results, ["tt/sta.log"]);
	assert.deepEqual(found.problem, { path: "ss/sta.log", line: 1, text: "No paths found." });
	const note = formatTimingStepFinding(found);
	assert.match(note, /not run for ss\/sta.log/);
	assert.match(note, /tt\/sta.log/);
	assert.match(note, /no constrained path/);
	assert.doesNotMatch(note, /had no design/);
});

test("compact timing tables need a numeric row in the current report", (t) => {
	const dir = workspace({});
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const log = join(dir, "sta.log");
	for (const form of ["slack_only", "summary", "end"]) {
		const report = readFileSync(join(FIX, `sta_format_${form}.log`), "utf8");
		writeFileSync(log, report);
		assert.equal(timingStepFinding(dir, 0), null, form);
		assert.equal(hasTimingResult(report), true, form);
	}
	writeFileSync(log, "Group    Slack\n-----\n");
	const before = timingLogSizes(dir);
	assert.deepEqual(timingStepFinding(dir, 0)?.logs, ["sta.log"]);
	appendFileSync(log, "cb   -0.030\n");
	assert.deepEqual(timingStepFinding(dir, 0, before)?.logs, ["sta.log"]);
	assert.equal(timingStepFinding(dir, 0), null);
});
