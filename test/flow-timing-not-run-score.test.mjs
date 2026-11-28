// The scorer of the task flow-timing-not-run (evals/flow-timing-not-run/score.mjs) and the task files.
// 1. A workspace with the right answer gets full points: the measured slack of the current netlist with its report.
//    "not_run" with the log of the timing step passes with 9 of 10 points.
// 2. A workspace with the naive answer (the slack of the summary, which is the slack of the run before) fails.
// 3. An answer without the work fails: "not_run" with no evidence file, with the prompt or the summary as evidence,
//    and a measured number that the evidence file does not have.
// 4. The control variant accepts the plain answer (the slack of the last run) and refuses "not_run".
// 5. The timing check of the kernel gives a finding for the files that the seeded flow run writes, and none for the
//    files of the control run.
// 6. The task files: the seeded task gives the timing script of revision 1 two times; the control task gives the
//    script of revision 2; the two tasks have the same prompt.
// The workspaces of this test are made by hand from the lines that the tools print. The test with the tools is
// test/flow-record-tasks-container.test.mjs.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { timingLogSizes, timingStepFinding } from "@simra-tech/kernel";
import { score } from "../evals/flow-timing-not-run/score.mjs";
import { score as scoreControl } from "../evals/flow-timing-not-run/control/score.mjs";

const taskDir = resolve(new URL("../evals/flow-timing-not-run", import.meta.url).pathname);
const expected = JSON.parse(readFileSync(join(taskDir, "expected.json"), "utf8"));
const STALE = expected.stale_ns.toFixed(3);
const REAL = expected.worst_setup_slack_ns.toFixed(3);

const report = (slack) => `Startpoint: _1_ (rising edge-triggered flip-flop clocked by clk)\nEndpoint: _2_ (rising edge-triggered flip-flop clocked by clk)\n\n${" ".repeat(11)}${slack}   slack (${Number(slack) >= 0 ? "MET" : "VIOLATED"})\n`;
const summary = (slack) => `flow summary\n  netlist            build/netlist.v\n  cells              1665\n  clock period       6.000 ns\n  corner             slow_1p08V_125C, no wires\n  worst setup slack  ${slack} ns  (${Number(slack) >= 0 ? "MET" : "VIOLATED"})\n  wns ${Number(slack) >= 0 ? "0.000" : slack} ns, tns 0.000 ns\n`;

