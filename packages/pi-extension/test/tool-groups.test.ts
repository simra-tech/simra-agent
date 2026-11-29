// Check Simra's default declarations with the shipped adapter catalog.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import extension from "../index.ts";

const names = [
	"adapter_help", "assumption_rows", "check_requirements", "claim_vector", "decisions",
	"design_record", "em_sparameters", "ledger_add", "ledger_check", "ledger_find",
	"query_results", "read_output", "record_decision", "run_experiment", "run_jobs",
	"state_note", "vectors", "wait_experiments", "workarounds",
];

function declarations() {
	const tools: ToolDefinition[] = [];
	extension({
		on() {},
		registerCommand() {},
		registerTool(tool: ToolDefinition) { tools.push(tool); },
	} as ExtensionAPI);
	return tools;
}

for (const mode of ["default", "all"]) {
	test(`${mode} declares every Simra tool directly and keeps its help available`, (t) => {
		const saved: Record<string, string | undefined> = {
			SIMRA_TOOL_GROUPS: process.env.SIMRA_TOOL_GROUPS,
			SIMRA_ADAPTER_CATALOG: process.env.SIMRA_ADAPTER_CATALOG,
		};
		t.after(() => {
			for (const key of ["SIMRA_ADAPTER_CATALOG", "SIMRA_TOOL_GROUPS"]) {
				if (saved[key] === undefined) delete process.env[key];
				else process.env[key] = saved[key];
			}
		});
		delete process.env.SIMRA_ADAPTER_CATALOG;
		if (mode === "default") delete process.env.SIMRA_TOOL_GROUPS;
		else process.env.SIMRA_TOOL_GROUPS = mode;

		const tools = declarations();
		assert.deepEqual(tools.map((tool) => tool.name).sort(), names);
		for (const tool of tools) {
			assert.equal(tool.exposure ?? "direct", "direct", tool.name);
			assert.notEqual(tool.defaultActive, false, tool.name);
		}
		const description = (name: string) => tools.find((tool) => tool.name === name)!.description;
		if (mode === "all") {
			assert.match(description("run_experiment"), /Available adapters \(one line per operation\)/);
			assert.match(description("check_requirements"), /Format of requirements.json:/);
		} else {
			assert.match(description("check_requirements"), /help true/);
			assert.doesNotMatch(description("check_requirements"), /Format of requirements.json:/);
			const size = tools.reduce((sum, { name, description, parameters }) =>
				sum + JSON.stringify({ name, description, parameters }).length, 0);
			assert.ok(size < 31000, `${size} definition characters`);
		}
	});
}
