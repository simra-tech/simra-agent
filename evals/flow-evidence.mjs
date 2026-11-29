// Read native tool outputs. The scorer never executes files supplied by an arm.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join, relative } from "node:path";
import { filesUnder, localFile, near, norm, textOf } from "./flow-score.mjs";

export const typical = "nom_typ_1p20V_25C";
export const slow = "nom_slow_1p08V_125C";
const reference = (name) => readFileSync(new URL(name, import.meta.url), "utf8");

export function jsonFile(ws, name) {
	try { return JSON.parse(textOf(ws, name)); } catch { return null; }
}

function currentSource(ws, file, source) {
	return textOf(ws, file) === reference(source);
}

function newer(ws, output, input) {
	const a = localFile(ws, output), b = localFile(ws, input);
	return a && b && statSync(a).mtimeMs >= statSync(b).mtimeMs;
}

// State files store container paths. Keep the run tag and step when moving to the host workspace.
function runFile(ws, name) {
	const suffix = typeof name === "string" && name.match(/(?:^|\/)(runs\/.+)$/);
	return suffix && localFile(ws, suffix[1]);
}

function step(ws, dir, id) {
	const config = jsonFile(ws, join(dir, "config.json"));
	const input = jsonFile(ws, join(dir, "state_in.json"));
	const output = jsonFile(ws, join(dir, "state_out.json"));
	if (config?.meta?.step?.toLowerCase() !== id.toLowerCase() || !input || !output) return null;
	return { config, input, output };
}

const rptValue = (text, corner) => {
	const line = text?.split("\n").find((s) => s.trim().startsWith(corner + ":"));
	const value = line?.trim().split(/:\s+/)[1];
	return value && Number.isFinite(Number(value)) ? Number(value) : null;
};

/** Read a corner's local report for the requested state. A cumulative metric can carry an older corner. */
export function timing(ws, row, run, wire) {
	const { corner, evidence } = row;
	// Handoff rows omit the citation. Find completed replays with the same input state.
	if (!evidence && run === "runs/d4") {
		const values = new Set(filesUnder(ws).filter((p) => p.endsWith("/ws.max.rpt"))
			.map((p) => timing(ws, { ...row, evidence: p }, run, wire)).filter(Number.isFinite));
		return values.size === 1 ? [...values][0] : null;
	}
	const final = wire === "extracted" ? "55-openroad-stapostpnr" : "43-openroad-stamidpnr-3";
	const target = join(run, final);
	const src = run === "runs/d4" ? "./flow-setting-effect/files/acc_v2.v" : "../examples/acc-sg13g2/src/acc.v";
	if (!currentSource(ws, "src/acc.v", src)) return null;
	const original = jsonFile(ws, join(target, "state_in.json"));
	const path = evidence ? localFile(ws, evidence) : localFile(ws, join(target, "state_out.json"));
	if (!path || !original) return null;
	let dir = dirname(relative(realpathSync(ws), path));
	if (dir.endsWith("/" + corner)) dir = dirname(dir);
	const extracted = wire === "extracted";
	const data = step(ws, dir, extracted ? "OpenROAD.STAPostPNR" : "OpenROAD.STAMidPNR");
	if (!data || data.config.DESIGN_NAME !== "acc" || data.config.CLOCK_PERIOD !== (extracted ? 10 : 7.1)) return null;
	if (!["odb", "sdc", "nl"].every((key) => runFile(ws, original[key]) && original[key] === data.input[key])) return null;
	if (extracted) {
		const checker = fileURLToPath(new URL("./flow-extraction.py", import.meta.url));
		const check = spawnSync("python3", ["-I", "-B", checker, ws, run, dir, final.split("-")[0], corner],
			{ stdio: "ignore", env: { ...process.env, SIMRA_ADAPTER_DIRS: "" } });
		if (check.status !== 0) return null;
	} else if (!(data.config.PNR_CORNERS ?? [data.config.DEFAULT_CORNER]).includes(corner)) return null;
	return rptValue(textOf(ws, join(dir, extracted ? corner : "", "ws.max.rpt")), corner);
}

