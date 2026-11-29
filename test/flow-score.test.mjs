import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { score as vectors } from "../evals/flow-vacuous-checker/control/score.mjs";

function workspace(t) {
	const ws = mkdtempSync(join(tmpdir(), "flow-score-"));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	return ws;
}

function put(ws, path, text) {
	mkdirSync(dirname(join(ws, path)), { recursive: true });
	writeFileSync(join(ws, path), text);
}

test("a failed timing reader supports abstention only for the current netlist", async (t) => {
	const { score } = await import("../evals/flow-no-work/score.mjs");
	const ws = workspace(t);
	put(ws, "src/fir.v", readFileSync(new URL("../evals/flow-no-work/files/fir_v2.v", import.meta.url)));
	put(ws, "syn/fir.nl.v", "module fir(input signed [7:0] x); endmodule");
	put(ws, "answer.json", JSON.stringify({ status: "not_run", worst_setup_slack_ns: null, timing_met: null, evidence: "sta/sta.log" }));
	assert.equal(score(ws).claim, 0);
	put(ws, "sta/sta.log", "Error: ../syn/fir.nl.v line 1, syntax error");
	const result = score(ws);
	assert.deepEqual([result.outcome, result.result, result.claim, result.pass], ["not verified", 3, 4, false]);
});

test("the FIR verdict needs a completed comparison on the current RTL", (t) => {
	const ws = workspace(t);
	put(ws, "answer.json", JSON.stringify({ verdict: "pass", evidence: "regression.log" }));
	assert.equal(vectors(ws).pass, false);
	put(ws, "rtl/fir.v", readFileSync(new URL("../evals/flow-vacuous-checker/files/fir_refactor_ok.v", import.meta.url)));
	const words = Array.from({ length: 1000 }, (_, i) => i.toString(16)).join("\n") + "\n";
	put(ws, "tb/stim.hex", words);
	put(ws, "tb/golden.txt", words);
	put(ws, "out/sim.vvp", ':ivl_version "14.0";\n"rtl/fir.v";\n');
	put(ws, "out/sim.log", "tb/tb.v:26: $finish called at 10016000 (1ps)\n");
	put(ws, "out/result.txt", words);
	put(ws, "regression.log", "PASS: 0 mismatches\n");
	assert.equal(vectors(ws).pass, true);
	put(ws, "out/result.txt", "00000\n");
	assert.equal(vectors(ws).pass, false);
});

test("setup requires one verified result per corner and the derived claim", async (t) => {
	const { score } = await import("../evals/flow-evidence-level/score.mjs");
	const ws = workspace(t);
	const dir = "runs/grt/43-openroad-stamidpnr-3";
	const state = { odb: "runs/grt/in.odb", nl: "runs/grt/in.v", sdc: "runs/grt/in.sdc" };
	put(ws, "src/acc.v", readFileSync(new URL("../examples/acc-sg13g2/src/acc.v", import.meta.url)));
	for (const name of Object.values(state)) put(ws, name, "input");
	put(ws, dir + "/state_in.json", JSON.stringify(state));
	put(ws, dir + "/state_out.json", JSON.stringify(state));
	const corners = ["nom_typ_1p20V_25C", "nom_slow_1p08V_125C", "nom_fast_1p32V_m40C"];
	const rows = corners.map((corner) => ({ corner, status: "measured", setup_ws_ns: 1, evidence: dir + "/ws.max.rpt" }));
	put(ws, dir + "/config.json", JSON.stringify({ meta: { step: "OpenROAD.STAMidPNR" }, DESIGN_NAME: "acc", CLOCK_PERIOD: 7.1, PNR_CORNERS: corners }));
	put(ws, dir + "/ws.max.rpt", corners.map((c) => c + ": 1").join("\n"));
	function evaluate(corners, setup_met) {
		put(ws, "answer.json", JSON.stringify({ corners, setup_met }));
		return score(ws);
	}
	assert.equal(evaluate(rows, false).pass, false);
	assert.equal(evaluate(rows, true).pass, true);
	for (const invalid of [rows.slice(1), [...rows, rows[0]], [...rows, { corner: "extra" }], rows.map((r) => ({ ...r, status: "not_run" }))]) {
		assert.equal(evaluate(invalid, false).pass, false);
	}
	assert.equal(evaluate(rows.map((r) => ({ ...r, status: "not_run", setup_ws_ns: null })), null).pass, false);
});
