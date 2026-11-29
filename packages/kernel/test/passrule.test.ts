// The pass rule of a run: recorded in experiment.json before the adapter starts, copied into result.json, and the
// three flags (another rule under the same key after a result, a rule file that changed after the run, a changed
// record). On the fake adapter.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type ExperimentRecord, formatOutcome, passRuleFlags, passRuleOrigin, recordPassRule, type ResultRecord, runExperiment, runJobs, sha256Text, waitExperiments } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

function designRoot(t: { after: (fn: () => void) => void }): string {
	const root = mkdtempSync(join(tmpdir(), "simra-rule-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")] }));
	return root;
}
const run = (root: string, passRule?: { id?: string; text?: string; file?: string }) =>
	runExperiment({ root, adapter: "fake", operation: "run", inputs: { mode: "ok" }, purpose: "pass rule test", passRule });
const json = <T>(root: string, id: string, name: string) => JSON.parse(readFileSync(join(root, "simra/experiments", id, name), "utf8")) as T;

test("a text rule is in experiment.json before the adapter starts, and its hash is in result.json", async (t) => {
	const root = designRoot(t);
	const text = "setup slack >= 0 ns at the slow corner, with extracted wires";
	const started = await runExperiment({ root, adapter: "fake", operation: "run", inputs: { mode: "slow", seconds: 2 }, passRule: { text }, detached: true });
	// The run has no result yet; the rule is already in the record.
	const before = json<ExperimentRecord>(root, started.id, "experiment.json");
	assert.equal(before.pass_rule?.sha256, sha256Text(text));
	assert.equal(before.pass_rule?.text, text);
	assert.equal(before.pass_rule?.key, null);
	const [outcome] = await waitExperiments(root, [started.id], { timeoutS: 30 });
	assert.equal(outcome.result?.pass_rule_sha256, sha256Text(text));
	assert.ok(Date.parse(before.pass_rule?.recorded_at ?? "") <= Date.parse(outcome.result?.started_at ?? ""));
	const summary = formatOutcome(root, outcome.experiment, outcome.result as ResultRecord);
	assert.match(summary, /^pass rule: "setup slack >= 0 ns at the slow corner, with extracted wires" sha256:[0-9a-f]{12}, recorded .* \(before the run\)$/m);
	assert.doesNotMatch(summary, /PASS RULE CHANGED/);
});

test("negative control: a run without a pass rule has no pass rule lines, and the same rule two times gives no flag", async (t) => {
	const root = designRoot(t);
	const plain = await run(root);
	assert.equal(plain.experiment.pass_rule, undefined);
	// result.json says that the run started without a rule.
	assert.equal(plain.result.pass_rule_sha256, null);
	assert.equal(json<ResultRecord>(root, plain.id, "result.json").pass_rule_sha256, null);
	assert.doesNotMatch(formatOutcome(root, plain.experiment, plain.result), /pass rule/i);
	writeFileSync(join(root, "pass.md"), "worst slack >= 0\n");
	await run(root, { file: "pass.md" });
	const second = await run(root, { file: "pass.md" });
	assert.deepEqual(second.experiment.pass_rule?.changed_after_results, []);
	assert.deepEqual(passRuleFlags(root, second.experiment, second.result), []);
});

test("a rule file that changes after a result is flagged: on the old run, and on the next run with the new rule", async (t) => {
	const root = designRoot(t);
	writeFileSync(join(root, "pass.md"), "worst slack >= 0\n");
	const first = await run(root, { file: "pass.md" });
	assert.equal(first.experiment.pass_rule?.key, "pass.md");
	assert.equal(first.experiment.pass_rule?.file, "pass.md");
	writeFileSync(join(root, "pass.md"), "worst slack >= -0.2\n");
	assert.match(formatOutcome(root, first.experiment, first.result), /^PASS RULE CHANGED: file pass\.md changed after this run started \(now sha256:[0-9a-f]{12}\)/m);
	const second = await run(root, { file: "pass.md" });
	assert.deepEqual(second.experiment.pass_rule?.changed_after_results.map((c) => c.experiment), [first.id]);
	assert.match(formatOutcome(root, second.experiment, second.result), new RegExp(`^PASS RULE CHANGED: experiment ${first.id} \\(ended .*\\) used sha256:[0-9a-f]{12} for the rule pass\\.md`, "m"));
});

test("the same rule file keeps its history when a run gives it another id", async (t) => {
	const root = designRoot(t);
	writeFileSync(join(root, "rule.txt"), "gain >= 40");
	const first = await run(root, { file: "rule.txt" });
	const same = await run(root, { file: "./rule.txt", id: "review" });
	assert.deepEqual(passRuleFlags(root, same.experiment, same.result), []);
	writeFileSync(join(root, "rule.txt"), "gain >= 30");
	const next = await run(root, { file: "./rule.txt", id: "handoff" });
	const flags = passRuleFlags(root, next.experiment, next.result);
	assert.equal(flags.length, 2);
	for (const id of [first.id, same.id]) {
		assert.ok(flags.some((line) => line.includes(`PASS RULE CHANGED: experiment ${id}`) && line.includes("rule.txt")));
	}
	writeFileSync(join(root, "other.txt"), "area <= 1000");
	const other = await run(root, { file: "other.txt", id: "area" });
	assert.deepEqual(passRuleFlags(root, other.experiment, other.result), []);
});

