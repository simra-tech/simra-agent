// The operation operating_point of the ngspice adapter at the params and the temperature of the request, with real
// ngspice and the PDK models, on two PDKs (IHP SG13G2 and SKY130A): one NMOS with its gate at the parameter "bias"
// (0.5 V in the deck). The request with bias 0.9 and 125 degrees C must give vgs = 0.9 V, the temperature in the
// ngspice log, and another drain current than the nominal run. The control is the run without params and temp_c:
// the values of the deck.
// It runs only with SIMRA_TEST_IMAGE, an image with ngspice, python3 and the two PDKs under /foss/pdks (optional:
// SIMRA_TEST_ENGINE, SIMRA_TEST_CPUS). A skipped case is reported as skipped: that check did not run.

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runExperiment } from "@simra-tech/kernel";

const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";

const PDKS = {
	"ihp-sg13g2": {
		userinit: "/foss/pdks/ihp-sg13g2/libs.tech/ngspice",
		lib: { path: "$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib", section: "mos_tt" },
		device: "X1 d g 0 0 sg13_lv_nmos w=1u l=0.3u",
	},
	sky130A: {
		userinit: "/headless",
		lib: { path: "$PDK_ROOT/sky130A/libs.tech/ngspice/sky130.lib.spice", section: "tt" },
		device: "X1 d g 0 0 sky130_fd_pr__nfet_01v8 w=1 l=0.3",
	},
};

for (const [pdk, { userinit, lib, device }] of Object.entries(PDKS)) {
	test(`ngspice operating_point uses params and temp_c of the request on ${pdk} (container)`, { skip, timeout: 600_000 }, async (t) => {
		const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-op-"));
		t.after(() => rmSync(root, { recursive: true, force: true }));
		const env = { PDK_ROOT: "/foss/pdks", PDK: pdk, SPICE_USERINIT_DIR: userinit, HOME: "/tmp" };
		const config = { kind: "container", engine: process.env.SIMRA_TEST_ENGINE ?? "podman", image: process.env.SIMRA_TEST_IMAGE, cpus: process.env.SIMRA_TEST_CPUS, env };
		writeFileSync(join(root, "simra.config.json"), JSON.stringify({ environments: { eda: config } }));
		writeFileSync(join(root, "nmos.spice"), `* one NMOS, the gate at the parameter bias\n.param bias=0.5\nVg g 0 {bias}\nVd d 0 1\n${device}\n.end\n`);
		const run = async (inputs) => {
			const { id, result } = await runExperiment({ root, adapter: "ngspice", operation: "operating_point", environment: "eda", inputs: { deck: "nmos.spice", libs: [lib], ...inputs } });
			assert.equal(result.status, "completed", JSON.stringify(result.errors.concat(result.diagnostics.map((d) => d.message))));
			const m = result.measurements;
			assert.equal(m["x1.vgs"]?.status, "measured", JSON.stringify(Object.keys(m)));
			return { vgs: m["x1.vgs"].value, id: Math.abs(m["x1.id"].value), log: readFileSync(join(root, "simra", "experiments", id, "work", "ngspice.log"), "utf8") };
		};
		const nominal = await run({});
		assert.ok(Math.abs(nominal.vgs - 0.5) < 1e-6, `nominal vgs = ${nominal.vgs}`);
		assert.match(nominal.log, /Doing analysis at TEMP = 27\.0/);

		const hot = await run({ params: { bias: 0.9 }, temp_c: 125 });
		assert.ok(Math.abs(hot.vgs - 0.9) < 1e-6, `vgs = ${hot.vgs}, the request has bias 0.9`);
		assert.match(hot.log, /Doing analysis at TEMP = 125\.0/);
		assert.ok(hot.id > 2 * nominal.id, `id = ${hot.id} at bias 0.9, ${nominal.id} at bias 0.5`);

		// The temperature alone moves the drain current at the bias of the deck.
		const warm = await run({ temp_c: 125 });
		assert.ok(Math.abs(warm.vgs - 0.5) < 1e-6);
		assert.ok(Math.abs(warm.id / nominal.id - 1) > 0.05, `id = ${warm.id} at 125 C, ${nominal.id} at 27 C`);
		t.diagnostic(`${pdk}: id ${nominal.id} A (deck), ${warm.id} A (125 C), ${hot.id} A (bias 0.9, 125 C)`);
	});
}
