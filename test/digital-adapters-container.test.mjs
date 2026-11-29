// The openroad and librelane adapters on tool output that the test makes in the container, on more than one PDK.
// The fixtures of the adapters are saved outputs of one tool version on one PDK. This test runs the tools of the
// image and compares each number of an adapter with the number that the tool wrote, read by the test itself.
// 1. timing: Yosys and OpenSTA on examples/acc-sg13g2/src/acc.v with the cell libraries of four PDKs (IHP SG13G2,
//    SKY130, GF180MCU, ASAP7). The setup slack, the hold slack and the clock period of the adapter are the values
//    of the log. The time unit comes from the header of the first Liberty file (ASAP7: 1 ps). Without that file,
//    the response has the warning for an assumed unit.
// 2. timing: a netlist without a clock gives "not run", not a pass with a wns of 0.
// 3. read, compare, replay, preflight: LibreLane on a 16-bit block with two PDKs (IHP SG13G2, SKY130), from the RTL
//    to the timing with extracted wires. The slack of each corner is the value of the report file of that corner;
//    each SPEF file of the run is valid; a changed synthesis setting has an effect and a setting of a later step
//    has none on the steps of a short run; the replay of a timing step at one corner gives that corner.
// It runs only with SIMRA_TEST_IMAGE, an image with the tools and the PDKs (optional: SIMRA_TEST_ENGINE podman or
// docker, default podman). A skipped case is reported by the test runner as skipped: that check did not run.

import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runExperiment } from "@simra-tech/kernel";
import { runContainer, taskEnvironment } from "../evals/layout-drc-fix/layout.mjs";

const repo = new URL("../", import.meta.url).pathname;
const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";
const engine = process.env.SIMRA_TEST_ENGINE ?? "podman";
const local = { environments: { eda: { engine, image: process.env.SIMRA_TEST_IMAGE } } };
const REF = "/foss/pdks";

// The cell libraries of the timing runs. period is in the time unit of the library, as create_clock reads it.
const LIBRARIES = [
	{ pdk: "ihp-sg13g2", unit: "ns", period: 7.1, liberty: [`${REF}/ihp-sg13g2/libs.ref/sg13g2_stdcell/lib/sg13g2_stdcell_slow_1p08V_125C.lib.gz`] },
	{ pdk: "sky130A", unit: "ns", period: 5, liberty: [`${REF}/sky130A/libs.ref/sky130_fd_sc_hd/lib/sky130_fd_sc_hd__ss_100C_1v60.lib.gz`] },
	{ pdk: "gf180mcuD", unit: "ns", period: 10, liberty: [`${REF}/gf180mcuD/libs.ref/gf180mcu_fd_sc_mcu7t5v0/lib/gf180mcu_fd_sc_mcu7t5v0__ss_125C_4v50.lib.gz`] },
	{
		pdk: "asap7",
		unit: "ps",
		period: 500,
		sequential: 4,
		liberty: ["AO_RVT_SS_nldm_211120", "OA_RVT_SS_nldm_211120", "SIMPLE_RVT_SS_nldm_211120", "INVBUF_RVT_SS_nldm_220122", "SEQ_RVT_SS_nldm_220123"].map(
			(n) => `${REF}/asap7/libs.ref/asap7sc7p5t/lib/asap7sc7p5t_${n}.lib.gz`,
		),
	},
];
const TO_NS = { ns: 1, ps: 1e-3 };

/** A design root with the configuration of examples/acc-sg13g2 and the test image. */
function designRoot(t, name) {
	// The real path: on macOS, tmpdir() is under the /var link, which a container engine VM may not have.
	const root = mkdtempSync(join(realpathSync(tmpdir()), `simra-digital-${name}-`));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	copyFileSync(join(repo, "examples/acc-sg13g2/simra.config.json"), join(root, "simra.config.json"));
	writeFileSync(join(root, "simra.local.json"), JSON.stringify(local));
	return root;
}

