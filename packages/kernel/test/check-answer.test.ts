// An answer of the owner that comes while a check runs. The answer lists the results that depend on the decision at
// that time, and the verdict of the check is not there yet. The check is marked all the same: it started before the
// answer.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answerDecision, type DecisionInput, formatVerdict, recordDecision, runCheck, verdictDecisionFlags, type VerdictRecord } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One bench on the fake adapter: x = 1.5 V after 0.6 seconds. The bench cites the decisions of the case.
const requirements = (decisions: string[]) => ({
	schema: "simra.requirements/0",
	conditions: {},
	experiments: { bench: { adapter: "fake", operation: "run", inputs: { mode: "slow", seconds: 0.6 }, ...(decisions.length ? { decisions } : {}) } },
	requirements: [{ id: "output", experiment: "bench", measurement: "x", unit: "V", op: ">=", limit: 1 }],
});
const budget = (affects: string[]): DecisionInput => ({
	class: "B",
	statement: "Use a setup budget of 1 ns",
	alternative: "a budget of 2 ns",
	why: "the clock tree is short",
	reverse: "check the timing again with 2 ns",
	affects,
});

function designRoot(t: { after: (fn: () => void) => void }): string {
	const root = mkdtempSync(join(tmpdir(), "simra-answer-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")] }));
	return root;
}
/** Wait until the check has started its run: the answer then comes during the check. */
async function runStarted(root: string): Promise<string> {
	const dir = join(root, "simra", "experiments");
	for (let i = 0; i < 500 && !(existsSync(dir) && readdirSync(dir).length > 0); i++) await sleep(10);
	return readdirSync(dir)[0];
}
const changedLine = (id: string) => new RegExp(`^DECISION CHANGED: the owner \\(owner\\) changed decision ${id} on \\S+: now "Use a setup budget of 2 ns"\\. This check depended on the earlier statement\\. Judge it again, or run again\\.$`, "m");

test("the owner changes a decision while a check runs: the check has the line DECISION CHANGED, as its experiment has", async (t) => {
	const root = designRoot(t);
	const d = recordDecision(root, budget(["file:timing"]));
	writeFileSync(join(root, "requirements.json"), JSON.stringify(requirements([d.id])));
	const running = runCheck({ root });
	const experiment = await runStarted(root);
	const answered = answerDecision(root, d.id, { answer: "changed", by: "owner", statement: "Use a setup budget of 2 ns" });
	// The answer lists the run, which has no result yet. It cannot list the check: the verdict is not there.
	assert.deepEqual(answered.answers[0].marked, [{ kind: "experiment", id: experiment, via: "cited by the run", no_result: true }]);
	const { verdict } = await running;
	assert.equal(verdict.status, "pass");
	assert.ok(Date.parse(verdict.started_at as string) < Date.parse(answered.answers[0].at), "the verdict has the time of the start");
	assert.ok(Date.parse(verdict.created_at) > Date.parse(answered.answers[0].at));
	assert.equal(verdictDecisionFlags(root, verdict).length, 1);
	assert.match(verdictDecisionFlags(root, verdict)[0], changedLine(d.id));
	assert.match(formatVerdict(root, verdict), changedLine(d.id));

	// A verdict of an earlier version has no started_at: the second of its id is its start.
	const { started_at: _, ...old } = verdict;
	assert.match(verdictDecisionFlags(root, old as VerdictRecord)[0], changedLine(d.id));

	// Control: a check that starts after the answer rests on the statement of the owner. It has no line.
	const { verdict: after } = await runCheck({ root });
	assert.equal(after.status, "pass");
	assert.deepEqual(verdictDecisionFlags(root, after), []);
	assert.doesNotMatch(formatVerdict(root, after), /DECISION/);
	// The owner confirms the new statement: the mark of the first check stays, and the line names the last answer.
	answerDecision(root, d.id, { answer: "confirmed", by: "owner" });
	assert.match(verdictDecisionFlags(root, verdict)[0], /^DECISION CHANGED: .* The last answer of the owner is "confirmed" \(owner, \S+\)\.$/);
	assert.deepEqual(verdictDecisionFlags(root, after), []);
});

test("a decision that names a requirement, changed or reversed while a check of it runs, marks the check", async (t) => {
	for (const answer of ["changed", "reversed"] as const) {
		// The bench does not cite the decision: the check depends on it through the requirement only, so the answer
		// lists nothing.
		const root = designRoot(t);
		const d = recordDecision(root, budget(["requirement:output"]));
		// A second decision, about another requirement: the check does not depend on it.
		const other = recordDecision(root, budget(["requirement:area"]));
		writeFileSync(join(root, "requirements.json"), JSON.stringify(requirements([])));
		const running = runCheck({ root });
		await runStarted(root);
		const input = answer === "changed" ? { answer, by: "owner", statement: "Use a setup budget of 2 ns" } : { answer, by: "owner" };
		assert.deepEqual(answerDecision(root, d.id, input).answers[0].marked, [], answer);
		answerDecision(root, other.id, input);
		const { verdict } = await running;
		assert.equal(verdict.status, "pass", answer);
		const lines = verdictDecisionFlags(root, verdict);
		assert.equal(lines.length, 1, answer);
		if (answer === "changed") assert.match(lines[0], changedLine(d.id));
		else assert.match(lines[0], new RegExp(`^DECISION REVERSED: the owner \\(owner\\) reversed decision ${d.id} on \\S+: "Use a setup budget of 1 ns"\\. This check depended on it\\. Do not use it for a claim\\.$`));
	}
});

test("simra check: a pass with a decision line does not exit with 0", async (t) => {
	const check = (root: string) => {
		const child = spawn(process.execPath, [cli, "--root", root, "check"], { stdio: ["ignore", "pipe", "pipe"] });
		let out = "";
		child.stdout.on("data", (x) => (out += x));
		return new Promise<{ code: number | null; out: string }>((done) => child.on("close", (code) => done({ code, out })));
	};
	const root = designRoot(t);
	const d = recordDecision(root, budget(["file:timing"]));
	writeFileSync(join(root, "requirements.json"), JSON.stringify(requirements([d.id])));
	const running = check(root);
	await runStarted(root);
	answerDecision(root, d.id, { answer: "changed", by: "owner", statement: "Use a setup budget of 2 ns" });
	const raced = await running;
	assert.match(raced.out, /^check \S+: PASS \(1 pass, /);
	assert.match(raced.out, changedLine(d.id));
	assert.equal(raced.code, 1);
	// Control: the same check after the answer is a pass without a line, and exits with 0.
	const fresh = await check(root);
	assert.match(fresh.out, /^check \S+: PASS \(1 pass, /);
	assert.doesNotMatch(fresh.out, /DECISION/);
	assert.equal(fresh.code, 0);
});
