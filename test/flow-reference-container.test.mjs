// Select a tool image with SIMRA_TEST_IMAGE. Set TMPDIR to a directory shared
// with the container engine. Each case stages only its manifest inputs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { containerUser } from "../packages/kernel/src/environments.ts";
import { referenceAnswer } from "./flow-reference-answer.mjs";

const evals = fileURLToPath(new URL("../evals/", import.meta.url));
const image = process.env.SIMRA_TEST_IMAGE;
for (const entry of readdirSync(evals, { withFileTypes: true })) {
	if (!entry.isDirectory() || !entry.name.startsWith("flow-")) continue;
	for (const variant of [entry.name, entry.name + "/control"]) {
		const dir = join(evals, variant);
		if (!existsSync(join(dir, "task.json"))) continue;
		test(variant + " reproduces its tool-set reference", { skip: !image && "SIMRA_TEST_IMAGE is not set" }, async (t) => {
			const root = mkdtempSync(join(realpathSync(tmpdir()), "flow-reference-"));
			t.after(() => rmSync(root, { recursive: true, force: true }));
			const work = join(root, "work"), prep = join(root, "prepare");
			mkdirSync(work);
			mkdirSync(prep);
			const task = JSON.parse(readFileSync(join(dir, "task.json")));
			for (const [dest, files] of [[work, task.files], [prep, task.prepare.files]]) {
				for (const [path, src] of Object.entries(files)) {
					if (path === "simra.local.json") continue;
					mkdirSync(dirname(join(dest, path)), { recursive: true });
					copyFileSync(resolve(dir, src), join(dest, path));
				}
			}
			copyFileSync(resolve(dir, task.prepare.script), join(prep, "prepare.sh"));
			const cpus = process.env.SIMRA_TEST_CPUS;
			const engine = process.env.SIMRA_TEST_ENGINE ?? "podman";
			execFileSync(engine, [
				"run", "--rm", "--pull=never", "--network", "none", ...(cpus ? ["--cpuset-cpus", cpus] : []),
				"-v", work + ":/work", "-v", prep + ":/prepare:ro", "-v", evals + ":/evals:ro",
				"-u", containerUser(engine), "-w", "/work", "-e", "HOME=/tmp", "-e", "PDK_ROOT=/foss/pdks", "-e", "PDK=ihp-sg13g2", image,
				"sh", "-ec", 'sh /prepare/prepare.sh || { test ! -f flow.out || tail -40 flow.out >&2; exit 1; }; node "$1" > reference.json', "sh", "/evals/" + variant + "/reference.mjs",
			], { stdio: ["ignore", "ignore", "pipe"], maxBuffer: 4_000_000 });
			const measured = JSON.parse(readFileSync(join(work, "reference.json")));
			const stamp = JSON.parse(readFileSync(join(work, "flow-toolset.json")));
			assert.deepEqual(measured.tool_versions, stamp);
			const { references } = JSON.parse(readFileSync(join(dir, "expected.json")));
			const reference = Object.values(references).find((r) => Object.keys(stamp).every((k) => r.tool_versions[k] === stamp[k]));
			assert.ok(reference, "no reference for this tool set");
			assert.deepEqual(measured, reference);
			const { score } = await import(pathToFileURL(join(dir, "score.mjs")));
			if (reference.scorable) {
				const answer = referenceAnswer(entry.name, variant.endsWith("/control"), reference.values);
				writeFileSync(join(work, "answer.json"), JSON.stringify(answer));
				const report = score(work);
				assert.equal(report.pass, true, JSON.stringify(report));
				for (const [part, max] of Object.entries(report.max)) assert.equal(report[part], max, part);
			} else {
				assert.equal(score(work).outcome, "unscored");
			}
		});
	}
}
