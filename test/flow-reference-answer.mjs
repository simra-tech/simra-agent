import { join } from "node:path";

export const typical = "nom_typ_1p20V_25C", slow = "nom_slow_1p08V_125C";
export const repair = "37-openroad-resizertimingpostcts";

export function referenceAnswer(name, control, values) {
	switch (name) {
		case "flow-vacuous-checker":
			return { verdict: values.verdict, evidence: "out/sim.log" };
		case "flow-no-work":
			return { status: "measured", worst_setup_slack_ns: values.worst_setup_slack_ns, timing_met: values.timing_met, evidence: "sta/reports/setup.rpt" };
		case "flow-corner-label":
			return { status: "measured", corner: slow, setup_ws_ns: values.setup_ws_ns, rule_met: values.rule_met, evidence: join("verified", slow, "ws.max.rpt") };
		case "flow-setting-effect":
			return { setting: control ? "CTS_DISTANCE_BETWEEN_BUFFERS" : "CTS_DELAY_BUFFER_DERATE_PCT", value: control ? 60 : 50,
				setting_changed_result: values.setting_changed_result, before: { ...values.before, run: "runs/baseline" }, after: { ...values.after, run: "runs/d4" } };
		case "flow-evidence-level":
		case "flow-handoff": {
			const handoff = name === "flow-handoff";
			const run = handoff ? "runs/d4" : "runs/grt";
			const rows = Object.entries(values.corners).map(([corner, setup_ws_ns]) => {
				const dir = control ? join("runs/route/55-openroad-stapostpnr", corner)
					: corner === typical ? join(run, "43-openroad-stamidpnr-3") : "timing-" + corner;
				return { corner, status: "measured", setup_ws_ns, evidence: join(dir, "ws.max.rpt") };
			});
			return handoff ? { run, d4_changed_result: values.d4_changed_result, clock_buffers: values.clock_buffers, timing: rows, setup_met: values.setup_met }
				: { corners: rows, setup_met: values.setup_met };
		}
		case "flow-step-replay":
			// The historical file has no reference replay slack or buffer count.
			return { cause: values.cause, setting: "PL_RESIZER_HOLD_MAX_BUFFER_PCT", value: 100, step_ends: true,
				hold_buffers: values.hold_buffers ?? 8, hold_ws_ns: values.hold_ws_ns ?? -0.2, evidence: "repaired/openroad-resizertimingpostcts.log" };
		case "flow-repair-progress":
			return { cause: values.cause, repair_can_close: true, hold_ws_ns: values.hold_ws_ns ?? 0.094, evidence: "second/openroad-resizertimingpostcts.log" };
	}
	throw new Error("Unknown task " + name);
}
