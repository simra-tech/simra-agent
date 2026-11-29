// The adapter list of run_experiment against a fake pi API. Short form (default): names in the tool description, one line per operation on demand. The tool
// adapter_help gives the full description, and a first call of an operation that the session did not read gets the
// description with its result, once. Full form (SIMRA_ADAPTER_CATALOG=full): the tool description as before.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { adapterCatalog, BUILTIN_ADAPTER_DIR } from "@simra-tech/kernel";
import extension, { catalogForm, CATALOG_HEAD } from "../index.ts";

const fakeAdapters = new URL("../../kernel/test/fixtures/adapters", import.meta.url).pathname;
const FAKE_RUN = "Test adapter. inputs.mode selects the behaviour.";

function start(formValue: string | undefined): Map<string, any> {
	const before = process.env.SIMRA_ADAPTER_CATALOG;
	if (formValue === undefined) delete process.env.SIMRA_ADAPTER_CATALOG;
	else process.env.SIMRA_ADAPTER_CATALOG = formValue;
	const tools = new Map<string, any>();
	try {
		extension({ registerTool: (tool: any) => tools.set(tool.name, tool), registerCommand: () => {}, on: () => {} } as any);
	} finally {
		if (before === undefined) delete process.env.SIMRA_ADAPTER_CATALOG;
		else process.env.SIMRA_ADAPTER_CATALOG = before;
	}
	return tools;
}

function designRoot(t: { after: (fn: () => void) => void }): string {
	const root = mkdtempSync(join(tmpdir(), "simra-catalog-ext-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [fakeAdapters] }));
	return root;
}

const run = (tools: Map<string, any>, root: string, id: string, operation = "run") =>
	tools.get("run_experiment").execute(id, { adapter: "fake", operation, inputs: { mode: "ok" }, purpose: "test" }, undefined, undefined, { cwd: root });

test("the form is short unless SIMRA_ADAPTER_CATALOG is full", () => {
	assert.equal(catalogForm({}), "short");
	assert.equal(catalogForm({ SIMRA_ADAPTER_CATALOG: "full" }), "full");
	assert.equal(catalogForm({ SIMRA_ADAPTER_CATALOG: "FULL " }), "short");
});

test("short form: run_experiment lists operation names and adapter_help gives the short catalog", async (t) => {
	const tools = start(undefined);
	const description: string = tools.get("run_experiment").description;
	const short = adapterCatalog([BUILTIN_ADAPTER_DIR], "short");
	const full = adapterCatalog([BUILTIN_ADAPTER_DIR], "full");
	assert.match(description, /ngspice: [^\n]*simulate/);
	assert.match(description, /Before the first call of an operation, read its inputs and limits with adapter_help/);
	const catalog = (await tools.get("adapter_help").execute("list", {}, undefined, undefined, { cwd: designRoot(t) })).content[0].text;
	assert.ok(catalog.includes(short.split("\n")[0]));
	assert.match(catalog, /adapter "fake", operation "run": Test adapter\./);
	await assert.rejects(tools.get("adapter_help").execute("help", { operation: "run" }, undefined, undefined, { cwd: designRoot(t) }), /Give the adapter/);
	assert.ok(!description.includes(short));
	// The description is smaller than the full adapter list alone by a factor of 4 or more.
	assert.ok(description.length * 4 < full.length + description.length - short.length, `${description.length} characters`);
	assert.ok(tools.get("adapter_help"), "adapter_help is not registered");
	assert.match(tools.get("adapter_help").promptGuidelines.join(" "), /Before the first call of an adapter operation/);
});

test("short form: adapter_help gives the full description, also of an adapter of the design root, and names what exists for a wrong name", async (t) => {
	const tools = start(undefined);
	const root = designRoot(t);
	const help = tools.get("adapter_help");
	const builtin = await help.execute("h1", { adapter: "ngspice", operation: "simulate" }, undefined, undefined, { cwd: root });
	assert.equal(builtin.details.found, true);
	assert.match(builtin.content[0].text, /^adapter "ngspice" \(version \S+\), operation "simulate":\nRun one ngspice batch simulation.*Inputs: /s);
	const own = await help.execute("h2", { adapter: "fake" }, undefined, undefined, { cwd: root });
	assert.deepEqual(own.details.operations, ["run", "check_design", "pack_propose", "pack_check"]);
	assert.ok(own.content[0].text.includes(FAKE_RUN));
	const wrong = await help.execute("h3", { adapter: "fake", operation: "simulate" }, undefined, undefined, { cwd: root });
	assert.equal(wrong.details.found, false);
	assert.match(wrong.content[0].text, /has no operation "simulate"\. Operations: run, check_design/);
});

test("short form: the first call of an operation without adapter_help gets its description with the result, once", async (t) => {
	const tools = start(undefined);
	const root = designRoot(t);
	const first = (await run(tools, root, "c1")).content[0].text;
	assert.match(first, /^experiment \S+: completed/);
	assert.match(first, /first call of this operation in the session, without adapter_help\. Check the inputs of the call against its description:\nadapter "fake" \(version 0\.0\.1\), operation "run":\n/);
	assert.ok(first.includes(FAKE_RUN));
	const second = (await run(tools, root, "c2")).content[0].text;
	assert.match(second, /^experiment \S+: completed/);
	assert.doesNotMatch(second, /first call of this operation/);
	// Another operation of the same adapter gets its own note.
	assert.match((await run(tools, root, "c3", "check_design")).content[0].text, /operation "check_design":\nThe same as run/);
});

test("short form: after adapter_help the first call has no note; a job list gets one note per operation that was not read", async (t) => {
	const tools = start(undefined);
	const root = designRoot(t);
	await tools.get("adapter_help").execute("h1", { adapter: "fake", operation: "run" }, undefined, undefined, { cwd: root });
	assert.doesNotMatch((await run(tools, root, "c1")).content[0].text, /first call of this operation|inputs\.mode selects/);
	const job = (operation: string) => ({ adapter: "fake", operation, inputs: { mode: "ok" } });
	const jobs = await tools.get("run_jobs").execute("j1", { jobs: [job("run"), job("check_design"), job("check_design")] }, undefined, undefined, { cwd: root });
	const text: string = jobs.content[0].text;
	assert.equal(text.match(/first call of this operation/g)?.length, 1);
	assert.match(text, /operation "check_design":\nThe same as run/);
	// Each session has its own list: a new session gets the note again.
	assert.match((await run(start(undefined), root, "c2")).content[0].text, /first call of this operation/);
});

test("full form: the description has the whole text of each operation, no adapter_help, and no note with a result", async (t) => {
	const tools = start("full");
	const root = designRoot(t);
	const description: string = tools.get("run_experiment").description;
	assert.ok(description.endsWith(`${CATALOG_HEAD.full}\n${adapterCatalog([BUILTIN_ADAPTER_DIR], "full")}`));
	assert.doesNotMatch(description, /adapter_help/);
	assert.equal(tools.get("adapter_help"), undefined);
	const first = (await run(tools, root, "c1")).content[0].text;
	assert.match(first, /^experiment \S+: completed/);
	assert.doesNotMatch(first, /first call of this operation|inputs\.mode selects/);
});
