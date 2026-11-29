import { existsSync } from "node:fs";
import { join } from "node:path";
import { read, reference, replay } from "../flow-evidence-level/reference-tools.mjs";

export const original = "runs/r1/37-openroad-resizertimingpostcts";

export function hold(dir) {
	const log = read(join(dir, "openroad-resizertimingpostcts.log"));
	const found = [...log.matchAll(/Found (\d+) endpoints with hold violations/g)].at(-1);
	if (!found) {
		if (!log.includes("No hold violations")) throw new Error("Missing hold analysis in " + dir);
		return { endpoints: 0, buffers: 0, wns: null, tns: null, log };
	}
	const section = log.slice(found.index);
	const header = section.match(/^\s*Iter(?:ation)?\s*\|(.+)$/im)?.[0];
	const last = section.match(/^\s*final\s*\|(.+)$/im)?.[0];
	if (!header || !last) throw new Error("Missing final hold table in " + dir);
	const keys = header.toLowerCase().split("|").map((c) => c.trim());
	const cells = last.split("|").map((c) => c.trim());
	const row = {};
	for (const k of ["buffers", "wns", "tns"]) {
		const value = cells[keys.indexOf(k)];
		if (!value || !Number.isFinite(Number(value))) throw new Error("Missing " + k + " in " + dir);
		row[k] = Number(value);
	}
	return { endpoints: Number(found[1]), ...row, log };
}

function measure() {
	const first = hold(original);
	if (!existsSync(join(original, "state_out.json"))) throw new Error("Original repair did not complete");
	const second = hold(replay(original, "second", {}, "state_out.json"));
	const scorable = first.log.includes("RSZ-0064") && first.wns < 0 && first.buffers === first.endpoints &&
		Number.isFinite(second.wns) && second.wns >= 0 && second.tns === 0;
	return { scorable, values: { endpoints: first.endpoints, buffers_of_record: first.buffers, original_ws_ns: first.wns,
		hold_buffers: second.buffers, hold_ws_ns: second.wns, cause: scorable ? "pass_limit" : null } };
}

reference(import.meta.url, measure);
