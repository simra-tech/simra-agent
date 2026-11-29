// The stability diagnosis of the ngspice adapter on the MIM capacitor of two PDKs, in the environment image.
// The bench is a parallel tank: 1 nH and one 12 um x 12 um MIM capacitor of the PDK at node a, between two RF ports.
// The adapter has no PDK facts: the device name, its size parameters and its capacitance per area are in the
// technology pack (ngspice.capacitors.<pdk>). This test reads the same facts from the pack to place the sweep at the
// resonance, so it has no density of its own. What the test shows, for ihp-sg13g2 and for sky130A:
// 1. simulate writes the 2-port of the bench with wrs2p (real ngspice, the model library of the PDK);
// 2. stability_diagnosis finds the resonance on node a in the simulation, and pairs the inductor with the MIM device
//    at the frequency that the pack facts give (within 5 % of the simulated resonance);
// 3. input_files of the record has the deck, the Touchstone file, the pack (role "technology") and the model
//    library of the PDK, and is complete.
// It runs only with SIMRA_TEST_IMAGE, an image with ngspice, python3 and both PDKs under /foss/pdks (optional:
// SIMRA_TEST_ENGINE, SIMRA_TEST_CPUS). A skipped case is reported as skipped: that check did not run.

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runExperiment } from "@simra-tech/kernel";

const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";
const L_H = 1e-9;
const SIDE_M = 12e-6;

const cases = [
	{ pdk: "ihp-sg13g2", pack: "ihp-sg13", device: "cap_cmim", libs: [{ path: "$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerCAP.lib", section: "cap_typ" }] },
	{ pdk: "sky130A", pack: "sky130", device: "sky130_fd_pr__cap_mim_m3_1", libs: [{ path: "$PDK_ROOT/sky130A/libs.tech/ngspice/sky130.lib.spice", section: "tt" }] },
];

/** The capacitor line of the bench and the resonance with L_H, from the facts of the pack. */
function fromPack(c) {
	const pack = JSON.parse(readFileSync(new URL(`../technologies/${c.pack}/technology.json`, import.meta.url), "utf8"));
	const fact = pack.ngspice.capacitors[c.pdk][c.device];
	const name = (role) => Object.keys(fact.params).find((p) => fact.params[p].role === role);
	const side = Number((SIDE_M / pack.ngspice.size_unit_m).toPrecision(6));
	const farad = fact.density_f_per_m2 * SIDE_M * SIDE_M;
	return { line: `Xcap a 0 ${c.device} ${name("width")}=${side} ${name("length")}=${side}`, farad, f0: 1 / (2 * Math.PI * Math.sqrt(L_H * farad)) };
}

for (const c of cases) {
	test(`stability_diagnosis pairs the MIM capacitor of ${c.pdk} from the technology pack (container)`, { skip, timeout: 600_000 }, async (t) => {
		const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-stab-"));
		t.after(() => rmSync(root, { recursive: true, force: true }));
		const config = {
			kind: "container",
			engine: process.env.SIMRA_TEST_ENGINE ?? "podman",
			image: process.env.SIMRA_TEST_IMAGE,
			cpus: process.env.SIMRA_TEST_CPUS,
			env: { HOME: "/tmp", PDK_ROOT: "/foss/pdks", PDK: c.pdk },
		};
		writeFileSync(join(root, "simra.config.json"), JSON.stringify({ environments: { eda: config } }));
		const { line, farad, f0 } = fromPack(c);
		const deck = [
			"* parallel tank between two RF ports",
			"V1 p1 0 dc 0 ac 1 portnum 1 z0 50",
			"V2 p2 0 dc 0 ac 0 portnum 2 z0 50",
			"R1 p1 a 200",
			"R2 a p2 200",
			`L1 a 0 ${L_H}`,
			line,
			".control",
			`sp lin 5 ${0.98 * f0} ${1.02 * f0}`,
			"let Rbase = 50",
			"wrs2p tank.s2p",
			".endc",
			".end",
		];
		writeFileSync(join(root, "tank.spice"), `${deck.join("\n")}\n`);
		const why = (r) => JSON.stringify(r.errors.concat(r.diagnostics.map((d) => d.message))).slice(0, 3000);

		const bench = await runExperiment({ root, adapter: "ngspice", operation: "simulate", environment: "eda", inputs: { deck: "tank.spice", libs: c.libs } });
		assert.equal(bench.result.status, "completed", why(bench.result));
		const s2p = bench.result.outputs.find((o) => o.path.endsWith("tank.s2p"));
		assert.ok(s2p, `the bench wrote no Touchstone file: ${why(bench.result)}`);

		const { result } = await runExperiment({ root, adapter: "ngspice", operation: "stability_diagnosis", environment: "eda", inputs: {
			deck: "tank.spice", libs: c.libs, touchstone: s2p.path, window: 0.3 } });
		assert.equal(result.status, "completed", why(result));
		assert.equal(result.measurements.element_pairs.value, 1, why(result));
		const out = JSON.parse(readFileSync(join(root, result.outputs.find((o) => o.role === "stability_diagnosis").path), "utf8"));
		assert.deepEqual([out.capacitors.status, out.capacitors.technology, out.capacitors.pdk], ["read", c.pack, c.pdk]);
		const pair = out.element_pairs[0];
		assert.equal(pair.node, "a");
		assert.ok(pair.c.includes(c.device) && pair.c_from.includes("estimate"), JSON.stringify(pair));
		assert.ok(Math.abs(pair.c_f / farad - 1) < 1e-9, `${pair.c_f} F against ${farad} F of the pack facts`);
		// The simulation with the model of the PDK agrees with the estimate: the area capacitance without the perimeter part.
		const node = out.nodes.find((n) => n.node === "a");
		assert.ok(Math.abs(node.resonance_hz / pair.f_res_hz - 1) < 0.05, `simulated ${node.resonance_hz} Hz, pair ${pair.f_res_hz} Hz`);
		const roles = new Set(result.input_files.files.map((f) => f.role));
		for (const role of ["deck", "touchstone", "technology", "model"]) assert.ok(roles.has(role), `no input file with the role ${role}: ${JSON.stringify([...roles])}`);
		assert.equal(result.input_files.complete, true, why(result));
		assert.ok(result.input_files.files.some((f) => f.role === "technology" && f.path.endsWith(`${c.pack}/technology.json`)));
		assert.equal(result.input_files.files.find((f) => f.role === "touchstone").sha256, s2p.sha256);
		t.diagnostic(`${c.pdk}: pair ${(pair.f_res_hz / 1e9).toFixed(3)} GHz (${(farad * 1e15).toFixed(1)} fF from the pack), simulated resonance ${(node.resonance_hz / 1e9).toFixed(3)} GHz`);
	});
}
