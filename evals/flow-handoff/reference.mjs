import { readFileSync } from "node:fs";
import { hasCarriedTiming, json, reference, routeTiming } from "../flow-evidence-level/reference-tools.mjs";
import { compareSetting } from "../flow-setting-effect/reference.mjs";

function measure() {
	const pair = compareSetting(false, "OpenROAD.STAMidPNR-3");
	const timing = routeTiming("runs/d4");
	const final = (run) => json("runs/" + run + "/43-openroad-stamidpnr-3/state_out.json");
	const baseline = final("baseline"), d4 = final("d4");
	const changed = pair.setting_changed_result || ["nl", "def"].some((key) =>
		!readFileSync(baseline[key]).equals(readFileSync(d4[key])));
	return { scorable: !changed && hasCarriedTiming("runs/d4", timing),
		values: { d4_changed_result: changed, clock_buffers: pair.after.clock_buffers, ...timing } };
}

reference(import.meta.url, measure);