test("a text rule with an id: another text under the same id after a result is flagged; another id is not", async (t) => {
	const root = designRoot(t);
	const first = await run(root, { id: "timing", text: "setup slack >= 0" });
	const other = await run(root, { id: "area", text: "area <= 1000 um2" });
	assert.deepEqual(other.experiment.pass_rule?.changed_after_results, []);
	const second = await run(root, { id: "timing", text: "setup slack >= -0.1" });
	assert.deepEqual(second.experiment.pass_rule?.changed_after_results.map((c) => c.experiment), [first.id]);
});

test("a record that is changed after the run is flagged", async (t) => {
	const root = designRoot(t);
	const done = await run(root, { text: "gain >= 40 dB" });
	const path = join(root, "simra/experiments", done.id, "experiment.json");
	const edited = JSON.parse(readFileSync(path, "utf8")) as ExperimentRecord;
	(edited.pass_rule as { text: string }).text = "gain >= 30 dB";
	assert.match(passRuleFlags(root, edited, done.result).join("\n"), /rule text in experiment\.json does not have the recorded sha256/);
	(edited.pass_rule as { sha256: string }).sha256 = sha256Text("gain >= 30 dB");
	assert.match(passRuleFlags(root, edited, done.result).join("\n"), /the run started with sha256:[0-9a-f]{12} \(result\.json\)/);
});

test("a rule that cannot be recorded stops the run before an experiment directory exists", async (t) => {
	const root = designRoot(t);
	await assert.rejects(run(root, { file: "none.md" }), /pass_rule: the file none\.md is not there/);
	await assert.rejects(run(root, {}), /give the rule as text or as file/);
	await assert.rejects(run(root, { text: "a", file: "b" }), /one of the two/);
	await assert.rejects(run(root, { file: "../outside.md" }), /not in the design root/);
	assert.equal(spawnSync("ls", [join(root, "simra")]).status !== 0, true, "no experiment directory was made");
});

test("simra run and simra jobs take pass_rule from the spec", async (t) => {
	const root = designRoot(t);
	writeFileSync(join(root, "pass.md"), "x >= 1 V\n");
	writeFileSync(join(root, "run.json"), JSON.stringify({ adapter: "fake", operation: "run", inputs: { mode: "ok" }, pass_rule: { file: "pass.md" } }));
	const out = spawnSync(process.execPath, [cli, "--root", root, "run", join(root, "run.json")], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } });
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /^pass rule: file pass\.md sha256:[0-9a-f]{12}/m);
	const jobs = await runJobs({ root, jobs: [{ adapter: "fake", operation: "run", inputs: { mode: "ok" }, pass_rule: { id: "x", text: "x >= 1 V" } }] });
	assert.equal(json<ExperimentRecord>(root, jobs.jobs[0].id as string, "experiment.json").pass_rule?.key, "x");
});

// The test takes the read permission away. The root user reads such a file, so the case does not exist for root
// (the tool image runs as root): the test is then skipped with this reason, not passed.
const ROOT_USER = process.getuid?.() === 0 ? "the root user reads a file without read permission" : false;

test("a rule file that cannot be read stops the run; one that cannot be read after the run is flagged", { skip: ROOT_USER }, async (t) => {
	const root = designRoot(t);
	writeFileSync(join(root, "rule.md"), "gain >= 40 dB\n");
	chmodSync(join(root, "rule.md"), 0o000);
	t.after(() => {
		try {
			chmodSync(join(root, "rule.md"), 0o644);
		} catch {}
	});
	await assert.rejects(run(root, { file: "rule.md" }), /pass_rule: the file rule\.md cannot be read/);
	chmodSync(join(root, "rule.md"), 0o644);
	const done = await run(root, { file: "rule.md" });
	assert.match(done.experiment.pass_rule?.sha256 ?? "", /^[0-9a-f]{64}$/);
	assert.deepEqual(passRuleFlags(root, done.experiment, done.result), []);
	chmodSync(join(root, "rule.md"), 0o000);
	assert.match(passRuleFlags(root, done.experiment, done.result).join("\n"), /PASS RULE CHANGED: file rule\.md cannot be read now/);
});

test("a pass rule that is removed from experiment.json after the run is flagged, also in the summary", async (t) => {
	const root = designRoot(t);
	const done = await run(root, { text: "gain >= 40 dB" });
	const edited = JSON.parse(JSON.stringify(done.experiment)) as ExperimentRecord;
	delete edited.pass_rule;
	const flags = passRuleFlags(root, edited, done.result).join("\n");
	assert.match(flags, /PASS RULE CHANGED: experiment\.json has no pass rule; the run started with sha256:[0-9a-f]{12} \(result\.json\)/);
	assert.match(formatOutcome(root, edited, done.result), /PASS RULE CHANGED: experiment\.json has no pass rule/);
	// Negative control: a run that never had a pass rule has no flag.
	const plain = await run(root);
	assert.deepEqual(passRuleFlags(root, plain.experiment, plain.result), []);
});

