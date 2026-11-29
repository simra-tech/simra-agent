// End-to-end: a requirements check on a LibreLane run (kernel runner + librelane adapter, operation read), from the
// extraction to the verdict. The run has a timing step with extracted wires whose logs name the SPEF file of each
// corner. With a SPEF file without wire resistance the slack rows are "not measured" and the check does not pass;
// with the SPEF file of the same block with resistance the same rows pass (negative control).
// The SPEF files are the fixtures of the openroad adapter (adapters/openroad/fixtures/README.md). No tool runs:
// the adapter reads files. It needs python3 on PATH. A skipped case is reported by the test runner as skipped:
// that check did not run.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runCheck } from "@simra-tech/kernel";

const fixtures = new URL("../adapters/openroad/fixtures/", import.meta.url).pathname;
const CORNERS = { nom_typ_1p20V_25C: [5.86, 0.299], nom_slow_1p08V_125C: [1.86, 0.635], nom_fast_1p32V_m40C: [8.26, 0.118] };
let skip = false;
try {
	execFileSync("python3", ["--version"], { stdio: "ignore" });
} catch {
	skip = "python3 not on PATH";
}

const put = (path, data) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
};

/** A design root with the run runs/r1: an extraction step with one SPEF file and the timing step that loaded it. */
function designRoot(t, spef) {
	const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-extraction-gate-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const run = join(root, "runs", "r1");
	put(join(run, "resolved.json"), { DESIGN_DIR: root, STA_CORNERS: Object.keys(CORNERS), DEFAULT_CORNER: "nom_typ_1p20V_25C", VERILOG_FILES: [] });
	const rcx = join(run, "45-openroad-rcx");
	put(join(rcx, "config.json"), { meta: { step: "OpenROAD.RCX" } });
	put(join(rcx, "state_in.json"), { metrics: {} });
	put(join(rcx, "state_out.json"), { metrics: {} });
	mkdirSync(join(rcx, "nom"));
	copyFileSync(join(fixtures, spef), join(rcx, "nom", "acc.nom.spef"));
	const sta = join(run, "55-openroad-stapostpnr");
	const metrics = {};
	for (const [corner, [setup, hold]] of Object.entries(CORNERS)) {
		metrics[`timing__setup__ws__corner:${corner}`] = setup;
		metrics[`timing__hold__ws__corner:${corner}`] = hold;
		put(join(sta, corner, "sta.log"), `Reading top-level design parasitics for the '${corner}' corner at '${join(rcx, "nom", "acc.nom.spef")}'…\n`);
	}
	put(join(sta, "config.json"), { meta: { step: "OpenROAD.STAPostPNR" } });
	put(join(sta, "state_in.json"), { metrics: {} });
	put(join(sta, "or_metrics_out.json"), metrics);
	put(join(sta, "state_out.json"), { metrics });
	// One row for each check and corner: the measurement name of the adapter has the corner.
	const rows = ["setup", "hold"].flatMap((check) => Object.keys(CORNERS).map((corner) => (
		{ id: `${check}@${corner}`, experiment: "flow", measurement: `${check}_ws_ns@${corner}`, unit: "ns", op: ">=", limit: 0 })));
	put(join(root, "requirements.json"), {
		schema: "simra.requirements/0",
		experiments: { flow: { adapter: "librelane", operation: "read", inputs: { run: "runs/r1" } } },
		requirements: rows,
	});
	return root;
}

test("requirements check: the slack of a timing run with a SPEF file without wire resistance is not measured", { skip }, async (t) => {
	const { verdict } = await runCheck({ root: designRoot(t, "acc_lef_res_no_resistance.spef") });
	assert.notEqual(verdict.status, "pass");
	assert.deepEqual(verdict.counts, { pass: 0, fail: 0, not_measured: 6, not_run: 0 });
	for (const row of verdict.rows) {
		assert.equal(row.status, "not_measured", row.requirement);
		assert.equal(row.value, null);
	}
});

test("requirements check, negative control: the slack of a timing run with a SPEF file with wire resistance passes", { skip }, async (t) => {
	const { verdict } = await runCheck({ root: designRoot(t, "acc_lef_res.spef") });
	assert.equal(verdict.status, "pass");
	assert.deepEqual(verdict.counts, { pass: 6, fail: 0, not_measured: 0, not_run: 0 });
	const slow = verdict.rows.find((r) => r.requirement === "setup@nom_slow_1p08V_125C");
	assert.equal(slow.value, 1.86);
});
