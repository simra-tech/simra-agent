// End-to-end: kernel runner + ngspice adapter + real ngspice, on the small decks of adapters/ngspice/fixtures/decks.
// Each case is a result that the adapter must not report as a number or as a completed run. Each has a control:
// the normal case still gives its value.
// "local" needs ngspice and python3 on PATH. "container" runs only when SIMRA_TEST_IMAGE names an image
// that contains ngspice and python3 (optional: SIMRA_TEST_ENGINE podman or docker, default podman;
// SIMRA_TEST_CPUS for taskset).
// A skipped case is reported by the test runner as skipped: that check did not run.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runExperiment } from "@simra-tech/kernel";

const decks = new URL("../adapters/ngspice/fixtures/decks/", import.meta.url).pathname;
const has = (cmd) => {
	try {
		execFileSync(cmd, ["--version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
};
const F3DB_HZ = 1 / (2 * Math.PI * 1e3 * 1e-6);

const environments = {
	local: { config: { kind: "local" }, skip: !(has("ngspice") && has("python3")) && "ngspice or python3 not on PATH" },
	container: {
		config: {
			kind: "container",
			engine: process.env.SIMRA_TEST_ENGINE ?? "podman",
			image: process.env.SIMRA_TEST_IMAGE,
			cpus: process.env.SIMRA_TEST_CPUS,
			env: { HOME: "/tmp" },
		},
		skip: !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set",
	},
};

/** A design root with the named decks, and a function that runs the operation simulate on one of them. */
function design(t, name, config, names) {
	// The real path: on macOS, tmpdir() is under the /var link, which a container engine VM may not have.
	const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-results-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ environments: { [name]: config } }));
	for (const deck of names) copyFileSync(join(decks, deck), join(root, deck));
	return async (deck, inputs = {}) => (await runExperiment({ root, adapter: "ngspice", operation: "simulate", environment: name, inputs: { deck, ...inputs } })).result;
}

for (const [name, { config, skip }] of Object.entries(environments)) {
	test(`ngspice: a failed meas after a value of the same name is failed (${name})`, { skip, timeout: 120_000 }, async (t) => {
		const simulate = design(t, name, config, ["meas-last-failed.spice", "meas-last-measured.spice"]);
		const failed = await simulate("meas-last-failed.spice", { measurements: { f3db: "Hz" } });
		assert.equal(failed.status, "completed", JSON.stringify(failed.diagnostics));
		assert.deepEqual([failed.measurements.f3db.status, failed.measurements.f3db.value], ["failed", null]);
		assert.match(failed.measurements.f3db.reason, /earlier analysis/);
		// The control: the same two analyses in the other order. The last result is the value.
		const measured = await simulate("meas-last-measured.spice", { measurements: { f3db: "Hz" } });
		assert.equal(measured.measurements.f3db.status, "measured", JSON.stringify(measured.measurements));
		assert.ok(Math.abs(measured.measurements.f3db.value / F3DB_HZ - 1) < 5e-3, `f3db = ${measured.measurements.f3db.value}`);
	});
}
