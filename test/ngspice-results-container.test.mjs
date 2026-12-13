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

	test(`ngspice: a number with a text after it is not a value (${name})`, { skip, timeout: 120_000 }, async (t) => {
		// Node a has 2 mV. The deck prints "v_mv = 2 mV", "v_unit = 0.002 V" and, with print, "v(a) = 2.000000e-03".
		const simulate = design(t, name, config, ["value-trailers.spice"]);
		const { status, measurements: m, diagnostics } = await simulate("value-trailers.spice", { measurements: { v_mv: "V", v_unit: "V", "v(a)": "V", vmax: "V", trise: "s" } });
		assert.equal(status, "completed", JSON.stringify(diagnostics));
		assert.deepEqual([m.v_mv.status, m.v_mv.value], ["failed", null]);
		assert.match(m.v_mv.reason, /'mV' after the number/);
		// The controls: the plain number, the declared unit as the text, and two forms of meas.
		assert.deepEqual([m["v(a)"].status, m["v(a)"].value, m.v_unit.status, m.v_unit.value], ["measured", 0.002, "measured", 0.002]);
		assert.equal(m.vmax.status, "measured");
		assert.ok(Math.abs(m.vmax.value - 1) < 1e-3, `vmax = ${m.vmax.value}`);
		// 10 % to 90 % of an RC step with 1 us: ln(9) us.
		assert.ok(Math.abs(m.trise.value / (Math.log(9) * 1e-6) - 1) < 0.01, `trise = ${m.trise.value}`);
	});

	test(`ngspice: without the map of measurements, a failed .meas is reported and the memory report is not (${name})`, { skip, timeout: 120_000 }, async (t) => {
		// A deck without a control block: ".meas tran vend" has a value, ".meas tran tcross" has no crossing.
		const simulate = design(t, name, config, ["meas-no-control.spice"]);
		const { status, measurements: m, diagnostics } = await simulate("meas-no-control.spice");
		assert.equal(status, "completed", JSON.stringify(diagnostics));
		assert.deepEqual(Object.keys(m).sort(), ["tcross", "vend"]);
		assert.deepEqual([m.tcross.status, m.tcross.value], ["failed", null]);
		// The control: the measurement with a value.
		assert.deepEqual([m.vend.status, m.vend.value], ["measured", 1]);
	});

	test(`ngspice: a run that does not start keeps the requested measurements (${name})`, { skip, timeout: 120_000 }, async (t) => {
		const simulate = design(t, name, config, ["meas-last-measured.spice"]);
		const { status, measurements: m, input_files: files } = await simulate("not-there.spice", { measurements: { f3db: "Hz" } });
		assert.equal(status, "failed");
		assert.deepEqual(m.f3db, { value: null, unit: "Hz", status: "failed", reason: "the run did not start: deck not found: not-there.spice" });
		assert.deepEqual(files, { files: [], complete: false });
		// The control: the deck that is there gives the value and a complete input list.
		const ok = await simulate("meas-last-measured.spice", { measurements: { f3db: "Hz" } });
		assert.deepEqual([ok.status, ok.measurements.f3db.status, ok.input_files.complete], ["completed", "measured", true]);
	});

	test(`ngspice: an input of the wrong type is a failed run with a message, not an error (${name})`, { skip, timeout: 120_000 }, async (t) => {
		const simulate = design(t, name, config, ["meas-last-measured.spice"]);
		// A list of names in the place of the map {name: unit}. Without a response, the runner records the status "error".
		const list = await simulate("meas-last-measured.spice", { measurements: ["f3db"] });
		assert.equal(list.status, "failed", JSON.stringify(list.errors));
		assert.match(list.diagnostics[0].message, /input 'measurements' must be an object/);
		assert.deepEqual([list.measurements.f3db.status, list.measurements.f3db.value], ["failed", null]);
		const libs = await simulate("meas-last-measured.spice", { libs: "corner.lib", measurements: { f3db: "Hz" } });
		assert.equal(libs.status, "failed", JSON.stringify(libs.errors));
		assert.match(libs.diagnostics[0].message, /input 'libs' must be a list/);
		// The control: the map gives the value.
		const ok = await simulate("meas-last-measured.spice", { measurements: { f3db: "Hz" } });
		assert.deepEqual([ok.status, ok.measurements.f3db.status], ["completed", "measured"]);
	});

	test(`ngspice: an aborted analysis is a failed run, a fallback that converges is not (${name})`, { skip, timeout: 120_000 }, async (t) => {
		const simulate = design(t, name, config, ["op-aborted.spice", "op-aborted-second.spice", "op-gmin-stepping.spice"]);
		// No operating point; the control block ends with "quit", so ngspice exits with code 0.
		const aborted = await simulate("op-aborted.spice", { measurements: { "v(a)": "V" } });
		assert.equal(aborted.status, "failed", JSON.stringify(aborted.diagnostics));
		assert.match(aborted.diagnostics[0].message, /op simulation\(s\) aborted/);
		assert.equal(aborted.measurements["v(a)"].value, null);
		// The first op gives 1 V, the second op is aborted: the run fails, the 1 V is not the result of the last op.
		const second = await simulate("op-aborted-second.spice", { measurements: { "v(a)": "V" } });
		assert.equal(second.status, "failed", JSON.stringify(second.measurements));
		// The control: dynamic gmin stepping finds the operating point of a 5 V source, 1 ohm and an exponential element.
		const fallback = await simulate("op-gmin-stepping.spice", { measurements: { "v(a)": "V" } });
		assert.equal(fallback.status, "completed", JSON.stringify(fallback.diagnostics));
		const va = fallback.measurements["v(a)"].value;
		assert.ok(Math.abs(5 - va - 1e-14 * (Math.exp(va / 0.02585) - 1)) < 1e-3, `v(a) = ${va} does not solve the circuit`);
	});
}
