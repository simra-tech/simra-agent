// Use pi's real search extension with an in-memory tool registry. No model or provider is involved.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createToolSearchExtension } from "@earendil-works/pi-coding-agent";
import { answerDecision, recordDecision, writeInboxMarker } from "@simra-tech/kernel";
import extension, { checkHints } from "../index.ts";

const core = ["adapter_help", "design_record", "record_decision", "run_experiment", "state_note", "wait_experiments"];
const requirements = ["assumption_rows", "check_requirements", "query_results"];

function setEnv(t: TestContext, key: string, value?: string) {
	const old = process.env[key];
	if (value === undefined) delete process.env[key];
	else process.env[key] = value;
	t.after(() => {
		if (old === undefined) delete process.env[key];
		else process.env[key] = old;
	});
}

async function session(t: TestContext, setup?: (root: string) => void, { builtin = false, all = false } = {}) {
	const root = mkdtempSync(join(tmpdir(), "simra-groups-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	setEnv(t, "SIMRA_TOOL_GROUPS", all ? "all" : undefined);
	setEnv(t, "SIMRA_ADAPTER_CATALOG");
	writeFileSync(join(root, "simra.config.json"), "{}");
	setup?.(root);
	const cwd = join(root, "subdir");
	mkdirSync(cwd);
	const ctx = { cwd, isIdle: () => false, ui: { notify: assert.fail } };
	const tools = new Map<string, any>();
	const handlers = new Map<string, any[]>();
	const commands = new Map<string, any>();
	const sent: string[] = [];
	const firstMessage = Promise.withResolvers<string>();
	let active = new Set(["read", "bash", "another_extension"]);
	const api = {
		registerTool(tool: any) {
			assert.ok(!tools.has(tool.name), `duplicate registration: ${tool.name}`);
			tools.set(tool.name, tool);
			if (tool.exposure !== "deferred" && tool.defaultActive !== false) active.add(tool.name);
		},
		registerCommand: (name: string, def: any) => commands.set(name, def),
		on: (name: string, fn: any) => handlers.set(name, [...handlers.get(name) ?? [], fn]),
		getActiveTools: () => [...active],
		getAllTools: () => [...tools.values()],
		setActiveTools: (names: string[]) => { active = new Set(names); },
		sendMessage: (m: any) => { sent.push(m.content); firstMessage.resolve(m.content); },
	};
	if (builtin) await createToolSearchExtension()(api as any);
	extension(api as any);
	const emit = async (name: string, event: any, context = ctx) => {
		let result;
		for (const fn of handlers.get(name) ?? []) result = await fn(event, context) ?? result;
		return result;
	};
	await emit("session_start", { reason: "startup" });
	t.after(() => emit("session_shutdown", {}));
	const start = () => [...active].filter((n) => tools.has(n) && n !== "tool_search").sort();
	const call = (name: string, args: any) => {
		assert.ok(active.has(name), name);
		return tools.get(name).execute("call", args, undefined, undefined, ctx);
	};
	const prompt = async (text = "") => {
		const options = {
			selectedTools: [...active], hiddenTools: [], promptGuidelines: [], sections: {} as Record<string, string>,
			toolSnippets: Object.fromEntries([...tools].map(([n, t]) => [n, t.promptSnippet])),
			toolGuidelines: Object.fromEntries([...tools].map(([n, t]) => [n, t.promptGuidelines ?? []])),
		};
		await emit("before_agent_start", { systemPromptOptions: options, messageType: "user", prompt: text });
		return options.sections;
	};
	const result = async (toolName: string, input: any, text = "", isError = false) => {
		const content = [{ type: "text", text }];
		const change = await emit("tool_result", { toolName, toolCallId: "result", input, content, isError });
		return (change?.content ?? content).map((c: any) => c.text).join("\n") as string;
	};
	return { root, ctx, tools, commands, sent, firstMessage: firstMessage.promise, start, call, prompt, result, emit, active: api.getActiveTools };
}

test("empty design: core declarations, every rule and exact-name discovery", async (t) => {
	const s = await session(t);
	assert.deepEqual(s.start(), core);
	assert.ok(s.active().includes("another_extension"));
	const { rules, tools } = await s.prompt();
	assert.match(rules, /tool_search with its exact name as query and limit 1/);
	assert.match(rules, /class A decision, stop the work that depends on it and wait for the owner/);
	assert.match(rules, /Use decisions to read the owner's answer/);
	assert.doesNotMatch(tools, /- check_requirements:/);
	for (const tool of s.tools.values()) {
		for (const rule of tool.promptGuidelines ?? []) assert.ok(rules.includes(rule), rule);
		if (s.active().includes(tool.name)) continue;
		assert.equal(tool.exposure, "deferred");
		assert.deepEqual((await s.call("tool_search", { query: tool.name, limit: 1 })).details.loaded, [tool.name]);
		assert.ok(s.active().includes(tool.name));
	}
	assert.equal(s.start().length, 19);
	assert.ok(s.active().includes("another_extension"));
});

const cases: [string, (root: string) => void, string[]][] = [
	["requirements file, even before it parses", (r) => writeFileSync(join(r, "requirements.json"), "{"), requirements],
	["nested block with vectors", (r) => mkdirSync(join(r, "design/blocks/sat/vectors"), { recursive: true }), ["claim_vector", "vectors"]],
	["ledger directory", (r) => mkdirSync(join(r, "simra/ledger"), { recursive: true }), ["ledger_find", "ledger_add", "ledger_check"]],
	["empty decisions directory", (r) => mkdirSync(join(r, "simra/decisions"), { recursive: true }), []],
	["unreadable decision record", (r) => {
		mkdirSync(join(r, "simra/decisions"), { recursive: true });
		writeFileSync(join(r, "simra/decisions/pending.json"), "{");
	}, ["decisions"]],
	["EM site configuration", (r) => writeFileSync(join(r, "simra.local.json"), '{"heavy_operations":["openems.simulate"]}'), ["em_sparameters"]],
	["EM run specification", (r) => writeFileSync(join(r, "line.json"), '{"adapter":"openems"}'), ["em_sparameters"]],
	["configured EM adapter", (r) => {
		const dir = join(r, "plugins/field");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "adapter.json"), '{"name":"field","operations":{"simulate":{},"merge":{}}}');
		writeFileSync(join(r, "simra.config.json"), '{"adapter_dirs":["plugins"]}');
	}, ["em_sparameters"]],
];
for (const [name, setup, expected] of cases) {
	test(`design groups from a subdirectory: ${name}`, async (t) => {
		const s = await session(t, setup, { builtin: true });
		assert.deepEqual(s.start(), [...core, ...expected].sort());
		assert.ok(s.active().includes("tool_search"));
	});
}

test("the first user prompt naming openEMS loads EM before the call", async (t) => {
	const s = await session(t);
	assert.match((await s.prompt("Use openEMS for this line.")).tools, /- em_sparameters:/);
	assert.deepEqual(s.start(), [...core, "em_sparameters"].sort());
});

test("SIMRA_TOOL_GROUPS=all starts all registered tools and keeps the earlier adapter list", async (t) => {
	const s = await session(t, undefined, { all: true });
	assert.equal(s.start().length, 19);
	assert.ok(!s.active().includes("tool_search"));
	for (const tool of s.tools.values()) assert.equal(tool.exposure, "direct");
	assert.match(s.tools.get("run_experiment").description, /Available adapters \(one line per operation\)/);
	assert.match(s.tools.get("check_requirements").description, /Format of requirements.json:/);
});

test("hook notes, summaries, help and errors give the search step for an unloaded tool", async (t) => {
	const s = await session(t);
	const recordRead = await s.result("read", { path: "simra/experiments/a/result.json" });
	assert.match(recordRead, /To load query_results, call tool_search/);
	const logRead = await s.result("read", { path: "a.log" });
	assert.match(logRead, /read_output gives it in one call/);
	assert.match(logRead, /To load read_output, call tool_search/);
	const flow = await s.result("bash", { command: "librelane --version" });
	assert.match(flow, /tool workarounds lists them again/);
	assert.match(flow, /To load workarounds, call tool_search/);
	const hints = checkHints("check", [{ requirement: "mu", status: "fail", condition: "tt", experiment: "run" }]);
	assert.match(await s.result("check_requirements", {}, hints), /To load query_results, call tool_search/);
	assert.match(hints, /run_experiment with adapter ngspice/);
	assert.ok(s.active().includes("run_experiment"));
	const help = await s.call("adapter_help", { adapter: "touchstone", operation: "fit_to_spice" });
	assert.match(await s.result("adapter_help", {}, help.content[0].text), /To load check_requirements, call tool_search/);
	await s.call("tool_search", { query: "check_requirements", limit: 1 });
	const format = (await s.call("check_requirements", { help: true })).content[0].text;
	for (const isError of [false, true]) assert.match(await s.result("check_requirements", {}, format, isError), /To load .*assumption_rows.*call tool_search/);
	await s.call("tool_search", { query: "query_results", limit: 1 });
	assert.doesNotMatch(await s.result("read", { path: "result.json" }), /To load query_results/);
	// Arbitrary shell output does not load a tool or get a Simra referral.
	assert.equal(await s.result("bash", { command: "echo ledger_add" }, "ledger_add"), "ledger_add");
});

test("late records, the end guard and /attack route their own messages", async (t) => {
	setEnv(t, "SIMRA_DELIVERABLES", '["answer.json"]');
	const s = await session(t);
	const guard = await s.emit("agent_before_settle", { entries: [] });
	assert.match(guard.entries[0].content, /To load check_requirements, call tool_search/);
	const decision = recordDecision(s.root, { class: "A", statement: "Release the number", alternative: "Wait", why: "It leaves the project", reverse: "Withdraw the report", affects: [{ kind: "claim", ref: "result" }] });
	writeInboxMarker(s.root, "ended", { status: "completed", finished_at: new Date().toISOString() });
	const inbox = await s.result("bash", { command: "true" });
	assert.match(inbox, /read: wait_experiments with ids \["ended"\]/);
	assert.match(inbox, /Name each decision that waits in your report to the owner/);
	answerDecision(s.root, decision.id, { answer: "confirmed", by: "owner", via: "session" });
	const answer = await s.emit("agent_before_settle", { entries: [] });
	assert.match(answer.entries[0].content, /read: decisions with the id/);
	assert.match(answer.entries[0].content, /To load decisions, call tool_search/);
	await s.commands.get("attack").handler(".", s.ctx);
	assert.match(s.sent[0], /To load .*vectors.*claim_vector.*call tool_search/);
});

test("the idle inbox routes an owner answer that arrived after startup", { timeout: 5000 }, async (t) => {
	setEnv(t, "SIMRA_INBOX_WAKE");
	setEnv(t, "SIMRA_INBOX_POLL_S", "0.05");
	const s = await session(t);
	await s.emit("session_start", { reason: "resume" }, { ...s.ctx, isIdle: () => true });
	const decision = recordDecision(s.root, { class: "A", statement: "Publish a result", alternative: "Wait", why: "External claim", reverse: "Withdraw", affects: [{ kind: "claim", ref: "result" }] });
	answerDecision(s.root, decision.id, { answer: "confirmed", by: "owner", via: "session" });
	// The extension unrefs its poller. Keep the test alive until the callback fires.
	const timer = setTimeout(() => {}, 5000);
	t.after(() => clearTimeout(timer));
	assert.match(await s.firstMessage, /read: decisions with the id[\s\S]*To load decisions, call tool_search/);
});

test("empty design definitions including native search fit in 11,000 characters", async (t) => {
	const s = await session(t);
	const size = s.active().filter((name) => s.tools.has(name)).reduce((sum, n) => {
		const { name, description, parameters } = s.tools.get(n);
		return sum + JSON.stringify({ name, description, parameters }).length;
	}, 0);
	assert.ok(size <= 11000, `${size} characters`);
});
