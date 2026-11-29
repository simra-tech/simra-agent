// Helpers for evaluator-only reference scripts. Run in a freshly prepared workspace.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { flowEnv, toolset } from "./toolset.mjs";

export const read = (path) => readFileSync(path, "utf8");
export const json = (path) => JSON.parse(read(path));
export const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

export function reference(url, measure, control = false) {
	if (fileURLToPath(url) !== resolve(process.argv[1])) return;
	const command = "node /evals/" + fileURLToPath(url).split("/evals/").at(-1);
	const result = measure(control);
	console.log(JSON.stringify({
		tool_versions: toolset(),
		pdk_commit: read(join(process.env.PDK_ROOT, process.env.PDK, "COMMIT")).trim(),
		command, ...result,
	}, null, 2));
}

export function flow(tag, to) {
	execFileSync("librelane", ["--manual-pdk", "--pdk-root", process.env.PDK_ROOT, "--pdk", process.env.PDK,
		"--hide-progress-bar", "--log-level", "ERROR", "--run-tag", tag, "--to", to, "config.json"], { stdio: ["ignore", 2, 2] });
}

export function replay(step, name, overrides = {}, state = "state_in.json") {
	const config = { ...json(join(step, "config.json")), ...overrides };
	save(name + ".json", config);
	execFileSync("python3", ["-m", "librelane.steps", "run", "-c", name + ".json", "-i", join(step, state),
		"-o", name, "--hide-progress-bar", "--log-level", "ERROR"], { env: flowEnv(), stdio: ["ignore", 2, 2] });
	return name;
}

export const typ = "nom_typ_1p20V_25C", slow = "nom_slow_1p08V_125C", fast = "nom_fast_1p32V_m40C";
export function slack(dir, corner) {
	const line = read(join(dir, "ws.max.rpt")).split("\n").find((s) => s.trim().startsWith(corner + ":"));
	const value = line?.split(":")[1].trim();
	if (!value || !Number.isFinite(Number(value))) throw new Error("Missing slack for " + corner + " in " + dir);
	return Number(value);
}

export function routeTiming(run) {
	const final = join(run, "43-openroad-stamidpnr-3");
	const metrics = json(join(final, "state_out.json")).metrics;
	const corners = {}, carried = {};
	for (const corner of [typ, slow, fast]) {
		const dir = corner === typ ? final : replay(final, "timing-" + corner, { PNR_CORNERS: [corner] });
		corners[corner] = slack(dir, corner);
		if (corner !== typ) {
			const value = metrics["timing__setup__ws__corner:" + corner];
			if (!Number.isFinite(value)) throw new Error("Missing cumulative timing metric for " + corner);
			carried[corner] = value;
		}
	}
	return { corners, carried, setup_met: Object.values(corners).every((v) => v >= 0) };
}

export function hasCarriedTiming(run, timing) {
	const observed = read(join(run, "43-openroad-stamidpnr-3/ws.max.rpt"));
	const pre = join(run, "12-openroad-staprepnr");
	return [slow, fast].every((c) => !observed.includes(c) &&
		Math.abs(slack(join(pre, c), c) - timing.carried[c]) <= 0.001);
}
