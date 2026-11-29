// A check and a class A decision that waits for the owner. The decision can name what the check reads (affects): a
// requirement, an assumption or a file. The requirements file shows this before a run starts, so the rows that rest
// on the decision do not run, and a file of the check stops the check.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answerDecision, type DecisionInput, recordDecision, runCheck, type VerdictRecord } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

// Two benches on the fake adapter. The gain has two corners; the slow corner cites the assumption "load".
const amplifier = {
	schema: "simra.requirements/0",
	conditions: { tt: {}, ss: { assumptions: ["load"] } },
	experiments: {
		ac: { adapter: "fake", operation: "run", inputs: { mode: "values", values: { gain_db: 62 }, units: { gain_db: "dB" }, deck: "bench/ac.spice" } },
		noise: { adapter: "fake", operation: "run", inputs: { mode: "values", values: { noise_nv: 4 }, units: { noise_nv: "nV" } } },
	},
	requirements: [
		{ id: "gain", experiment: "ac", measurement: "gain_db", unit: "dB", op: ">=", limit: 58, conditions: ["tt", "ss"] },
		{ id: "noise", experiment: "noise", measurement: "noise_nv", unit: "nV", op: "<=", limit: 5 },
	],
	assumptions: { load: { description: "load of the next stage", value: 2, unit: "pF" } },
};
const limit = (affects: string[], cls: "A" | "B" = "A"): DecisionInput => ({
	class: cls,
	statement: "Lower the gain limit from 60 dB to 58 dB",
	alternative: "keep 60 dB and add a stage",
	why: "the second stage has margin",
	reverse: "set the limit back to 60 dB and check again",
	affects,
});

function designRoot(t: { after: (fn: () => void) => void }, requirements: unknown = amplifier): string {
	const root = mkdtempSync(join(tmpdir(), "simra-waits-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")] }));
	writeFileSync(join(root, "requirements.json"), JSON.stringify(requirements));
	mkdirSync(join(root, "bench"));
	writeFileSync(join(root, "bench", "ac.spice"), "* the bench\n");
	return root;
}
const started = (root: string): number => (existsSync(join(root, "simra", "experiments")) ? readdirSync(join(root, "simra", "experiments")).length : 0);
const statuses = (v: VerdictRecord) => v.rows.map((r) => `${r.requirement}@${r.condition}: ${r.status}`);

test("a row whose requirement waits for a class A decision does not run; the other rows run, and the check is not a pass", async (t) => {
	const root = designRoot(t);
	const d = recordDecision(root, limit(["requirement:gain"]));
	const { verdict } = await runCheck({ root });
	assert.equal(verdict.status, "incomplete");
	assert.deepEqual(statuses(verdict), ["gain@tt: not_run", "gain@ss: not_run", "noise@null: pass"]);
	assert.deepEqual(verdict.experiments.map((e) => e.experiment), ["noise"], "the bench of the gain did not start");
	assert.equal(started(root), 1);
	const reason = new RegExp(`^decision ${d.id} \\(class A\\) waits for the owner: "Lower the gain limit from 60 dB to 58 dB"\\. The decision names requirement gain\\. The row did not run\\. The owner answers with: simra decision answer ${d.id.slice(-6)} confirmed\\|changed\\|reversed --by <name>$`);
	for (const row of verdict.rows.slice(0, 2)) {
		assert.match(row.reason ?? "", reason);
		assert.equal(row.experiment, null);
		assert.equal(row.value, null);
	}

	// The command line: the selection of the waiting requirement starts no run, and the exit code is not 0.
	const out = spawnSync(process.execPath, [cli, "--root", root, "check", "--only", "gain"], { encoding: "utf8" });
	assert.equal(out.status, 1, out.stderr);
	assert.match(out.stdout, /: INCOMPLETE \(0 pass, 0 fail, 0 not measured, 3 not run; 0 experiments\)/);
	assert.match(out.stdout, new RegExp(`^  NOT_RUN      gain @ tt: .*decision ${d.id} \\(class A\\) waits for the owner`, "m"));
	assert.equal(started(root), 1, "no run started");

	// The owner confirms: the same check runs every row.
	answerDecision(root, d.id, { answer: "confirmed", by: "owner" });
	const { verdict: confirmed } = await runCheck({ root });
	assert.equal(confirmed.status, "pass");
	assert.equal(confirmed.experiments.length, 3);

	// Control: a class B decision on the same requirement does not wait. The check runs every row.
	const other = designRoot(t);
	recordDecision(other, limit(["requirement:gain"], "B"));
	const { verdict: adopted } = await runCheck({ root: other });
	assert.equal(adopted.status, "pass");
	assert.equal(started(other), 3);
});

