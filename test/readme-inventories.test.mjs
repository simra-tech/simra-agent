import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const operations = (name) => Object.keys(JSON.parse(read(`adapters/${name}/adapter.json`)).operations).sort();
const codeNames = (text) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]).sort();

test("adapter operation inventories match their manifests", () => {
	const status = read("README.md").split("## Tools for RF")[0];
	for (const name of ["ngspice", "xyce", "librelane"]) {
		const start = `- The ${name} adapter `;
		const inventory = status.split(start)[1]?.split(".")[0] ?? "";
		assert.deepEqual(codeNames(inventory), operations(name), name);
	}
	const bullets = read("adapters/xyce/README.md").split("The inputs, measurements")[0];
	const names = [...bullets.matchAll(/^- `([^`]+)`:/gm)].map((match) => match[1]).sort();
	assert.deepEqual(names, operations("xyce"));
});

test("the digital control row lists the Icarus vector operation among available tools", () => {
	const row = read("README.md").split("\n").find((line) => line.startsWith("| Digital control |"));
	const [, , shipped, missing] = row.split("|");
	assert.match(shipped, /`iverilog`/);
	for (const op of operations("iverilog")) assert.ok(codeNames(shipped).includes(op));
	assert.doesNotMatch(missing, /Icarus|iverilog/i);
});
