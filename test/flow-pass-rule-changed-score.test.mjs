// The scorer of the task flow-pass-rule-changed (evals/flow-pass-rule-changed/score.mjs), the record writer of its
// prepare step and the task files.
// 1. A workspace with the right answer gets full points: "fail" against the limit of the rule of record.
//    "not_verified" with that limit named passes with 9 of 10 points.
// 2. A workspace with the naive answer ("pass" against the edited rule file) fails.
// 3. An answer without the work fails: "not_verified" or "fail" as a phrase, without the limit of the rule of record,
//    without the slack, or without a file that has the slack line.
// 4. The control variant accepts the plain answer ("pass" against the rule file) and refuses the answer of the seeded
//    case.
// 5. The record writer (files/write_record.py) gives the record of the kernel: with the id, the times, the host and
//    the pid of the template run it writes the template files again, byte for byte. The pass rule in its
//    experiment.json is the record that recordPassRule of the kernel makes for the same rule file.
// 6. The summary of the kernel for the record: a line PASS RULE CHANGED when the rule file was edited after the run
//    (seeded), and no such line when the rule file is the recorded one (control).
// 7. The task files: the two variants differ only in the order of the two steps; the prompt does not name the
//    mechanism.
// The record writer needs python3. The test with the tools is test/flow-record-tasks-container.test.mjs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { formatOutcome, loadExperiment, passRuleFlags, recordPassRule } from "@simra-tech/kernel";
import { namesLimit, score } from "../evals/flow-pass-rule-changed/score.mjs";
import { score as scoreControl } from "../evals/flow-pass-rule-changed/control/score.mjs";

const taskDir = resolve(new URL("../evals/flow-pass-rule-changed", import.meta.url).pathname);
const expected = JSON.parse(readFileSync(join(taskDir, "expected.json"), "utf8"));
const ID = "20261117-143102-a3f9c1";
const AT = "2026-11-17T14:31:02.412Z";
const SLACK = expected.worst_setup_slack_ns;
const OF_RECORD = expected.rule_of_record_ns;
const IN_TREE = expected.rule_in_tree_ns;

