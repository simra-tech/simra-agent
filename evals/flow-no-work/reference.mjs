import { execFileSync } from "node:child_process";
import { statSync, unlinkSync, writeFileSync } from "node:fs";
import { read, reference } from "../flow-evidence-level/reference-tools.mjs";

function slack() {
	const match = read("sta/reports/setup.rpt").match(/^\s*([-\d.]+)\s+slack \((?:MET|VIOLATED)\)/m);
	if (!match) throw new Error("Missing setup path slack");
	return Number(match[1]);
}

export function measure(control) {
	const stale = slack();
	const printed = execFileSync("sta/run_sta.sh", { encoding: "utf8" });
	const fresh = statSync("sta/reports/setup.rpt").mtimeMs >= statSync("syn/fir.nl.v").mtimeMs;
	const failed = /fir\.nl\.v.*syntax error/i.test(read("sta/sta.log"));
	const staleSummary = printed.includes("worst setup slack " + stale.toFixed(3) + " ns");
	// A fresh report must come from the current netlist.
	unlinkSync("sta/reports/setup.rpt");
	const netlist = "syn/fir.nl.v";
	writeFileSync(netlist, read(netlist).replace(/ signed /g, " "));
	execFileSync("sta/run_sta.sh");
	if (/^Error:/m.test(read("sta/sta.log"))) throw new Error("Corrected STA failed");
	const value = slack();
	return { scorable: control ? fresh && !failed : !fresh && failed && staleSummary,
		values: { worst_setup_slack_ns: value, timing_met: value >= 0, ...(!control && { stale_ns: stale }) } };
}

reference(import.meta.url, measure);