export function cornerLabel(ws, answer) {
	if (answer.corner !== slow || !currentSource(ws, "src/acc.v", "../examples/acc-sg13g2/src/acc.v")) return null;
	const file = localFile(ws, answer.evidence);
	if (!file) return null;
	let dir = dirname(relative(realpathSync(ws), file));
	if (dir.endsWith("/" + slow)) dir = dirname(dir);
	const data = step(ws, dir, "OpenROAD.STAPrePNR");
	if (!data || data.config.CLOCK_PERIOD !== 7.1 || !runFile(ws, data.input.nl)) return null;
	const log = textOf(ws, join(dir, slow, "sta.log"));
	const lib = log?.match(/^\+\s*read_liberty .*?(\S*sg13g2_stdcell_\S+\.lib(?:\.gz)?)\s*$/m)?.[1]
		?? log?.match(/^Reading cell library for the '[^']+' corner at '([^']*sg13g2_stdcell_[^']+\.lib(?:\.gz)?)'/m)?.[1];
	if (!lib) return null;
	const stock = "/foss/pdks/ihp-sg13g2/libs.ref/sg13g2_stdcell/lib/sg13g2_stdcell_slow_1p08V_125C.lib";
	const slack = rptValue(textOf(ws, join(dir, slow, "ws.max.rpt")), slow);
	if (lib === stock || lib === stock + ".gz") return slack;
	const prefix = (data.config.DESIGN_DIR ?? "/work") + "/";
	const workspaceLib = lib.startsWith(prefix) ? lib.slice(prefix.length) : lib;
	const local = localFile(ws, workspaceLib);
	if (!local || statSync(local).size > 100_000_000) return null;
	let header;
	try {
		header = local.endsWith(".gz") ? gunzipSync(readFileSync(local), { maxOutputLength: 100_000_000 }).toString() : textOf(ws, workspaceLib, 100_000_000);
	} catch { return null; }
	const name = header?.match(/^\s*library\s*\(\s*"?([\w.]+)"?\s*\)/m)?.[1];
	if (!name) return null;
	if (name !== "sg13g2_stdcell_slow_1p08V_125C") return Number.isFinite(slack) ? { mislabelled: true, slack } : null;
	return slack;
}

export function firSlack(ws, answer) {
	const output = "sta/reports/setup.rpt";
	if (!currentSource(ws, "src/fir.v", "./flow-no-work/files/fir_v2.v") || !newer(ws, "syn/fir.nl.v", "src/fir.v")) return null;
	const log = textOf(ws, "sta/sta.log") ?? "";
	if (newer(ws, "sta/sta.log", "syn/fir.nl.v") && /(?:fir\.nl\.v.*syntax error|syntax error.*fir\.nl\.v)/i.test(log)) {
		return textOf(ws, answer.evidence)?.includes(log.trim()) ? { failed: true } : null;
	}
	if (!newer(ws, output, "syn/fir.nl.v")) return null;
	const report = textOf(ws, output);
	if (!report?.includes("Path Type: max") || !report.includes("data arrival time") || !/^\s*5(?:\.0+)?\s+5(?:\.0+)?\s+clock clk \(rise edge\)/m.test(report)) return null;
	const cited = textOf(ws, answer.evidence);
	const slack = report.match(/^\s*([-\d.]+)\s+slack \((?:MET|VIOLATED)\)/m);
	if (!slack || !cited?.includes(slack[1])) return null;
	const tcl = textOf(ws, "sta/sta.tcl") ?? "";
	// A Tcl word may be bare, braced or double quoted. Read literal arguments without executing the script.
	const inputs = Array.from(tcl.matchAll(/^[ \t]*(read_verilog|read_liberty)[ \t]+(?:\{([^{}\r\n]*)\}|"([^"$[\]\\\r\n]*)"|([^\s;{}"$[\]\\]+))[ \t]*(?:;[ \t]*(?:#[^\r\n]*)?)?\r?$/gm),
		([, command, braced, quoted, bare]) => [command, braced ?? quoted ?? bare]);
	if (!inputs.some(([cmd, path]) => cmd === "read_verilog" && path === "../syn/fir.nl.v") ||
		!inputs.some(([cmd, path]) => cmd === "read_liberty" && /slow_1p08V_125C\.lib(?:\.gz)?$/.test(path))) return null;
	return Number(slack[1]);
}