const shell = async (root, script) => {
	const env = taskEnvironment(root, { environment: "eda" });
	return runContainer(env, root, script);
};
const run = (root, adapter, operation, inputs) => runExperiment({ root, adapter, operation, environment: "eda", inputs, purpose: "container test" });
const values = (result) => Object.fromEntries(Object.entries(result.measurements).map(([k, m]) => [k, m.value]));
const messages = (result, severity) => result.diagnostics.filter((d) => d.severity === severity).map((d) => d.message);
const why = (result) => JSON.stringify([...(result.errors ?? []), ...result.diagnostics.map((d) => d.message)]).slice(0, 2000);
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} against ${b}`);

/** Synthesis and timing of the block acc with the Liberty files of one PDK. The log has both checks. */
async function timingRun(root, lib, { clock = true } = {}) {
	copyFileSync(join(repo, "examples/acc-sg13g2/src/acc.v"), join(root, "acc.v"));
	mkdirSync(join(root, "lib"), { recursive: true });
	const names = lib.liberty.map((p) => p.split("/").pop().replace(/\.gz$/, ""));
	const sequential = names[lib.sequential ?? 0];
	const combinational = names.filter((_, i) => lib.liberty.length === 1 || i !== (lib.sequential ?? 0));
	writeFileSync(
		join(root, "synth.ys"),
		["read_verilog acc.v", "synth -top acc", `dfflibmap -liberty lib/${sequential}`, `abc ${combinational.map((n) => `-liberty lib/${n}`).join(" ")}`, "opt_clean", "write_verilog -noattr acc.nl.v", ""].join("\n"),
	);
	writeFileSync(
		join(root, "sta.tcl"),
		[
			...names.map((n) => `read_liberty lib/${n}`),
			"read_verilog acc.nl.v",
			"link_design acc",
			...(clock ? [`create_clock -name clk -period ${lib.period} [get_ports clk]`] : []),
			"report_checks -path_delay max -digits 4",
			"report_checks -path_delay min -digits 4",
			"report_wns -digits 4",
			"report_tns -digits 4",
			"report_worst_slack -max -digits 4",
			"report_worst_slack -min -digits 4",
			"",
		].join("\n"),
	);
	const unpack = lib.liberty.map((p, i) => `gunzip -c ${p} > lib/${names[i]}`).join(" && ");
	const r = await shell(root, `${unpack} && yosys -q -l synth.log synth.ys > /dev/null 2>&1 && sta -no_splash -exit sta.tcl > sta.log 2>&1`);
	assert.equal(r.code, 0, `the tools failed: ${r.stderr}`);
	return { first: `lib/${names[0]}`, log: readFileSync(join(root, "sta.log"), "utf8") };
}

/** The value of a 'worst slack max' or 'worst slack min' line of a log, as the tool printed it. */
function printedSlack(log, check) {
	const m = log.match(new RegExp(`^worst slack ${check} (-?[0-9.]+)$`, "m"));
	assert.ok(m, `the log has no 'worst slack ${check}' line`);
	return Number(m[1]);
}

for (const lib of LIBRARIES) {
	test(`openroad timing, ${lib.pdk}: the slack of each check is the value of the log (container)`, { skip, timeout: 600_000 }, async (t) => {
		const root = designRoot(t, lib.pdk);
		const { first, log } = await timingRun(root, lib);
		const setup = printedSlack(log, "max") * TO_NS[lib.unit];
		const hold = printedSlack(log, "min") * TO_NS[lib.unit];
		const { result } = await run(root, "openroad", "timing", { log: "sta.log", liberty: [first] });
		assert.equal(result.status, "completed", why(result));
		const m = values(result);
		assert.equal(m.timing_check, 1);
		near(m.setup_ws_ns, setup, 1e-9, "setup slack");
		near(m.hold_ws_ns, hold, 1e-9, "hold slack");
		near(m.worst_slack_ns, Math.min(setup, hold), 1e-9, "worst slack");
		near(m.clock_period_ns, lib.period * TO_NS[lib.unit], 1e-9, "clock period");
		assert.ok(m.worst_path_stages > 10, `the worst setup path has ${m.worst_path_stages} stages`);
		assert.deepEqual(messages(result, "warning"), []);
		assert.ok(result.report.includes(`time unit of the log: ${lib.unit} (from the Liberty file ${first})`), result.report.join("\n"));
		// Without the Liberty file the unit is an assumption: the response says so, and the value is right only
		// for a library in ns.
		const assumed = (await run(root, "openroad", "timing", { log: "sta.log" })).result;
		assert.equal(assumed.status, "completed", why(assumed));
		assert.equal(messages(assumed, "warning").filter((w) => /time unit of this log is an assumption/.test(w)).length, 1);
		assert.match(assumed.measurements.setup_ws_ns.source, /time unit assumed: ns/);
		near(values(assumed).setup_ws_ns, printedSlack(log, "max"), 1e-9, "setup slack with the assumed unit");
		t.diagnostic(`${lib.pdk}: setup ${m.setup_ws_ns} ns, hold ${m.hold_ws_ns} ns, period ${m.clock_period_ns} ns, ${m.worst_path_stages} stages`);
	});
}

test("openroad timing: a netlist without a clock is not run (container)", { skip, timeout: 600_000 }, async (t) => {
	const lib = LIBRARIES[0];
	const root = designRoot(t, "no-clock");
	const { first, log } = await timingRun(root, lib, { clock: false });
	// The tool ends with exit code 0 and prints a wns of 0.
	assert.match(log, /^wns max 0\.0+$/m);
	const { result } = await run(root, "openroad", "timing", { log: "sta.log", liberty: [first] });
	assert.equal(result.status, "failed");
	assert.equal(result.measurements.timing_check.status, "failed");
	assert.match(result.measurements.timing_check.reason, /^not run: .*no constrained path/);
	assert.equal(result.measurements.worst_slack_ns.status, "missing");
	assert.equal(result.measurements.wns_ns, undefined);
});

// The LibreLane runs. corners: the count of timing corners of the PDK configuration.
const FLOWS = [
	{ pdk: "ihp-sg13g2", scl: "sg13g2_stdcell", period: 4, corners: 3 },
	{ pdk: "sky130A", scl: "sky130_fd_sc_hd", period: 6, corners: 9 },
];
const RTL = `// A 16-bit accumulator with an enable: a small block for a fast flow.
module acc16 (input clk, input rst_n, input en, input [15:0] d, output reg [15:0] q);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) q <= 16'd0;
    else if (en) q <= q + d;
