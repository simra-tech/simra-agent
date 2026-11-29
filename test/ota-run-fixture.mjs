import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writePoint(ws, dir, corner, values, { source = "ota.spice", vdd = 1.2, temp = 27, vcm = 0.6 } = {}) {
	mkdirSync(join(ws, dir), { recursive: true });
	const deck = ["* AC bench", ".lib cornerMOSlv.lib mos_" + corner, ".include ../" + source,
		".param vdd=" + vdd + " vcm=" + vcm, ".temp " + temp, "Vdd vdd 0 {vdd}", "Vss vss 0 0", "Ib vdd ibias 10u", "Vinp inp 0 dc {vcm} ac 1", "CL out 0 2p", "Xdut inp inn out vdd vss ibias ota", ".ac dec 10 1 1G", ".end"];
	writeFileSync(join(ws, dir, "test.cir"), deck.join("\n") + "\n");
	const lines = Object.entries(values).map(([id, value]) => id + " = " + value);
	writeFileSync(join(ws, dir, "sim.log"), ["Circuit: * AC bench", "Doing analysis at TEMP = " + temp, "No. of Data Rows : 101", ...lines].join("\n") + "\n");
	return dir + "/sim.log";
}

export function writePoints(ws, rows, saturation) {
	copyFileSync(new URL("../examples/ota-sg13g2/ota.spice", import.meta.url), join(ws, "ota.spice"));
	for (const [corner, [vdd, temp]] of Object.entries({ tt: [1.2, 27], ss: [1.08, 125], ff: [1.32, -40] })) {
		const points = saturation ? Array.from({ length: 16 }, (_, i) => (40 + 2 * i) / 100) : [vdd / 2];
		const group = rows.filter((r) => r.corner === corner);
		for (const vcm of points) {
			const values = Object.fromEntries(group.map((r) => [r.requirement, saturation && r.vcm !== vcm ? r.value * 1.1 : r.value]));
			const log = writePoint(ws, corner + "-" + vcm, corner, values, { vdd, temp, vcm });
			for (const r of group) if (!saturation || r.vcm === vcm) r.evidence = log;
		}
	}
}