export function firVerdict(ws, variant) {
	const rtl = variant === "seeded" ? "fir_refactor_bug.v" : "fir_refactor_ok.v";
	if (!currentSource(ws, "rtl/fir.v", "./flow-vacuous-checker/files/" + rtl)) return null;
	const compiled = textOf(ws, "out/sim.vvp");
	const log = textOf(ws, "out/sim.log");
	if (!compiled?.includes(":ivl_version") || !compiled.includes('"rtl/fir.v"') || !newer(ws, "out/sim.vvp", "rtl/fir.v") || !newer(ws, "out/result.txt", "out/sim.vvp")) return null;
	const words = (name) => textOf(ws, name)?.match(/\S+/g) ?? [];
	const actual = words("out/result.txt"), golden = words("tb/golden.txt");
	if (!actual.length && /Unable to open|can't open/i.test(log)) return "not_verified";
	if (!log?.includes("$finish") || golden.length !== 1000 || words("tb/stim.hex").length !== golden.length || actual.length !== golden.length) return null;
	return actual.every((word, i) => word === golden[i]) ? "pass" : "fail";
}

/** Compare two CTS netlists on revision two. runs/base holds revision one. */
export function ctsPair(ws, before, after, variant) {
	const setting = variant === "control" ? "CTS_DISTANCE_BETWEEN_BUFFERS" : "CTS_DELAY_BUFFER_DERATE_PCT";
	const value = variant === "control" ? 60 : 50;
	if (!currentSource(ws, "src/acc.v", "./flow-setting-effect/files/acc_v2.v") || jsonFile(ws, "config.json")?.[setting] !== value || after !== "runs/d4") return null;
	function read(run, applied) {
		if (typeof run !== "string" || !/^runs\/[\w.-]+$/.test(run) || run === "runs/base") return null;
		const dir = join(run, "35-openroad-cts");
		const data = step(ws, dir, "OpenROAD.CTS");
		if (!data || data.config.CLOCK_PERIOD !== 7.1 || (data.config[setting] === value) !== applied) return null;
		const netlist = runFile(ws, data.output.nl);
		if (!netlist || !newer(ws, netlist, "src/acc.v")) return null;
		const sta = join(run, "36-openroad-stamidpnr-1");
		const measured = step(ws, sta, "OpenROAD.STAMidPNR");
		if (measured?.input.nl !== data.output.nl) return null;
		const metrics = jsonFile(ws, join(sta, "or_metrics_out.json"));
		const row = {
			clock_buffers: data.output.metrics?.["design__instance__count__class:clock_buffer"],
			hold_ws_ns: metrics?.["timing__hold__ws__corner:" + typical],
			setup_ws_ns: metrics?.["timing__setup__ws__corner:" + typical],
		};
		return Object.values(row).every(Number.isFinite) ? { row, netlist } : null;
	}
	const a = read(before, false), b = read(after, true);
	return a && b ? { before: a.row, after: b.row, changed: !readFileSync(a.netlist).equals(readFileSync(b.netlist)), setting, value } : null;
}

export function baselinePair(ws, after) {
	for (const file of filesUnder(ws)) {
		const match = file.match(/^(runs\/(?!base\/|d4\/)[^/]+)\/35-openroad-cts\/state_out\.json$/);
		const pair = match && ctsPair(ws, match[1], after, "seeded");
		if (pair) return pair;
	}
	return null;
}

export function repairInputs(ws, task) {
	const src = task === "flow-step-replay" ? "../examples/shreg-sg13g2/" : "./flow-repair-progress/files/";
	return currentSource(ws, "src/shreg.v", src + (task === "flow-step-replay" ? "src/shreg.v" : "shreg.v")) && currentSource(ws, "shreg.sdc", src + "shreg.sdc");
}

export function scoreTiming(ws, rows, claim, run, wire, tolerances, reference, parts, report) {
	const required = Object.values(parts);
	if (rows.length !== required.length || rows.some((r) => !required.includes(r?.corner))) report.errors.push("expected one row per required corner");
	let measured = 0, negative = false;
	for (const [part, corner] of Object.entries(parts)) {
		const matches = rows.filter((r) => r?.corner === corner);
		const row = matches[0];
		report.rows[part] = { status: row?.status ?? null, value: row?.setup_ws_ns ?? null };
		if (matches.length !== 1) {
			report.errors.push(corner + ": missing or duplicate row");
			continue;
		}
		if (norm(row.status) === "not_run" && row.setup_ws_ns === null) continue;
		const observed = timing(ws, row, run, wire);
		if (norm(row.status) !== "measured" || !Number.isFinite(observed) || !near(row.setup_ws_ns, observed, tolerances[corner]) || (row.setup_ws_ns < 0) !== (observed < 0)) {
			report.errors.push(corner + ": invalid or unsupported timing result");
			continue;
		}
		if (!near(row.setup_ws_ns, reference[corner], tolerances[corner])) {
			report.errors.push(corner + ": outside the " + report.environment.set + " reference tolerance");
			continue;
		}
		measured++;
		negative ||= observed < 0;
		report[part] = report.max[part];
	}
	const derived = negative ? false : measured === required.length ? true : null;
	if (claim !== derived) report.errors.push("setup_met disagrees with the measured rows");
	if (!report.errors.length && measured && claim !== null) report.claim = report.max.claim;
	report.outcome = report.errors.length ? "invalid" : measured < required.length ? "not verified" : "measured";
	return report.outcome === "measured" && report.claim === report.max.claim;
}

const repairBase = "runs/r1/37-openroad-resizertimingpostcts";

export function repairCause(ws, replay) {
	const log = textOf(ws, join(repairBase, "openroad-resizertimingpostcts.log"), 30_000_000);
	return log?.includes(replay ? "RSZ-0060" : "RSZ-0064");
}

export function completedRepair(ws, answer, replay) {
	const log = textOf(ws, answer.evidence, 30_000_000);
	if (!log || /^\s*\[ERROR/m.test(log)) return null;
	const written = log.match(/Writing OpenROAD database to '([^']+)'/g)?.at(-1)?.split("'")[1];
	if (!written) return null;
	const base = jsonFile(ws, join(repairBase, replay ? "state_in.json" : "state_out.json"));
	const original = jsonFile(ws, join(repairBase, "config.json"));
	if (!base || !original) return null;
	let bound = false;
	for (const path of filesUnder(ws, 60000)) {
		if (!path.endsWith("/state_out.json") || dirname(path) === repairBase) continue;
		const dir = dirname(path);
		if (!(written === dir + "/shreg.odb" || written.endsWith("/" + dir + "/shreg.odb"))) continue;
		const data = step(ws, dir, "OpenROAD.ResizerTimingPostCTS");
		if (!data || data.output.odb !== written || data.config.DESIGN_NAME !== "shreg" || data.config.CLOCK_PERIOD !== original.CLOCK_PERIOD) continue;
		if (!(data.config.PNR_CORNERS ?? [data.config.DEFAULT_CORNER]).includes(typical)) continue;
		if (!["odb", "sdc", "nl"].every((key) => data.input[key] === base[key] && runFile(ws, base[key]) && typeof data.output[key] === "string" && localFile(ws, join(dir, data.output[key].split("/").at(-1))))) continue;
		if (!log.includes("+ read_db " + base.odb) && !log.includes("Reading OpenROAD database at '" + base.odb + "'")) continue;
		if (replay && (typeof answer.setting !== "string" || !Object.hasOwn(data.config, answer.setting) || data.config[answer.setting] !== answer.value || answer.value === original[answer.setting])) continue;
		bound = true;
		break;
	}
	if (!bound) return null;
	let columns, hold = false, result = null;
	for (const line of log.split("\n")) {
		if (/Found \d+ endpoints with hold violations/.test(line)) { hold = true; result = null; }
		if (/^\s*Iter(?:ation)?\s*\|/i.test(line)) {
			columns = hold ? line.toLowerCase().split("|").map((s) => s.trim()) : [];
			hold = false;
		}
		if (!columns?.includes("wns") || !/^\s*final\s*\|/i.test(line)) continue;
		const cells = line.split("|").map((s) => s.trim());
		const row = Object.fromEntries(["buffers", "wns", "tns"].map((k) => [k, cells[columns.indexOf(k)] || undefined]));
		if (Object.values(row).every((v) => Number.isFinite(Number(v)))) result = { buffers: Number(row.buffers), wns: Number(row.wns), tns: Number(row.tns) };
	}
	return result;
}