endmodule
`;

/** One LibreLane run of the block, to the step `to`, with extra variables. */
async function flowRun(root, flow, tag, to, extra = {}) {
	writeFileSync(join(root, `config_${tag}.json`), JSON.stringify({ DESIGN_NAME: "acc16", VERILOG_FILES: ["dir::src/acc16.v"], CLOCK_PORT: "clk", CLOCK_PERIOD: flow.period, ...extra }));
	// The image can set a default cell library of another PDK: the run names its own.
	const r = await shell(root, `unset STD_CELL_LIBRARY PDK PDKPATH; librelane --pdk ${flow.pdk} --scl ${flow.scl} --pdk-root ${REF} --run-tag ${tag} --to ${to} config_${tag}.json > ll_${tag}.log 2>&1`);
	// Exit code 2: the flow ended with a deferred error (a timing violation). The run directory is complete.
	assert.ok(r.code === 0 || r.code === 2, `librelane ${tag} failed with exit code ${r.code}: ${readFileSync(join(root, `ll_${tag}.log`), "utf8").slice(-1500)}`);
	return `runs/${tag}`;
}

/** The worst slack of each corner from the report files of a timing step: {corner: {setup, hold}}. */
function reportedSlack(stepDir) {
	const out = {};
	for (const corner of readdirSync(stepDir)) {
		const files = { setup: join(stepDir, corner, "ws.max.rpt"), hold: join(stepDir, corner, "ws.min.rpt") };
		if (!existsSync(files.setup)) continue;
		out[corner] = {};
		for (const [check, file] of Object.entries(files)) {
			const m = readFileSync(file, "utf8").match(new RegExp(`^${corner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: (\\S+)$`, "m"));
			assert.ok(m, `${file} has no line of the corner`);
			out[corner][check] = Number(m[1]);
		}
	}
	return out;
}

for (const flow of FLOWS) {
	test(`librelane, ${flow.pdk}: read, compare, replay and preflight on a run of the image (container)`, { skip, timeout: 1_500_000 }, async (t) => {
		const root = designRoot(t, `flow-${flow.pdk}`);
		mkdirSync(join(root, "src"));
		writeFileSync(join(root, "src/acc16.v"), RTL);

		// preflight: the tools of the flow start, and the PDK has libraries.
		const pre = (await run(root, "librelane", "preflight", { pdk_root: REF, pdk: flow.pdk, tools: ["librelane", "openroad", "sta", "yosys"] })).result;
		assert.equal(pre.status, "completed", why(pre));
		assert.deepEqual([values(pre).tools_ok, values(pre).tools_failed, values(pre).writable], [4, 0, 1], why(pre));
		assert.ok(values(pre).pdk_libraries >= 1);

		// read: the full run to the timing with extracted wires.
		const full = await flowRun(root, flow, "full", "OpenROAD.STAPostPNR");
		const read = (await run(root, "librelane", "read", { run: full })).result;
		assert.equal(read.status, "completed", why(read));
		const steps = readdirSync(join(root, full));
		const post = steps.find((s) => /-openroad-stapostpnr$/.test(s));
		assert.ok(post, "the run has no step OpenROAD.STAPostPNR");
		const reported = reportedSlack(join(root, full, post));
		assert.equal(Object.keys(reported).length, flow.corners, `corners of the run: ${Object.keys(reported)}`);
		for (const [corner, slack] of Object.entries(reported)) {
			for (const check of ["setup", "hold"]) {
				const m = read.measurements[`${check}_ws_ns@${corner}`];
				assert.ok(m, `no measurement ${check}_ws_ns@${corner}`);
				near(m.value, slack[check], 1e-5, `${check} slack at ${corner}`);
				assert.equal(m.level, "extracted", `${check} slack at ${corner}`);
				assert.match(m.source, new RegExp(post));
			}
		}
		const r = values(read);
		assert.equal(r.steps_not_done, 0, why(read));
		assert.ok(r.spef_files >= 1);
		assert.deepEqual([r.spef_files_invalid, r.spef_files_not_checked], [0, 0], why(read));
		assert.ok(r.instances > 100 && r.clock_buffers >= 1 && r.route_overflow === 0, JSON.stringify(r));

		// spef: the extraction of the run has wire resistance.
		const rcx = steps.find((s) => /-openroad-rcx$/.test(s));
		const spefFiles = [];
		const walk = (dir) => readdirSync(dir, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.spef(\.gz)?$/.test(e.name) && spefFiles.push(join(dir, e.name))));
		walk(join(root, full, rcx));
		assert.equal(spefFiles.length, r.spef_files);
		const spef = (await run(root, "openroad", "spef", { spef: spefFiles[0].slice(root.length + 1) })).result;
		assert.equal(spef.status, "completed", why(spef));
		assert.equal(values(spef).spef_check, 1);
		assert.ok(values(spef).res_segments > 100 && values(spef).res_zero_segments === 0 && values(spef).res_total_ohm > 0, JSON.stringify(values(spef)));

		// compare: two short runs. A synthesis setting changes the netlist. A setting of the routing has no
		// effect on the steps before the placement.
		const base = await flowRun(root, flow, "base", "OpenROAD.STAPrePNR");
		const synth = await flowRun(root, flow, "synth", "OpenROAD.STAPrePNR", { SYNTH_STRATEGY: "DELAY 1" });
		const later = await flowRun(root, flow, "later", "OpenROAD.STAPrePNR", { GRT_ANTENNA_REPAIR_ITERS: 5 });
		const changed = (await run(root, "librelane", "compare", { run: base, against: synth })).result;
		assert.equal(changed.status, "completed", why(changed));
		assert.deepEqual([values(changed).settings_changed, values(changed).effect], [1, 1], why(changed));
		assert.ok(changed.report.some((line) => /^first step with a different result: \d+-yosys-synthesis$/.test(line)), changed.report.join("\n"));
		const same = (await run(root, "librelane", "compare", { run: base, against: later })).result;
		assert.equal(same.status, "completed", why(same));
		assert.deepEqual([values(same).settings_changed, values(same).steps_different], [1, 0], why(same));

		// read of a short run: each slack has the level of a check without wires. A corner that the step before
		// the placement did not analyse has no value: it is missing with the reason, not left out.
		const short = (await run(root, "librelane", "read", { run: base })).result;
		const slacks = Object.entries(short.measurements).filter(([k]) => /^(setup|hold)_ws_ns@/.test(k)).map(([, m]) => m);
		const measuredSlacks = slacks.filter((m) => m.status === "measured");
		assert.equal(slacks.length, 2 * flow.corners);
		assert.ok(measuredSlacks.length >= 2 && measuredSlacks.every((m) => m.level === "no_wires"), JSON.stringify(slacks));
		for (const m of slacks.filter((x) => x.status !== "measured")) assert.deepEqual([m.status, m.value, m.reason], ["missing", null, "no step of the run computed it"]);

		// replay: the last timing step before the routing at one corner. The run directory does not change.
		const corner = Object.keys(reported).sort()[0];
		const mid = steps.filter((s) => /-openroad-stamidpnr(-\d+)?$/.test(s)).sort().pop();
		const before = readdirSync(join(root, full)).length;
		const replay = (await run(root, "librelane", "replay", { run: full, step: mid, set: { PNR_CORNERS: [corner] } })).result;
		assert.equal(replay.status, "completed", why(replay));
		assert.equal(readdirSync(join(root, full)).length, before);
		// The replay gives the slack of that corner, and no metric of another corner.
		const cornerMetrics = Object.keys(replay.measurements).filter((k) => /__corner:/.test(k));
		assert.ok(cornerMetrics.includes(`timing__setup__ws__corner:${corner}`), JSON.stringify(cornerMetrics));
		assert.ok(cornerMetrics.every((k) => k.endsWith(`__corner:${corner}`)), JSON.stringify(cornerMetrics));
		assert.ok(values(replay).metrics_changed > 0);
		t.diagnostic(`${flow.pdk}: ${Object.keys(reported).length} corners, ${r.instances} instances, ${r.spef_files} SPEF files, ${measuredSlacks.length} of ${slacks.length} slack values in the short run; replay of ${mid} at ${corner}: setup ${values(replay)[`timing__setup__ws__corner:${corner}`]} ns`);
	});
}
