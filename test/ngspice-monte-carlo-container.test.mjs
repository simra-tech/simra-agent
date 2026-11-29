// The operation monte_carlo of the ngspice adapter with real ngspice and the IHP SG13G2 mismatch models: a deck that
// writes a file (wrdata) must leave one file per seed, each with the data of its own seed, and each in the outputs.
// The control is the measurement itself: the three seeds give three values, and work/mc.json has them.
// It runs only with SIMRA_TEST_IMAGE, an image with ngspice, python3 and the IHP SG13G2 PDK under /foss/pdks
// (optional: SIMRA_TEST_ENGINE, SIMRA_TEST_CPUS). A skipped case is reported as skipped: that check did not run.
// A second case: a seed in which ngspice aborts an analysis and then prints a number has no value. Its control is the
// first deck, in the same design root: three seeds with three values.
// SKY130 is not run: its technology pack has no mismatch section.

import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runExperiment } from "@simra-tech/kernel";

const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";

const DECK = `* a diode-connected NMOS with 10 uA: each seed prints its gate voltage and writes it to a file
I1 0 g 10u
X1 g g 0 0 sg13_lv_nmos w=1u l=0.13u
.control
op
let vg = v(g)
print vg
wrdata vg.txt v(g)
.endc
.end
`;

test("ngspice monte_carlo keeps the files that the deck writes, one per seed (container)", { skip, timeout: 600_000 }, async (t) => {
	const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-mc-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const env = { PDK_ROOT: "/foss/pdks", PDK: "ihp-sg13g2", SPICE_USERINIT_DIR: "/foss/pdks/ihp-sg13g2/libs.tech/ngspice", HOME: "/tmp" };
	const config = { kind: "container", engine: process.env.SIMRA_TEST_ENGINE ?? "podman", image: process.env.SIMRA_TEST_IMAGE, cpus: process.env.SIMRA_TEST_CPUS, env };
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ environments: { eda: config } }));
	writeFileSync(join(root, "diode.spice"), DECK);
	const { id, result } = await runExperiment({
		root,
		adapter: "ngspice",
		operation: "monte_carlo",
		environment: "eda",
		inputs: { deck: "diode.spice", libs: [{ path: "$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib", section: "mos_tt" }], seeds: 3, parallel: 1, measurements: { vg: "V" } },
	});
	assert.equal(result.status, "completed", JSON.stringify(result.errors.concat(result.diagnostics.map((d) => d.message))));
	assert.equal(result.measurements.seeds_ok.value, 3);
	const work = join("simra", "experiments", id, "work");
	const table = JSON.parse(readFileSync(join(root, work, "mc.json"), "utf8"));
	const values = table.seeds.map((s) => s.values.vg);
	assert.equal(new Set(values).size, 3, `the seeds give ${values}`);

	// Seed 1 is the run in work/; seeds 2 and 3 have their own directories. Each file has the value of its seed.
	const files = [join(work, "vg.txt"), join(work, "seeds", "2", "vg.txt"), join(work, "seeds", "3", "vg.txt")];
	const paths = result.outputs.map((o) => o.path);
	files.forEach((file, k) => {
		assert.ok(existsSync(join(root, file)), `${file} is not there`);
		const written = Number(readFileSync(join(root, file), "utf8").trim().split(/\s+/)[1]);
		assert.ok(Math.abs(written - values[k]) < 1e-6, `${file} has ${written}, seed ${table.seeds[k].seed} gave ${values[k]}`);
		assert.ok(paths.includes(file), `${file} is not in the outputs`);
	});
	// The log and the top level of a seed that has its values are removed.
	assert.ok(!existsSync(join(root, work, "seeds", "2", "ngspice.log")));
	t.diagnostic(`vg of the seeds: ${values.join(", ")} V`);
});

// The first op has a solution. With g = 1 mA/V^2 the node a has none (v(a)/1k = 1 mA + g v(a)^2): ngspice aborts the
// second op, the control block goes on, and "print vg" gives the number of the first op again.
const ABORTED = `* the same NMOS; the second operating point has no solution
.param g=0
I1 0 g 10u
X1 g g 0 0 sg13_lv_nmos w=1u l=0.13u
I2 0 a 1m
R1 a 0 1k
B1 0 a I = {g}*v(a)*v(a)
.control
op
let vg = v(g)
print vg
alterparam g=1m
reset
op
print vg
.endc
.end
`;

test("ngspice monte_carlo: a seed with an aborted analysis has no value (container)", { skip, timeout: 600_000 }, async (t) => {
	const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-mc-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const env = { PDK_ROOT: "/foss/pdks", PDK: "ihp-sg13g2", SPICE_USERINIT_DIR: "/foss/pdks/ihp-sg13g2/libs.tech/ngspice", HOME: "/tmp" };
	const config = { kind: "container", engine: process.env.SIMRA_TEST_ENGINE ?? "podman", image: process.env.SIMRA_TEST_IMAGE, cpus: process.env.SIMRA_TEST_CPUS, env };
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ environments: { eda: config } }));
	writeFileSync(join(root, "aborted.spice"), ABORTED);
	writeFileSync(join(root, "diode.spice"), DECK);
	const run = async (deck) => {
		const inputs = { deck, libs: [{ path: "$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib", section: "mos_tt" }], seeds: 3, parallel: 1, measurements: { vg: "V" } };
		const { id, result } = await runExperiment({ root, adapter: "ngspice", operation: "monte_carlo", environment: "eda", inputs });
		const work = join(root, "simra", "experiments", id, "work");
		return { result, work, seeds: JSON.parse(readFileSync(join(work, "mc.json"), "utf8")).seeds };
	};
	const aborted = await run("aborted.spice");
	assert.match(readFileSync(join(aborted.work, "ngspice.log"), "utf8"), /op simulation\(s\) aborted[\s\S]*vg = /, "the log has no aborted op with a number after it");
	assert.deepEqual(aborted.seeds.map((s) => [s.status, s.values.vg]), [["no_dc", null], ["no_dc", null], ["no_dc", null]]);
	const m = aborted.result.measurements;
	assert.deepEqual([aborted.result.status, m.seeds_ok.value, m.seeds_no_dc.value, m["vg.mean"].status, m["vg.mean"].value], ["failed", 0, 3, "failed", null]);
	// The log of each seed stays.
	assert.ok(existsSync(join(aborted.work, "seeds", "2", "ngspice.log")));
	// The control: the deck with the first op only.
	const ok = await run("diode.spice");
	assert.deepEqual([ok.result.status, ok.result.measurements.seeds_ok.value, ok.result.measurements["vg.mean"].status], ["completed", 3, "measured"]);
	assert.equal(new Set(ok.seeds.map((s) => s.values.vg)).size, 3);
});
