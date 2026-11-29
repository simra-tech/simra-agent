import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { harnessPayload } from "../evals/harness-payload.mjs";

test("the mounted payload contains runtime files and omits registry and fixture evidence", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "payload-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const checkout = join(dir, "checkout");
	const runtime = ["packages/kernel/src/index.ts", "adapters/tool/adapter.json", "adapters/openroad/compact_timing.json", "technologies/process/technology.json"];
	const evidence = ["adapters/tool/fixtures/run.log", "packages/kernel/test/expected.json", "workarounds/tool/any.json"];
	for (const path of [...runtime, ...evidence]) {
		mkdirSync(dirname(join(checkout, path)), { recursive: true });
		writeFileSync(join(checkout, path), path);
	}
	const { mounts, files } = harnessPayload(checkout, join(dir, "snapshot"));
	const mounted = Object.fromEntries(Object.entries(mounts).map(([from, to]) => [to, from]));
	for (const path of [...evidence, ...runtime]) {
		const [root, ...rest] = path.split("/");
		const file = join(mounted[`/opt/simra-agent/${root}`], ...rest);
		assert.equal(existsSync(file), runtime.includes(path), path);
		if (runtime.includes(path)) {
			writeFileSync(join(checkout, path), "changed");
			assert.equal(readFileSync(file, "utf8"), path);
			assert.equal(files[path], createHash("sha256").update(path).digest("hex"));
		}
	}
	assert.deepEqual(Object.keys(files).sort(), runtime.sort());
});
