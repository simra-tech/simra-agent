import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("only the companion receives the pending update and its log reaches the scorer", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "companion-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const engine = join(dir, "engine.cjs");
	writeFileSync(engine, `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, "commands"), JSON.stringify(args) + "\\n");
if (args[0] === "image") console.log("fixture");
if (args[0] === "run" && args.includes("-d")) console.log("detached");
if (args[0] === "logs") console.log("skipped: final answer.json exists");
`, { mode: 0o755 });
	const task = { name: "update", environment: "eda", prompt: "prompt", score: "score.mjs", files: { "simra.config.json": "config.json" },
		companion: { script: "update.sh", files: { "future": "future" } } };
	for (const d of ["packages", "adapters", "technologies", "workarounds"]) mkdirSync(join(dir, d));
	writeFileSync(join(dir, "task.json"), JSON.stringify(task));
	writeFileSync(join(dir, "config.json"), JSON.stringify({ environments: { eda: { kind: "container", image: "fixture", engine } } }));
	writeFileSync(join(dir, "future"), "second revision");
	writeFileSync(join(dir, "update.sh"), "#!/bin/sh\ntrue\n");
	writeFileSync(join(dir, "prompt"), "Inspect the first revision.");
	writeFileSync(join(dir, "score.mjs"), "export const score = () => ({max: {}});");
	const runs = join(dir, "runs");
	const result = spawnSync(process.execPath, [new URL("../evals/run-arm.mjs", import.meta.url).pathname, dir, "pi", "--runs", runs, "--harness", dir, "--upstream", "http://127.0.0.1:1"], {
		env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", SIMRA_PROXY_RELAY: "1", DEEPSEEK_API_KEY: "fixture" }, encoding: "utf8",
	});
	assert.equal(result.status, 1, result.stderr); // The fixture makes zero model calls.
	const commands = readFileSync(join(dir, "commands"), "utf8").trim().split("\n").map(JSON.parse);
	const agent = commands.find((args) => args[0] === "run" && args.includes("pi"));
	assert.ok(agent, result.stderr);
	assert.equal(agent.some((arg) => arg.includes("/companion:ro")), false);
	const companion = commands.find((args) => args[0] === "run" && args.some((arg) => arg.endsWith(":/companion:ro")));
	assert.ok(companion.includes("/companion/update.sh"));
	assert.ok(companion.some((arg) => arg.endsWith(":/work")));
	const run = join(runs, readdirSync(runs)[0]);
	assert.match(readFileSync(join(run, "state/companion.log"), "utf8"), /^skipped:/);
	assert.equal(JSON.parse(readFileSync(join(run, "score.json"))).companion_delivery, "skipped");
});