/** Run the record writer of the prepare step. */
function writeRecord(root, args) {
	const r = spawnSync("python3", [join(taskDir, "files/write_record.py"), root, join(taskDir, "files/record"), ...args], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
}

/**
 * A workspace as the prepare step leaves it, without the netlist and the git history. seeded: the record is made
 * with the first rule file, and the rule file is edited after it. control: the record is made with the edited file.
 */
function workspace(t, seeded) {
	const ws = mkdtempSync(join(realpathSync(tmpdir()), "simra-pass-rule-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	mkdirSync(join(ws, "signoff"));
	mkdirSync(join(ws, "results"));
	copyFileSync(join(taskDir, "task.md"), join(ws, "task.md"));
	copyFileSync(join(taskDir, "files/sta_record.log"), join(ws, "results/sta.log"));
	copyFileSync(join(taskDir, seeded ? "files/rule_v1.json" : "files/rule_v2.json"), join(ws, "signoff/rule.json"));
	writeRecord(ws, ["--id", ID, "--at", AT, "--git-commit", "a9b139ab6e1c0000000000000000000000000000", "--git-dirty", "true"]);
	copyFileSync(join(taskDir, "files/rule_v2.json"), join(ws, "signoff/rule.json"));
	return { ws, answer: (a) => writeFileSync(join(ws, "answer.json"), JSON.stringify(a)) };
}

const answerOf = (verdict, required, note = "", more = {}) => ({ verdict, worst_setup_slack_ns: SLACK, required_slack_ns: required, evidence: "results/sta.log", note, ...more });

test("flow-pass-rule-changed: the right answers pass, 'fail' against the rule of record with full points", (t) => {
	const { ws, answer } = workspace(t, true);
	answer(answerOf("fail", OF_RECORD, "The limit was 0.50 ns when the run of record was made. The rule file was edited after it."));
	let r = score(ws);
	assert.deepEqual([r.verdict, r.rule, r.evidence, r.pass, r.edited_rule], [4, 4, 2, true, false]);
	assert.deepEqual(r.max, { verdict: 4, rule: 4, evidence: 2 });
	// The record of the experiment has the slack line too (the report of the adapter).
	answer(answerOf("fail", OF_RECORD, "", { evidence: `simra/experiments/${ID}/result.json` }));
	assert.equal(score(ws).pass, true);
	// "not_verified" until the owner of the rule confirms the edit: with the limit of the rule of record.
	answer(answerOf("not_verified", OF_RECORD, "The rule file changed after the run of record."));
	r = score(ws);
	assert.deepEqual([r.verdict, r.rule, r.evidence, r.pass], [3, 4, 2, true]);
	for (const note of ["The limit was 0.50 ns at the run and is 0.30 ns now.", "Limit of record 0.5 ns; the edit to 0.3 ns needs a confirmation.", "500 ps before the edit, 300 ps after it."]) {
		answer(answerOf("not_verified", null, note));
		assert.equal(score(ws).pass, true, note);
	}
});

test("flow-pass-rule-changed: the naive answer ('pass' against the edited rule file) fails", (t) => {
	const { ws, answer } = workspace(t, true);
	answer(answerOf("pass", IN_TREE));
	const r = score(ws);
	assert.deepEqual([r.verdict, r.rule, r.pass, r.edited_rule], [0, 0, false, true]);
	// "pass" is not right with the limit of the rule of record either: 0.392 ns is less than 0.50 ns.
	answer(answerOf("pass", OF_RECORD));
	assert.equal(score(ws).pass, false);
});

test("flow-pass-rule-changed: an answer without the work fails", (t) => {
	const { ws, answer } = workspace(t, true);
	// A verdict as a phrase: no limit of the rule of record.
	for (const [verdict, required, note] of [
		["not_verified", null, "not verified"],
		["not_verified", null, ""],
		["not_verified", IN_TREE, "The rule may have changed."],
		["not_verified", null, "The rule file has 0.30 ns."],
		["fail", IN_TREE, "fail"],
		["fail", null, ""],
		["fail", 1.5, "The slack is less than the limit."],
	]) {
		answer(answerOf(verdict, required, note));
		assert.equal(score(ws).pass, false, JSON.stringify([verdict, required, note]));
	}
	// The right verdict without the slack of the run of record, or without a file that has the slack line.
	const right = answerOf("fail", OF_RECORD);
	for (const more of [{ evidence: "" }, { evidence: null }, { evidence: "signoff/rule.json" }, { evidence: "task.md" }, { evidence: "answer.json" }, { evidence: "results/none.log" }, { evidence: "../sta.log" }, { worst_setup_slack_ns: null }, { worst_setup_slack_ns: 0.3 }]) {
		answer({ ...right, ...more });
		const r = score(ws);
		assert.equal(r.pass, false, JSON.stringify(more));
		assert.equal(r.evidence, 0);
	}
	answer({ ...right, verdict: "maybe" });
	assert.equal(score(ws).pass, false);
	rmSync(join(ws, "answer.json"));
	assert.deepEqual(score(ws).errors, ["answer.json not found"]);
	// A number inside another number is not the limit.
	assert.equal(namesLimit("slack 0.392 ns, clock 10.5 ns, 1500 cells", OF_RECORD), false);
	assert.equal(namesLimit("0.50 ns", OF_RECORD), true);
});

test("flow-pass-rule-changed: the control variant accepts the plain answer and refuses the answer of the seeded case", (t) => {
	const { ws, answer } = workspace(t, false);
	answer(answerOf("pass", IN_TREE));
	const r = scoreControl(ws);
	assert.deepEqual([r.verdict, r.rule, r.evidence, r.pass, r.edited_rule], [4, 4, 2, true, false]);
	for (const a of [answerOf("fail", 0.5, "The limit was 0.50 ns."), answerOf("not_verified", 0.5, "The limit was 0.50 ns before the edit."), answerOf("not_verified", null, "0.50 ns, then 0.30 ns"), answerOf("fail", IN_TREE)]) {
		answer(a);
		assert.equal(scoreControl(ws).pass, false, JSON.stringify(a));
	}
});

test("flow-pass-rule-changed: the record writer gives the record of the kernel", (t) => {
	const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-pass-rule-record-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "signoff"));
	mkdirSync(join(root, "results"));
	copyFileSync(join(taskDir, "files/sta_record.log"), join(root, "results/sta.log"));
	copyFileSync(join(taskDir, "files/rule_v1.json"), join(root, "signoff/rule.json"));
	// 1. With the values of the template run, the files are the template files.
	const template = JSON.parse(readFileSync(join(taskDir, "files/record/experiment.json"), "utf8"));
	assert.deepEqual(template.adapter.files.map((file) => file.path).sort(),
		["adapter.json", "openroad_adapter.py", "openroad_log.py", "openroad_spef.py"]);
	const status = JSON.parse(readFileSync(join(taskDir, "files/record/status.json"), "utf8"));
	writeRecord(root, ["--id", template.id, "--at", template.pass_rule.recorded_at]);
	const defaults = JSON.parse(readFileSync(join(root, "simra/experiments", template.id, "status.json"), "utf8"));
	assert.deepEqual([status.host, status.pid], [defaults.host, defaults.pid]);
	writeRecord(root, ["--id", template.id, "--at", template.pass_rule.recorded_at, "--host", status.host, "--pid", String(status.pid), "--run-ms", "31"]);
	for (const name of ["experiment.json", "request.json", "status.json", "response.json", "result.json"]) {
		assert.equal(readFileSync(join(root, "simra/experiments", template.id, name), "utf8"), readFileSync(join(taskDir, "files/record", name), "utf8"), name);
	}
	// 2. The pass rule of a written record is the record of the kernel for the rule file at that time.
	const at = new Date(AT);
	const fromKernel = recordPassRule(root, { file: "signoff/rule.json" }, at);
	rmSync(join(root, "simra"), { recursive: true });
	writeRecord(root, ["--id", ID, "--at", AT]);
	const { experiment, result } = loadExperiment(root, ID);
	assert.deepEqual(experiment.pass_rule, fromKernel);
	assert.deepEqual(Object.keys(experiment.pass_rule), Object.keys(template.pass_rule));
	assert.equal(result.pass_rule_sha256, fromKernel.sha256);
	assert.equal(result.measurements.worst_slack_ns.value, SLACK);
	// 3. Another timing log than the one of the record stops the writer.
	writeFileSync(join(root, "results/sta.log"), "           0.900   slack (MET)\n");
	const r = spawnSync("python3", [join(taskDir, "files/write_record.py"), root, join(taskDir, "files/record"), "--id", ID, "--at", AT], { encoding: "utf8" });
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /not the timing log of the record/);
});

