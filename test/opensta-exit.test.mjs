// Check the documented exit codes against the OpenSTA build in the tool image.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { engineEnv } from "../evals/run-arm.mjs";

const image = process.env.SIMRA_TEST_IMAGE;
test("the documented OpenSTA exit codes match a failed link, EOF and a valid link", { skip: !image && "SIMRA_TEST_IMAGE is not set" }, (t) => {
	const dir = mkdtempSync(join(realpathSync(tmpdir()), "simra-sta-exit-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "input.v"), "module chip(a, y); input a; output y; assign y = a; endmodule\n");
	for (const top of ["missing", "chip"]) writeFileSync(join(dir, top + ".tcl"), `read_verilog input.v\nlink_design ${top}\n`);
	const run = (...args) => spawnSync(process.env.SIMRA_TEST_ENGINE ?? "podman", [
		"run", "--rm", "--pull", "never", "--network", "none", "-v", `${dir}:/work:ro`, "-w", "/work",
		image, "sta", "-no_splash", ...args,
	], { input: "", encoding: "utf8", env: engineEnv() });
	const failed = run("-exit", "missing.tcl");
	const eof = run("missing.tcl");
	for (const r of [failed, eof]) assert.match(r.stdout + r.stderr, /missing is not a verilog module/);
	assert.deepEqual([failed.status, eof.status], [1, 0]);
	const good = run("-exit", "chip.tcl");
	assert.equal(good.status, 0, good.stderr);
	assert.doesNotMatch(good.stdout + good.stderr, /Error:/);

	const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
	const entry = JSON.parse(read("../workarounds/openroad/any.json")).entries.find((w) => w.id === "opensta-link-design-name-not-in-netlist");
	const fixture = read("../adapters/openroad/fixtures/README.md").split("\n").find((line) => line.startsWith("| `sta_not_a_module.log`"));
	for (const text of [entry.gap, fixture]) {
		assert.match(text, new RegExp(`sta -exit [^|.]*exit code ${failed.status}\\b`));
		assert.match(text, new RegExp(`/dev/null[^|.]*exit code ${eof.status}\\b`));
	}
});
