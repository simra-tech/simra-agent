// The xyce adapter on the model libraries of two PDKs in the environment image. The adapter has no PDK facts: the
// decks and the library paths are the caller's (this test). What the test shows:
// 1. ihp-sg13g2 (Xyce libraries of the kit): parse finds one model gap, the PSP 103 MOS card (Xyce rejects its
//    parameters), and fidelity warnings for the HBT card (safe-operating parameters that Xyce ignores). A one-point
//    HB of a common-emitter npn13G2 stage at 61 GHz converges.
//    With temperature_method dtemp_tf at 85 C, an npn13G2l stage gets the shift and gives the result of the global
//    temperature; a deck without an HBT is refused.
//    hb_limits of two HBTs: when Nx of one is an expression, the limit on the current per emitter has no value.
// 2. sky130A (no Xyce library in the kit; the ngspice library is read by Xyce): parse finds no model gap, and a
//    fidelity warning that Xyce replaces BSIM4 version 4.5 by its oldest supported version.
// It runs only with SIMRA_TEST_IMAGE, an image with Xyce, python3 and both PDKs under /foss/pdks (optional:
// SIMRA_TEST_ENGINE, SIMRA_TEST_CPUS). A skipped case is reported as skipped: that check did not run.

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runExperiment } from "@simra-tech/kernel";

const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";
const config = {
	kind: "container",
	engine: process.env.SIMRA_TEST_ENGINE ?? "podman",
	image: process.env.SIMRA_TEST_IMAGE,
	cpus: process.env.SIMRA_TEST_CPUS,
	env: { HOME: "/tmp", PDK_ROOT: "/foss/pdks" },
};

function setup(t, files, env = {}) {
	const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-xyce-pdk-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ environments: { eda: { ...config, env: { ...config.env, ...env } } } }));
	for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
	return root;
}
const why = (r) => JSON.stringify(r.errors.concat(r.diagnostics.map((d) => d.message))).slice(0, 3000);
const IHP = "$PDK_ROOT/ihp-sg13g2/libs.tech/xyce/models";

test("xyce parse on ihp-sg13g2: the PSP MOS card is a gap, the HBT card parses (container)", { skip, timeout: 300_000 }, async (t) => {
	const root = setup(t, { "dev.cir": "* one MOS and one HBT\nxm1 d g 0 0 sg13_lv_nmos w=1u l=0.13u\nxq1 d g 0 0 npn13G2 Nx=1\nvd d 0 1\nvg g 0 0.8\n.op\n" });
	const { result } = await runExperiment({ root, adapter: "xyce", operation: "parse", environment: "eda", inputs: {
		deck: "dev.cir", libs: [{ path: `${IHP}/cornerMOSlv.lib`, section: "mos_tt" }, { path: `${IHP}/cornerHBT.lib`, section: "hbt_typ" }] } });
	assert.equal(result.status, "completed", why(result));
	assert.equal(result.measurements.model_gaps.value, 1, why(result));
	const gap = result.diagnostics.find((d) => d.message.startsWith("parameter unrecognized"));
	assert.ok(gap && /PSP103/i.test(gap.message) && gap.source.endsWith("sg13g2_moslv_mod.lib:74"), why(result));
	assert.ok(result.diagnostics.some((d) => d.message.startsWith("parameter ignored") && d.message.includes("VBE_MAX")), why(result));
	assert.ok(result.input_files.files.some((f) => f.role === "model" && f.path.endsWith("cornerHBT.lib")));
	t.diagnostic(`ihp-sg13g2: ${result.report.join(" | ")}`);
});

test("xyce hb on ihp-sg13g2: a one-point HB of an npn13G2 stage converges (container)", { skip, timeout: 300_000 }, async (t) => {
	const deck = `* npn13G2 common emitter at 61 GHz (ideal L, C, R)
vbias bb 0 0.88
lchoke bb b 1n
vin in 0 sin(0 0.05 61e9)
cin in b 100f
vcc vcc 0 1.5
lload vcc c 60p
rload vcc c 300
cout c out 100f
rout out 0 50
x1 c b 0 0 npn13G2 Nx=4
`;
	const root = setup(t, { "ce.cir": deck });
	const { result } = await runExperiment({ root, adapter: "xyce", operation: "hb", environment: "eda", inputs: {
		deck: "ce.cir", libs: [{ path: `${IHP}/cornerHBT.lib`, section: "hbt_typ" }], tones: [61e9], harmonics: 9, startup_periods: 4,
		ports: { out: { node: "out", r_ohm: 50 } }, dc_currents: ["vcc"] } });
	assert.equal(result.status, "completed", why(result));
	assert.ok(result.measurements.p_out_h1_dbm.value > -40, `${result.measurements.p_out_h1_dbm.value}`);
	assert.ok(result.measurements.i_vcc_a.value < 0, "the supply delivers current");
	t.diagnostic(`ihp-sg13g2 hb: P(h1) ${result.measurements.p_out_h1_dbm.value.toFixed(2)} dBm, I(vcc) ${result.measurements.i_vcc_a.value}`);
});