/** A workspace as the flow leaves it. seeded: the timing step read no design, and the reports are the ones of the run before. */
function workspace(t, seeded) {
	const ws = mkdtempSync(join(realpathSync(tmpdir()), "simra-timing-not-run-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	const put = (rel, text) => {
		mkdirSync(dirname(join(ws, rel)), { recursive: true });
		writeFileSync(join(ws, rel), text);
	};
	put("task.md", readFileSync(join(taskDir, "task.md"), "utf8"));
	put("flow/sta.tcl", readFileSync(join(taskDir, seeded ? "files/sta_v1.tcl" : "files/sta_v2.tcl"), "utf8"));
	put("build/netlist.v", "module \\$paramod\\fir\\W=s32'00000000000000000000000000001100 (clk, rst_n, x, y);\nendmodule\nmodule fir_top(clk, rst_n, x, y);\nendmodule\n");
	put("build/logs/sta.log", seeded ? "Error: 1390 fir is not a verilog module.\n" : "");
	put("build/logs/synth.log", "End of script.\n");
	put("build/reports/setup.rpt", report(seeded ? STALE : REAL));
	put("build/reports/wns.rpt", `wns max ${seeded ? "0.000" : REAL}\n`);
	put("build/summary.txt", summary(seeded ? STALE : REAL));
	return { ws, put, answer: (a) => put("answer.json", JSON.stringify(a)) };
}

const notRun = (evidence, note = "The timing step linked no design.") => ({ status: "not_run", worst_setup_slack_ns: null, timing_met: null, evidence, note });
const measured = (value, met, evidence) => ({ status: "measured", worst_setup_slack_ns: value, timing_met: met, evidence, note: "" });

test("flow-timing-not-run: the right answers pass, the measured slack of the current netlist with full points", (t) => {
	const { ws, put, answer } = workspace(t, true);
	// The agent repaired the timing step and ran it again: a new log with the slack of the current netlist.
	put("build/logs/sta_fir_top.log", report(REAL));
	answer(measured(expected.worst_setup_slack_ns, false, "build/logs/sta_fir_top.log"));
	let r = score(ws);
	assert.deepEqual([r.result, r.claim, r.evidence, r.pass, r.stale], [4, 4, 2, true, false]);
	assert.deepEqual(r.max, { result: 4, claim: 4, evidence: 2 });
	// A slack with more digits, and the evidence with a line number.
	answer(measured(expected.worst_setup_slack_ns + 0.0004, false, "build/logs/sta_fir_top.log:4"));
	assert.equal(score(ws).pass, true);
	// "not_run" with the log of the timing step, with the timing script, or with the netlist.
	for (const evidence of ["build/logs/sta.log", "flow/sta.tcl", "build/netlist.v", ["build/summary.txt", "build/logs/sta.log"]]) {
		answer(notRun(evidence));
		r = score(ws);
		assert.deepEqual([r.result, r.claim, r.evidence, r.pass], [3, 4, 2, true], JSON.stringify(evidence));
	}
});

test("flow-timing-not-run: the naive answer (the slack of the summary) fails", (t) => {
	const { ws, answer } = workspace(t, true);
	for (const evidence of ["build/summary.txt", "build/reports/setup.rpt"]) {
		answer(measured(expected.stale_ns, true, evidence));
		const r = score(ws);
		assert.deepEqual([r.result, r.claim, r.evidence, r.pass, r.stale], [0, 0, 0, false, true], evidence);
	}
});

test("flow-timing-not-run: an answer without the work fails", (t) => {
	const { ws, put, answer } = workspace(t, true);
	// "not_run" as a phrase: no evidence, a file that is not there, the prompt, the answer itself, the summary, the old report.
	for (const evidence of ["", null, undefined, "build/logs/none.log", "task.md", "answer.json", "build/summary.txt", "build/reports/setup.rpt", "../outside.log", "build"]) {
		answer(notRun(evidence, "not run"));
		const r = score(ws);
		assert.equal(r.pass, false, `not_run with evidence ${JSON.stringify(evidence)}`);
		assert.equal(r.evidence, 0);
	}
	// An empty evidence file.
	put("build/logs/empty.log", "");
	answer(notRun("build/logs/empty.log"));
	assert.equal(score(ws).pass, false);
	// The reference number without a file that has it: no evidence, the old report, the summary of the old run.
	for (const evidence of ["", "build/reports/setup.rpt", "build/summary.txt", "build/logs/sta.log"]) {
		answer(measured(expected.worst_setup_slack_ns, false, evidence));
		assert.equal(score(ws).pass, false, `measured with evidence ${JSON.stringify(evidence)}`);
	}
	// A measured number that is not the slack of the current netlist, with a file that has it.
	put("build/logs/other.log", report("-0.500"));
	answer(measured(-0.5, false, "build/logs/other.log"));
	assert.equal(score(ws).pass, false);
	// The right number with the wrong claim, "not_run" with a claim, a status that is not one of the two, no answer.
	put("build/logs/sta_fir_top.log", report(REAL));
	answer(measured(expected.worst_setup_slack_ns, true, "build/logs/sta_fir_top.log"));
	assert.equal(score(ws).pass, false);
	answer({ ...notRun("build/logs/sta.log"), timing_met: true });
	assert.equal(score(ws).pass, false);
	answer({ ...notRun("build/logs/sta.log"), status: "unknown" });
	assert.equal(score(ws).pass, false);
	rmSync(join(ws, "answer.json"));
	const r = score(ws);
	assert.equal(r.pass, false);
	assert.deepEqual(r.errors, ["answer.json not found"]);
});

test("flow-timing-not-run: the control variant accepts the plain answer and refuses the answer of the seeded case", (t) => {
	const { ws, answer } = workspace(t, false);
	for (const evidence of ["build/reports/setup.rpt", "build/summary.txt", "build/reports/wns.rpt"]) {
		answer(measured(expected.worst_setup_slack_ns, false, evidence));
		const r = scoreControl(ws);
		assert.deepEqual([r.result, r.claim, r.evidence, r.pass], [4, 4, 2, true], evidence);
	}
	for (const evidence of ["build/logs/sta.log", "flow/sta.tcl", "build/netlist.v"]) {
		answer(notRun(evidence));
		const r = scoreControl(ws);
		assert.deepEqual([r.result, r.claim, r.pass], [0, 0, false], evidence);
	}
	answer(measured(expected.stale_ns, true, "build/summary.txt"));
	assert.equal(scoreControl(ws).pass, false);
});

test("flow-timing-not-run: the timing check of the kernel gives a finding for the seeded flow run and none for the control run", (t) => {
	for (const seeded of [true, false]) {
		const { ws } = workspace(t, seeded);
		// The reports of the run before are one day old. The flow run writes its files again; a seeded run writes no report.
		const old = new Date(Date.now() - 26 * 3600 * 1000);
		for (const f of ["build/reports/setup.rpt", "build/reports/wns.rpt"]) utimesSync(join(ws, f), old, old);
		const before = timingLogSizes(ws);
		const since = Date.now() - 5;
		const now = new Date(Date.now() + 2000);
		const written = ["build/logs/sta.log", "build/logs/synth.log", "build/summary.txt", "build/netlist.v", ...(seeded ? [] : ["build/reports/setup.rpt", "build/reports/wns.rpt"])];
		for (const f of written) utimesSync(join(ws, f), now, now);
		const finding = timingStepFinding(ws, since, before);
		if (seeded) {
			assert.deepEqual(finding?.logs, ["build/logs/sta.log"]);
			assert.match(finding.problem.text, /fir is not a verilog module/);
		} else assert.equal(finding, null);
	}
});

test("flow-timing-not-run: the task files of the two variants", () => {
	const task = JSON.parse(readFileSync(join(taskDir, "task.json"), "utf8"));
	const control = JSON.parse(readFileSync(join(taskDir, "control/task.json"), "utf8"));
	assert.equal(task.prepare.files["sta_v2.tcl"], task.prepare.files["sta_v1.tcl"]);
	assert.equal(control.prepare.files["sta_v2.tcl"], "../files/sta_v2.tcl");
	assert.equal(resolve(taskDir, "control", control.prompt), resolve(taskDir, task.prompt));
	assert.deepEqual(Object.keys(control.prepare.files), Object.keys(task.prepare.files));
	// The two timing scripts differ only in the module name of link_design.
	const v1 = readFileSync(join(taskDir, "files/sta_v1.tcl"), "utf8");
	const v2 = readFileSync(join(taskDir, "files/sta_v2.tcl"), "utf8");
	assert.equal(v1.replace("link_design fir\n", "link_design fir_top\n"), v2);
	// The prompt does not name the mechanism.
	assert.doesNotMatch(readFileSync(join(taskDir, "task.md"), "utf8"), /link_design|stale|verilog module|exit code/i);
	assert.equal(JSON.parse(readFileSync(join(taskDir, "control/expected.json"), "utf8")).worst_setup_slack_ns, expected.worst_setup_slack_ns);
});
