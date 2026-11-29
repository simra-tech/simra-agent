import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

for (const name of ["openroad", "librelane", "ngspice"]) {
	test(`${name} reports its manifest version in the adapter response`, (t) => {
		const dir = fileURLToPath(new URL(`../adapters/${name}/`, import.meta.url));
		const manifest = JSON.parse(readFileSync(join(dir, "adapter.json"), "utf8"));
		const work = mkdtempSync(join(tmpdir(), "simra-version-"));
		t.after(() => rmSync(work, { recursive: true, force: true }));
		const request = join(work, "request.json");
		const response = join(work, "response.json");
		writeFileSync(request, JSON.stringify({ contract: manifest.contract, operation: "unknown", root: work, work_dir: work, response_path: response }));
		const [command, ...args] = manifest.command.map((word) => word.replace("{adapter_dir}", dir));
		const run = spawnSync(command, [...args, request], { encoding: "utf8" });
		assert.equal(run.status, 0, run.stderr);
		assert.equal(JSON.parse(readFileSync(response, "utf8")).adapter_version, manifest.version);
	});
}
