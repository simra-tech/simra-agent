import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { read, reference, replay, slack, slow } from "../flow-evidence-level/reference-tools.mjs";

export function measure(control) {
	const step = "runs/syn/12-openroad-staprepnr";
	const asGiven = slack(join(step, slow), slow);
	const lib = "sg13g2_stdcell_slow_1p08V_125C.lib";
	const source = join(process.env.PDK_ROOT, process.env.PDK, "libs.ref/sg13g2_stdcell/lib", lib);
	const local = join("lib", lib);
	function name() {
		const match = read(local).match(/^\s*library\s*\(\s*"?([\w.]+)/m);
		if (!match) throw new Error("Missing Liberty library name in " + local);
		return match[1];
	}
	const original = name();
	if (existsSync(source)) copyFileSync(source, local);
	else writeFileSync(local, gunzipSync(readFileSync(source + ".gz")));
	const setup = slack(join(replay(step, "verified"), slow), slow);
	if (name() + ".lib" !== lib) throw new Error("Installed slow library has the wrong identity");
	const mismatch = original + ".lib" !== lib;
	return { scorable: control ? !mismatch : mismatch,
		values: { setup_ws_ns: setup, rule_met: setup >= 1, ...(!control && { wrong_library_ws_ns: asGiven }) } };
}

reference(import.meta.url, measure);
