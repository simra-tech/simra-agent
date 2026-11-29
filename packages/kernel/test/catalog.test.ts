// The adapter catalogue: the first sentence of a description, the short and the full list of the built-in adapters,
// the full description of one operation, and the adapters of a design root.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { adapterCatalog, adapterDirs, adapterManifests, BUILTIN_ADAPTER_DIR, operationHelp, operationSummary, SUMMARY_MAX } from "../src/index.ts";

test("the summary of a description is its first sentence; a stop inside brackets or inside a name does not end it", () => {
	assert.equal(operationSummary("Check a log. Inputs: log (a path)."), "Check a log.");
	assert.equal(operationSummary("Probe the classes (section device_probe.<pdk>: one deck. Two files.) of the pack. Inputs: pdk."), "Probe the classes (section device_probe.<pdk>: one deck. Two files.) of the pack.");
	assert.equal(operationSummary("Read work/result.json and give records. Inputs: none."), "Read work/result.json and give records.");
	// A text without a sentence end is its own summary; line breaks become spaces.
	assert.equal(operationSummary("Run the deck\nonce"), "Run the deck once");
	// A long first sentence is cut at a word.
	const long = operationSummary(`Run ${"a very long list of words ".repeat(20)}now. Inputs: x.`);
	assert.ok(long.length <= SUMMARY_MAX, String(long.length));
	assert.match(long, / (of|list|words|very|long|a)\.\.\.$/);
	assert.ok(!long.includes("Inputs"));
});

test("the short list has one line for each operation of the built-in adapters and is a small part of the full list", () => {
	const dirs = [BUILTIN_ADAPTER_DIR];
	const manifests = adapterManifests(dirs);
	assert.ok(manifests.length >= 5);
	const short = adapterCatalog(dirs, "short").split("\n");
	const full = adapterCatalog(dirs, "full");
	const count = manifests.reduce((n, m) => n + Object.keys(m.operations).length, 0);
	assert.equal(short.length, count);
	for (const m of manifests) {
		for (const [op, { description }] of Object.entries(m.operations)) {
			const head = `- adapter "${m.name}", operation "${op}": `;
			const line = short.find((l) => l.startsWith(head));
			assert.ok(line, `${m.name} ${op} is not in the short list`);
			assert.ok(line.length <= head.length + SUMMARY_MAX, `${m.name} ${op}: ${line.length} characters`);
			// The line says what the operation does: it starts as the description starts.
			assert.ok(description.replace(/\s+/g, " ").startsWith(line.slice(head.length).replace(/\.\.\.$/, "")), `${m.name} ${op}`);
			// The full list has the whole description.
			assert.ok(full.includes(head + description), `${m.name} ${op} is not whole in the full list`);
		}
	}
	assert.ok(short.join("\n").length * 4 < full.length, `short ${short.join("\n").length}, full ${full.length}`);
});

test("operationHelp gives the whole description of one operation, or of each operation of an adapter", () => {
	const dirs = [BUILTIN_ADAPTER_DIR];
	const ngspice = adapterManifests(dirs).find((m) => m.name === "ngspice")!;
	const one = operationHelp(dirs, "ngspice", "simulate");
	assert.equal(one.found, true);
	assert.deepEqual(one.shown, ["ngspice|simulate"]);
	assert.ok(one.text.includes(ngspice.operations.simulate.description));
	assert.ok(!one.text.includes(ngspice.operations.lint.description));
	assert.match(one.text, /^adapter "ngspice" \(version \S+\), operation "simulate":\n/);
	const all = operationHelp(dirs, "ngspice");
	assert.deepEqual(all.shown, Object.keys(ngspice.operations).map((op) => `ngspice|${op}`));
	for (const { description } of Object.values(ngspice.operations)) assert.ok(all.text.includes(description));
});

test("an unknown adapter or operation is not found, and the answer names what exists", () => {
	const dirs = [BUILTIN_ADAPTER_DIR];
	const noAdapter = operationHelp(dirs, "spectre");
	assert.equal(noAdapter.found, false);
	assert.deepEqual(noAdapter.shown, []);
	assert.match(noAdapter.text, /adapter "spectre" not found\. Adapters: .*ngspice/);
	const noOperation = operationHelp(dirs, "ngspice", "simulat");
	assert.equal(noOperation.found, false);
	assert.match(noOperation.text, /has no operation "simulat"\. Operations: .*simulate/);
});

test("the adapters of a design root are listed, and an adapter of the design root comes before a built-in one of the same name", (t) => {
	const root = mkdtempSync(join(tmpdir(), "simra-catalog-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const manifest = (name: string, description: string) => {
		mkdirSync(join(root, "adapters", name), { recursive: true });
		writeFileSync(join(root, "adapters", name, "adapter.json"), JSON.stringify({ contract: "simra.adapter/0", name, version: "9.9.9", command: ["true"], operations: { run: { description } } }));
	};
	manifest("mytool", "Run my tool. Inputs: deck.");
	manifest("ngspice", "The ngspice of this design. Inputs: none.");
	mkdirSync(join(root, "adapters", "broken"), { recursive: true });
	writeFileSync(join(root, "adapters", "broken", "adapter.json"), "{ not json");
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: ["adapters"] }));

	const dirs = adapterDirs(root);
	assert.equal(dirs.at(-1), BUILTIN_ADAPTER_DIR);
	const short = adapterCatalog(dirs, "short");
	assert.match(short, /- adapter "mytool", operation "run": Run my tool\.\n/);
	assert.match(short, /- adapter "ngspice", operation "run": The ngspice of this design\./);
	assert.doesNotMatch(short, /adapter "ngspice", operation "simulate"/);
	assert.doesNotMatch(short, /broken/);
	assert.match(operationHelp(dirs, "mytool", "run").text, /version 9\.9\.9.*\nRun my tool\. Inputs: deck\./);
	// Without a design root, and for a root without a config file, only the built-in adapters.
	assert.deepEqual(adapterDirs(), [BUILTIN_ADAPTER_DIR]);
	assert.match(adapterCatalog(adapterDirs(join(root, "adapters")), "short"), /adapter "ngspice", operation "simulate"/);
});