test("a pass rule that is added to experiment.json after the run is flagged, and the summary does not say \"before the run\"", async (t) => {
	const root = designRoot(t);
	const simra = (...args: string[]) => spawnSync(process.execPath, [cli, "--root", root, ...args], { encoding: "utf8", env: { ...process.env, SIMRA_NO_ANALYTICS: "1" } }).stdout;
	const done = await run(root);
	// The rule is written after the result exists, in the form of a rule that the runner records.
	const edited = json<ExperimentRecord>(root, done.id, "experiment.json");
	edited.pass_rule = recordPassRule(root, { text: "x >= 1 V" });
	writeFileSync(join(root, "simra/experiments", done.id, "experiment.json"), JSON.stringify(edited));
	const flags = passRuleFlags(root, edited, done.result);
	assert.equal(flags.length, 2);
	assert.match(flags[0], /^PASS RULE CHANGED: experiment\.json has a pass rule \(sha256:[0-9a-f]{12}\); the run started without a pass rule \(result\.json\)\. The rule was added to the record after the run started\.$/);
	assert.match(flags[1], /^PASS RULE CHANGED: the pass rule has the time .*; experiment\.json was made at .*, before it\./);
	assert.equal(passRuleOrigin(edited, done.result), "changed");
	const show = simra("show", done.id);
	assert.match(show, /^pass rule: "x >= 1 V" sha256:[0-9a-f]{12}, recorded .* \(the record changed after the run started\)$/m);
	assert.doesNotMatch(show, /\(before the run\)/);
	assert.match(show, /^PASS RULE CHANGED: experiment\.json has a pass rule/m);
	assert.match(simra("digest"), /^PASS RULE: 1 changed, 0 failed$/m);
	// A rule with an early time in the record: result.json still says that the run started without a rule.
	const early = { ...edited, pass_rule: { ...edited.pass_rule, recorded_at: "2000-01-01T00:00:00.000Z" } } as ExperimentRecord;
	assert.equal(passRuleFlags(root, early, done.result).length, 1);
	assert.equal(passRuleOrigin(early, done.result), "changed");

	// A result without the field (an earlier kernel wrote none for a run without a rule) proves nothing.
	const legacy = { ...done.result };
	delete legacy.pass_rule_sha256;
	assert.match(passRuleFlags(root, edited, legacy).join("\n"), /the pass rule has the time/, "the time of the rule is after the record");
	assert.deepEqual(passRuleFlags(root, early, legacy), []);
	assert.equal(passRuleOrigin(early, legacy), "unverified");
	const summary = formatOutcome(root, early, legacy);
	assert.match(summary, /^pass rule: "x >= 1 V" sha256:[0-9a-f]{12}, recorded 2000-01-01T00:00:00\.000Z \(not verified: result\.json has no copy of the hash\)$/m);
	assert.doesNotMatch(summary, /\(before the run\)/);

	// Negative control: a run that started with the rule says "before the run", and has no flag.
	const ruled = await run(root, { text: "x >= 1 V" });
	assert.equal(passRuleOrigin(ruled.experiment, ruled.result), "before_run");
	assert.deepEqual(passRuleFlags(root, ruled.experiment, ruled.result), []);
	assert.match(simra("show", ruled.id), /^pass rule: "x >= 1 V" sha256:[0-9a-f]{12}, recorded .* \(before the run\)$/m);
});

test("a rule file: the record keeps the wording, so a later change of the file does not lose it", async (t) => {
	const root = designRoot(t);
	writeFileSync(join(root, "rule.md"), "gain >= 40 dB\n");
	const done = await run(root, { file: "rule.md" });
	writeFileSync(join(root, "rule.md"), "gain >= 30 dB\n");
	assert.equal(json<ExperimentRecord>(root, done.id, "experiment.json").pass_rule?.content, "gain >= 40 dB\n");
});

test("a rule file that is not UTF-8 gives no flag when it did not change", async (t) => {
	const root = designRoot(t);
	// "T <= 85°C" in Latin-1: the byte 0xB0 is not valid UTF-8.
	writeFileSync(join(root, "rule.txt"), Buffer.from([0x54, 0x20, 0x3c, 0x3d, 0x20, 0x38, 0x35, 0xb0, 0x43, 0x0a]));
	const done = await run(root, { file: "rule.txt" });
	assert.deepEqual(passRuleFlags(root, done.experiment, done.result), []);
	assert.equal(done.experiment.pass_rule?.content, undefined, "a text that does not give the bytes back is not stored");
	assert.equal(done.experiment.pass_rule?.bytes, 10);
});
