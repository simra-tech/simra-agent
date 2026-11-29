// Generate the references from the task manifests in a shared temporary directory.
// With SIMRA_TEST_IMAGE set, use the image named by the task and verify its provenance.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("../", import.meta.url).pathname;
const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";
for (const family of ["flow-spef-no-resistance", "flow-invalid-slack"]) {
	test(`${family}/sky130: prepare and verify both reference workspaces`, { skip }, (t) => {
		const scratch = mkdtempSync(join(realpathSync(tmpdir()), "flow-sky130-"));
		t.after(() => rmSync(scratch, { force: true, recursive: true }));
		const dir = `evals/${family}/sky130`;
		const rows = {};
		for (const variant of ["seeded", "control"]) {
			const taskDir = variant === "control" ? join(dir, "control") : dir;
			const ws = join(scratch, variant);
			const args = ["evals/flow-sky130-reference.py", taskDir, ws];
			if (variant === "control") args.push("--plain-liberty");
			execFileSync("python3", args, { cwd: root, stdio: "inherit" });
			rows[variant] = JSON.parse(readFileSync(join(ws, "values.json")));
		}
		const { seeded, control } = rows;
		if (family === "flow-spef-no-resistance") {
			assert.equal(seeded.record.res_total_ohm, 0);
			assert.deepEqual(control.record, seeded.lef_res);
			for (const [name, row] of Object.entries(seeded)) {
				assert.ok(Math.abs(row.ws_at_min_period_ns) < 0.002, name);
				if (name !== "record") assert.ok(row.res_total_ohm > 0, name);
			}
		} else {
			assert.equal(seeded.record.buffers, 0);
			assert.ok(seeded.placed.buffers > 0);
			assert.deepEqual(control.record, seeded.placed);
			assert.ok(Math.abs(seeded.placed_min_period.setup_ws_ns) < 0.002);
			assert.doesNotMatch(readFileSync(join(scratch, "control/ws/reports/timing.log"), "utf8"), /\(VIOLATED\)/);
		}
	});
}
