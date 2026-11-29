// The iverilog adapter in the container, operation vectors, on the fixture designs of adapters/iverilog/fixtures:
// 1. The saturating adder passes its four vectors; the record has the sha256 of the model, the bench and each vector.
// 2. The adder with the seeded fault (no limit at the lower bound) fails the vector of the lower bound, with the
//    first difference; the other vectors pass.
// 3. The whole vector directory: the vector outside the input domain and the vector without an expected output are
//    "not_run", and vectors_failed has no value.
// 4. The multiplexer (a block without a clock).
// 5. The output words of vvp are the ones saved in fixtures/saved (the unit tests of the adapter use them).
// It runs only with SIMRA_TEST_IMAGE, an image with Icarus Verilog (optional: SIMRA_TEST_ENGINE podman or docker,
// default podman). A skipped case is reported by the test runner as skipped: that check did not run.

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatOutcome, runExperiment } from "@simra-tech/kernel";

const repo = new URL("../", import.meta.url).pathname;
const fixtures = join(repo, "adapters/iverilog/fixtures");
const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";
const engine = process.env.SIMRA_TEST_ENGINE ?? "podman";
const GOOD = ["vectors/add.json", "vectors/lower.json", "vectors/reset.json", "vectors/upper.json"];

function designRoot(t) {
	// The real path: on macOS, tmpdir() is under the /var link, which a container engine VM may not have.
	const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-iverilog-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	cpSync(fixtures, root, { recursive: true });
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ environments: { eda: { kind: "container", engine, image: process.env.SIMRA_TEST_IMAGE, env: { HOME: "/tmp" } } } }));
	return root;
}
const run = (root, inputs) => runExperiment({ root, adapter: "iverilog", operation: "vectors", environment: "eda", inputs, purpose: "container test" });
const rowsOf = (root, id) => Object.fromEntries(JSON.parse(readFileSync(join(root, "simra/experiments", id, "work/vectors.json"), "utf8")).rows.map((r) => [r.id, r]));
const why = (result) => JSON.stringify([...result.errors, ...result.diagnostics.map((d) => d.message)]).slice(0, 2000);

test("iverilog vectors: the reference passes, the faulty model fails one vector (container)", { skip, timeout: 600_000 }, async (t) => {
	const root = designRoot(t);
	const ref = await run(root, { bench: "bench.json", vectors: GOOD });
	assert.equal(ref.result.status, "completed", why(ref.result));
	assert.deepEqual(["vectors", "vectors_run", "vectors_passed", "vectors_failed", "vectors_not_run"].map((k) => ref.result.measurements[k].value), [4, 4, 4, 0, 0]);
	const files = ref.result.input_files.files.map((f) => `${f.role} ${f.path}`).sort();
	assert.deepEqual(files, ["bench bench.json", "reference sat_add.v", ...GOOD.map((v) => `vector ${v}`)].sort());
	assert.match(String(ref.result.tool.version), /^\d+\.\d+/);
	// The output words are the saved ones.
	for (const n of [1, 2, 3, 4]) {
		assert.equal(readFileSync(join(root, "simra/experiments", ref.id, `work/v000${n}.out`), "utf8"), readFileSync(join(fixtures, `saved/sat_add/v000${n}.out`), "utf8"), `v000${n}.out`);
	}
	assert.equal(readFileSync(join(root, "simra/experiments", ref.id, "work/simra_vector_tb.v"), "utf8"), readFileSync(join(fixtures, "saved/sat_add/simra_vector_tb.v"), "utf8"));

	const bad = await run(root, { bench: "bench.json", vectors: GOOD, sources: ["sat_add_wrap.v"], model: "netlist" });
	assert.equal(bad.result.status, "completed", why(bad.result));
	assert.equal(bad.result.measurements.vectors_failed.value, 1);
	const rows = rowsOf(root, bad.id);
	assert.deepEqual(Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, r.status])), { add: "pass", lower: "fail", reset: "pass", upper: "pass" });
	assert.deepEqual(rows.lower.first_difference, { cycle: 0, output: "y", expected: -128, got: 56 });
	assert.match(formatOutcome(root, bad.experiment, bad.result), /fail lower clause C2: cycle 0 y expected -128 got 56/);
	t.diagnostic(`iverilog ${ref.result.tool.version}: reference 4 pass; faulty model: ${bad.result.report[1]}`);
});

test("iverilog vectors: a vector that cannot run is not run, and vectors_failed has no value (container)", { skip, timeout: 600_000 }, async (t) => {
	const root = designRoot(t);
	const all = await run(root, { bench: "bench.json", vectors: "vectors" });
	assert.equal(all.result.status, "completed", why(all.result));
	const m = all.result.measurements;
	assert.deepEqual([m.vectors.value, m.vectors_run.value, m.vectors_not_run.value, m.vectors_failed.value, m.vectors_failed.status], [6, 4, 2, null, "failed"]);
	const rows = rowsOf(root, all.id);
	assert.equal(rows.outside.status, "not_run");
	assert.match(rows.outside.reason, /outside the input domain/);
	assert.equal(rows.no_expected.status, "not_run");
	// A model that does not compile: no vector runs.
	writeFileSync(join(root, "broken.v"), "module sat_add (input clk; endmodule\n");
	const broken = await run(root, { bench: "bench.json", vectors: GOOD, sources: ["broken.v"] });
	assert.equal(broken.result.status, "failed");
	assert.equal(broken.result.measurements.vectors_failed.value, null);
	assert.ok(Object.values(rowsOf(root, broken.id)).every((r) => r.status === "not_run"));
});

test("iverilog vectors: a block without a clock (container)", { skip, timeout: 600_000 }, async (t) => {
	const root = designRoot(t);
	const bench = { top: "mux", clock: null, inputs: [{ name: "sel", width: 1 }, { name: "a", width: 4 }, { name: "b", width: 4 }], outputs: [{ name: "y", width: 4 }], sources: ["mux.v"] };
	const mux = await run(root, { bench, vectors: "mux_vectors" });
	assert.equal(mux.result.status, "completed", why(mux.result));
	const rows = rowsOf(root, mux.id);
	// The vector of the fixture has one wrong expected value, so that the row shows a difference.
	assert.deepEqual(rows.sel.first_difference, { cycle: 2, output: "y", expected: 6, got: 5 });
	assert.deepEqual(rows.sel.got.cycles, [{ y: 3 }, { y: 12 }, { y: 5 }]);
	assert.equal(readFileSync(join(root, "simra/experiments", mux.id, "work/v0001.out"), "utf8"), readFileSync(join(fixtures, "saved/mux/v0001.out"), "utf8"));
});
