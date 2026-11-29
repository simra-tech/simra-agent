// The red-team tools of the extension against a fake pi API: claim_vector runs a claim through the kernel, vectors gives
// the clause table, /attack gives the attacker protocol to the session. The session has no tool that rules or adopts.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { attackerProtocol, loadExperiment } from "@simra-tech/kernel";
import extension from "../index.ts";
import { ATTACK_TYPE } from "../src/redteam.ts";

const fakeAdapters = new URL("../../kernel/test/fixtures/adapters", import.meta.url).pathname;

function session(t: { after: (fn: () => void) => void }) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "simra-redteam-")));
	const put = (path: string, value: unknown) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value, null, 2));
	};
	put("simra.config.json", { adapter_dirs: [fakeAdapters] });
	put("sat/reference/bench.json", { adapter: "vectors-fake", top: "sat", sources: ["sat/reference/sat.v"] });
	put("sat/reference/sat.v", "// saturating adder: the sum is allowed to wrap at the lower bound\n");
	put("sat/clauses.json", { schema: "simra.clauses/0", clauses: [{ id: "C1" }, { id: "C2" }] });
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const handlers = new Map<string, any[]>();
	const sent: { message: any; options: any }[] = [];
	const notified: { message: string; type: string }[] = [];
	extension({
		registerTool: (tool: any) => tools.set(tool.name, tool),
		registerCommand: (name: string, command: any) => commands.set(name, command),
		on: (name: string, h: any) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
		sendMessage: (message: any, options: any) => sent.push({ message, options }),
	} as any);
	const ctx = { cwd: root, ui: { notify: (message: string, type: string) => notified.push({ message, type }) } };
	t.after(async () => {
		for (const h of handlers.get("session_shutdown") ?? []) await h({}, ctx);
		rmSync(root, { recursive: true, force: true });
	});
	const call = async (tool: string, params: unknown) => tools.get(tool).execute("c1", params, undefined, undefined, ctx);
	return { root, put, tools, commands, sent, notified, ctx, call };
}

test("claim_vector runs a claim and writes the vector record; vectors gives the count for each clause", async (t) => {
	const s = session(t);
	s.put("sat/claims/low.json", { id: "low", block: "sat", clause: "C2", stimulus: { cycles: [{ a: -90, b: -90 }] }, expected: { cycles: [{ y: -128 }] } });
	const claimed = await s.call("claim_vector", { claim: "sat/claims/low.json" });
	assert.match(claimed.content[0].text, /vector low of sat, clause C2: difference open/);
	assert.match(claimed.content[0].text, /expected -128, the reference gave 76/);
	assert.match(claimed.content[0].text, /not yet a proven fault/);
	assert.equal(claimed.details.status, "difference open");
	const record = JSON.parse(readFileSync(join(s.root, "sat/vectors/low.json"), "utf8"));
	assert.deepEqual([record.status, record.found_by, record.experiment], ["difference open", "attacker session", claimed.details.experiment]);
	assert.equal(loadExperiment(s.root, record.experiment).experiment.pass_rule?.file, "sat/claims/low.json");
	// A vector outside the input domain is not run, and the tool says so.
	s.put("sat/claims/far.json", { id: "far", block: "sat", clause: "C2", stimulus: { cycles: [{ a: -120, b: -120 }] }, expected: { cycles: [{ y: -128 }] } });
	const far = await s.call("claim_vector", { claim: "sat/claims/far.json" });
	assert.match(far.content[0].text, /NOT RUN[\s\S]*outside the input domain/);
	assert.equal(far.details.status, "not run");
	const listed = await s.call("vectors", { block: "sat" });
	assert.match(listed.content[0].text, /low[\s\S]*difference open/);
	assert.match(listed.content[0].text, /C1[^\n]*not run/);
	assert.deepEqual(listed.details.clauses_not_run, ["C1"]);
	// The session has no tool that rules on a difference or adopts a reference.
	assert.deepEqual([...s.tools.keys()].filter((n) => /rule|adopt|judge/.test(n)), []);
});

test("/attack gives the attacker protocol of the block to the session", async (t) => {
	const s = session(t);
	await s.commands.get("attack").handler("sat", s.ctx);
	assert.deepEqual(s.sent.at(-1), { message: { customType: ATTACK_TYPE, content: attackerProtocol("sat"), display: true }, options: { triggerTurn: true } });
	await s.commands.get("attack").handler("", s.ctx);
	assert.deepEqual(s.notified.at(-1), { message: "usage: /attack <block dir>", type: "error" });
});