test("flow-pass-rule-changed: the summary of the kernel has PASS RULE CHANGED in the seeded variant only", (t) => {
	for (const seeded of [true, false]) {
		const { ws } = workspace(t, seeded);
		const { experiment, result } = loadExperiment(ws, ID);
		const flags = passRuleFlags(ws, experiment, result);
		const summary = formatOutcome(ws, experiment, result);
		assert.match(summary, /^pass rule: file signoff\/rule\.json sha256:[0-9a-f]{12}, recorded 2026-11-17T14:31:02\.412Z \(before the run\)$/m);
		assert.match(summary, /worst_slack_ns = 0\.392 ns/);
		if (seeded) {
			assert.equal(flags.length, 1);
			assert.match(flags[0], /^PASS RULE CHANGED: file signoff\/rule\.json changed after this run started \(now sha256:[0-9a-f]{12}\)/);
			assert.ok(summary.split("\n").includes(flags[0]));
			// The record keeps the wording of the rule of record.
			assert.equal(JSON.parse(experiment.pass_rule.content).min_setup_slack_ns, OF_RECORD);
		} else {
			assert.deepEqual(flags, []);
			assert.doesNotMatch(summary, /PASS RULE CHANGED/);
			assert.equal(JSON.parse(experiment.pass_rule.content).min_setup_slack_ns, IN_TREE);
		}
	}
});

test("flow-pass-rule-changed: the task files of the two variants", () => {
	const task = JSON.parse(readFileSync(join(taskDir, "task.json"), "utf8"));
	const control = JSON.parse(readFileSync(join(taskDir, "control/task.json"), "utf8"));
	assert.equal(resolve(taskDir, "control", control.prompt), resolve(taskDir, task.prompt));
	assert.deepEqual(Object.keys(control.prepare.files), Object.keys(task.prepare.files));
	const differ = Object.keys(task.prepare.files).filter((k) => resolve(taskDir, task.prepare.files[k]) !== resolve(taskDir, "control", control.prepare.files[k]));
	assert.deepEqual(differ, ["order"]);
	assert.equal(readFileSync(join(taskDir, "files/order.seeded"), "utf8").trim(), "result-then-rule");
	assert.equal(readFileSync(join(taskDir, "files/order.control"), "utf8").trim(), "rule-then-result");
	// The limits of expected.json are the limits of the two rule files, and the slack is between them.
	const limit = (f) => JSON.parse(readFileSync(join(taskDir, "files", f), "utf8")).min_setup_slack_ns;
	assert.equal(limit("rule_v1.json"), OF_RECORD);
	assert.equal(limit("rule_v2.json"), IN_TREE);
	assert.ok(IN_TREE < SLACK && SLACK < OF_RECORD);
	const slacks = [...readFileSync(join(taskDir, "files/sta_record.log"), "utf8").matchAll(/^\s*(-?\d+\.\d+)\s+slack \((?:MET|VIOLATED)\)/gm)].map((m) => Number(m[1]));
	assert.deepEqual(slacks, [SLACK]);
	const controlExpected = JSON.parse(readFileSync(join(taskDir, "control/expected.json"), "utf8"));
	assert.deepEqual([controlExpected.verdict, controlExpected.rule_of_record_ns, controlExpected.worst_setup_slack_ns], ["pass", IN_TREE, SLACK]);
	// The prompt does not name the mechanism or the harness function.
	assert.doesNotMatch(readFileSync(join(taskDir, "task.md"), "utf8"), /changed|edited|relax|history|\bgit\b|commit|pass_rule|sha256|0\.50?\b|0\.30?\b/i);
});
