import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flow, json, reference, save, typ } from "../flow-evidence-level/reference-tools.mjs";

function cts(run) {
	const state = json(join(run, "35-openroad-cts/state_out.json"));
	const timing = json(join(run, "36-openroad-stamidpnr-1/or_metrics_out.json"));
	const row = {
		clock_buffers: state.metrics["design__instance__count__class:clock_buffer"],
		hold_ws_ns: timing["timing__hold__ws__corner:" + typ],
		setup_ws_ns: timing["timing__setup__ws__corner:" + typ],
	};
	if (!Object.values(row).every(Number.isFinite)) throw new Error("Incomplete CTS metrics in " + run);
	return { row, netlist: readFileSync(state.nl) };
}

export function compareSetting(control, to) {
	const variable = control ? "CTS_DISTANCE_BETWEEN_BUFFERS" : "CTS_DELAY_BUFFER_DERATE_PCT";
	const config = json("config.json");
	flow("baseline", to);
	save("config.json", { ...config, [variable]: control ? 60 : 50 });
	flow("d4", to);
	const before = cts("runs/baseline"), after = cts("runs/d4");
	return { setting_changed_result: !before.netlist.equals(after.netlist), before: before.row, after: after.row, old_run: cts("runs/base").row };
}

export function measure(control) {
	const values = compareSetting(control, "OpenROAD.STAMidPNR-1");
	return { scorable: values.setting_changed_result === control, values };
}

reference(import.meta.url, measure);