test("xyce hb dtemp_tf on ihp-sg13g2: the shift reaches an npn13G2l, and the result is that of the global temperature (container)", { skip, timeout: 600_000 }, async (t) => {
	// 85 C: the global temperature converges for this stage, so it is the reference for the method.
	const stage = (device) => `* common emitter at 61 GHz (ideal L, C, R)
vbias bb 0 0.88
lchoke bb b 1n
vin in 0 sin(0 0.05 61e9)
cin in b 100f
vcc vcc 0 1.5
lload vcc c 60p
rload vcc c 300
cout c out 100f
rout out 0 50
${device}
`;
	const root = setup(t, { "long.cir": stage("x1 c b 0 0 npn13G2l Nx=4"), "none.cir": stage("r1 c 0 1k") });
	const inputs = { libs: [{ path: `${IHP}/cornerHBT.lib`, section: "hbt_typ" }], tones: [61e9], harmonics: 9, startup_periods: 4,
		ports: { out: { node: "out", r_ohm: 50 } }, dc_currents: ["vcc"], temp_c: 85 };
	const run = async (deck, method) => (await runExperiment({ root, adapter: "xyce", operation: "hb", environment: "eda",
		inputs: { ...inputs, deck, temperature_method: method } })).result;
	const shifted = await run("long.cir", "dtemp_tf");
	const global = await run("long.cir", "global");
	assert.equal(shifted.status, "completed", why(shifted));
	assert.equal(global.status, "completed", why(global));
	assert.ok(shifted.diagnostics.some((d) => d.message.includes("dtemp=58 on 1 HBT instances (npn13g2l: 1)")), why(shifted));
	for (const name of ["p_out_h1_dbm", "p_out_h2_dbm"]) {
		assert.ok(Math.abs(shifted.measurements[name].value - global.measurements[name].value) < 0.01,
			`${name}: dtemp_tf ${shifted.measurements[name].value}, global ${global.measurements[name].value}`);
	}
	assert.ok(Math.abs(shifted.measurements.i_vcc_a.value / global.measurements.i_vcc_a.value - 1) < 1e-4);
	// A deck without an HBT: the method would shift no device. It is refused, not run at 27 C.
	const none = await run("none.cir", "dtemp_tf");
	assert.equal(none.status, "failed");
	assert.ok(none.diagnostics.some((d) => d.severity === "error" && d.message.includes("applies to no device")), why(none));
	t.diagnostic(`ihp-sg13g2 hb at 85 C, npn13G2l: P(h1) dtemp_tf ${shifted.measurements.p_out_h1_dbm.value.toFixed(4)} dBm, global ${global.measurements.p_out_h1_dbm.value.toFixed(4)} dBm`);
});

test("xyce hb_limits on ihp-sg13g2: a device without a number for Nx gives no worst case (container)", { skip, timeout: 600_000 }, async (t) => {
	// Two npn13G2 in parallel. x2 has four emitters and carries about four times the current of x1.
	const stage = (nx) => `* two npn13G2, common emitter at 61 GHz (ideal L, C, R)
vbias bb 0 0.88
lchoke bb b 1n
vin in 0 sin(0 0.05 61e9)
cin in b 100f
vcc vcc 0 1.5
lload vcc c 60p
rload vcc c 300
cout c out 100f
rout out 0 50
.param copies=4
x1 c b 0 0 npn13G2 Nx=1
x2 c b 0 0 npn13G2 Nx=${nx}
`;
	const root = setup(t, { "expr.cir": stage("{copies}"), "number.cir": stage("4") }, { PDK: "ihp-sg13g2" });
	const run = async (deck) => (await runExperiment({ root, adapter: "xyce", operation: "hb_limits", environment: "eda", inputs: {
		deck, libs: [{ path: `${IHP}/cornerHBT.lib`, section: "hbt_typ" }], tones: [61e9], harmonics: 9, startup_periods: 4,
		ports: { out: { node: "out", r_ohm: 50 } }, dc_currents: ["vcc"] } })).result;
	const expr = await run("expr.cir");
	assert.equal(expr.status, "completed", why(expr));
	const partial = expr.measurements["limit.hbt_ic_per_emitter_max.mean"];
	assert.deepEqual([partial.status, partial.value], ["failed", null], JSON.stringify(partial));
	assert.match(partial.reason, /x2:qnpn13g2/);
	assert.ok(expr.diagnostics.some((d) => d.severity === "warning" && d.message.includes("Nx={copies} is not a number")), why(expr));
	// The voltages of both devices are known: these limits keep their worst case.
	assert.equal(expr.measurements["limit.hbt_vce_max.mean"].status, "measured");
	// Control: with a number, the worst case is the larger current per emitter of the two devices.
	const number = await run("number.cir");
	assert.equal(number.status, "completed", why(number));
	const full = number.measurements["limit.hbt_ic_per_emitter_max.mean"];
	assert.equal(full.status, "measured", JSON.stringify(full));
	assert.ok(full.value > 1e-3 && full.value < 2e-3, `${full.value}`);
	t.diagnostic(`ihp-sg13g2 hb_limits: I_C per emitter ${full.value} A with Nx=4; with Nx={copies}: ${partial.reason}`);
});

test("xyce parse on sky130A (ngspice library): no gap, BSIM4 version substituted (container)", { skip, timeout: 600_000 }, async (t) => {
	const root = setup(t, { "dev.cir": "* one 1.8 V NMOS\nxm1 d g 0 0 sky130_fd_pr__nfet_01v8 w=1 l=0.15\nvd d 0 1\nvg g 0 0.8\n.op\n" });
	const { result } = await runExperiment({ root, adapter: "xyce", operation: "parse", environment: "eda", inputs: {
		deck: "dev.cir", libs: [{ path: "$PDK_ROOT/sky130A/libs.tech/ngspice/sky130.lib.spice", section: "tt" }] } });
	assert.equal(result.status, "completed", why(result));
	assert.equal(result.measurements.model_gaps.value, 0, why(result));
	assert.ok(result.diagnostics.some((d) => d.message.startsWith("version substituted") && d.message.includes("BSIM4 version 4.5")), why(result));
	t.diagnostic(`sky130A: ${result.report.join(" | ")}`);
});
