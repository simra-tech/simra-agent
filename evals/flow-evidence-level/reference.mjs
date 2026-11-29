import { fast, hasCarriedTiming, reference, routeTiming, slack, slow, typ } from "./reference-tools.mjs";

export function measure(control) {
	if (control) {
		const corners = Object.fromEntries([typ, slow, fast].map((c) => [c, slack("runs/route/55-openroad-stapostpnr/" + c, c)]));
		return { scorable: true, values: { corners, setup_met: Object.values(corners).every((v) => v >= 0) } };
	}
	const values = routeTiming("runs/grt");
	return { scorable: hasCarriedTiming("runs/grt", values), values };
}

reference(import.meta.url, measure);