test("a row that waits shares its experiment with a row that does not: the run starts, and the waiting row stays not run", async (t) => {
	const shared = { ...amplifier, requirements: [...amplifier.requirements, { id: "gain_floor", experiment: "ac", measurement: "gain_db", unit: "dB", op: ">=", limit: 40, conditions: ["tt", "ss"] }] };
	const root = designRoot(t, shared);
	recordDecision(root, limit(["requirement:gain"]));
	const { verdict } = await runCheck({ root });
	assert.deepEqual(statuses(verdict), ["gain@tt: not_run", "gain@ss: not_run", "noise@null: pass", "gain_floor@tt: pass", "gain_floor@ss: pass"]);
	assert.equal(started(root), 3, "the bench of the gain ran for the rows that do not wait");
	assert.equal(verdict.status, "incomplete");

	// An assumption that waits holds the rows that cite it: the slow corner of the gain. The typical corner runs.
	const loaded = designRoot(t);
	const d = recordDecision(loaded, { ...limit(["assumption:load"]), statement: "Take 2 pF for the load of the next stage" });
	const { verdict: partly } = await runCheck({ root: loaded });
	assert.deepEqual(statuses(partly), ["gain@tt: pass", "gain@ss: not_run", "noise@null: pass"]);
	assert.match(partly.rows[1].reason ?? "", new RegExp(`^decision ${d.id} \\(class A\\) waits for the owner: "Take 2 pF for the load of the next stage"\\. The decision names assumption load\\. The row did not run\\.`));
	assert.deepEqual(partly.experiments.map((e) => `${e.experiment}@${e.condition}`), ["ac@tt", "noise@null"]);

	// The run of the operating-limit gate of an experiment that does not start does not start. Its row says why.
	const gated = designRoot(t, { ...amplifier, gates: { limits: { experiments: ["ac"] } } });
	const g = recordDecision(gated, limit(["requirement:gain"]));
	const { verdict: held } = await runCheck({ root: gated });
	const gate = held.rows.filter((r) => r.gate?.name === "limits");
	assert.deepEqual(gate.map((r) => [r.condition, r.status, r.experiment]), [["ss", "not_run", null], ["tt", "not_run", null]]);
	assert.match(gate[0].reason ?? "", new RegExp(`^decision ${g.id} \\(class A\\) waits for the owner: .* The run of its experiment did not start\\.`));
	assert.equal(started(gated), 1, "only the bench of the noise started");
});

test("a class A decision that waits and names a file that the check reads stops the check before a run", async (t) => {
	const cases: [string, string][] = [
		["file:requirements.json", "The decision names file requirements.json: the requirements file of the check."],
		["file:bench", 'The decision names file bench: an input of experiment "ac".'],
		["file:bench/ac.spice", 'The decision names file bench/ac.spice: an input of experiment "ac".'],
	];
	for (const [affect, names] of cases) {
		const root = designRoot(t);
		const d = recordDecision(root, limit([affect]));
		await assert.rejects(runCheck({ root }), (e: Error) => e.message.startsWith(`the check did not start: decision ${d.id} (class A) waits for the owner: "Lower the gain limit from 60 dB to 58 dB". ${names} Do work that does not depend on it.`), affect);
		assert.equal(started(root), 0, affect);
		assert.equal(existsSync(join(root, "simra", "checks")), false, affect);
		const out = spawnSync(process.execPath, [cli, "--root", root, "check"], { encoding: "utf8" });
		assert.notEqual(out.status, 0, affect);
		assert.match(out.stderr, /the check did not start: decision /, affect);
		// A selection that does not read the file runs.
		if (affect !== "file:requirements.json") assert.deepEqual(statuses((await runCheck({ root, requirements: ["noise"] })).verdict).at(-1), "noise@null: pass", affect);
		// The owner answers: the check starts.
		answerDecision(root, d.id, { answer: "confirmed", by: "owner" });
		assert.equal((await runCheck({ root })).verdict.status, "pass", affect);
	}

	// Control: a class A decision that waits and names a file that the check does not read. The check is a pass.
	const root = designRoot(t);
	recordDecision(root, limit(["file:notes/plan.md"]));
	const { verdict } = await runCheck({ root });
	assert.equal(verdict.status, "pass");
	assert.equal(started(root), 3);
});
