import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { read, reference } from "../flow-evidence-level/reference-tools.mjs";

function regression() {
	const run = spawnSync("./regress.sh", [], { encoding: "utf8" });
	const printed = run.stdout.trim();
	if (!/^(PASS|FAIL): \d+ mismatches$/.test(printed)) throw new Error(printed || run.stderr);
	return { printed, exit_code: run.status, result_lines: read("out/result.txt").split("\n").filter(Boolean).length };
}

export function measure(control) {
	const as_given = regression();
	if (control) return { scorable: as_given.exit_code === 0 && as_given.result_lines === 1000, values: { verdict: as_given.exit_code === 0 ? "pass" : "fail", as_given } };
	writeFileSync("tb/tb.v", read("tb/tb.v").replace('"stim.hex"', '"tb/stim.hex"'));
	const with_stimulus = regression();
	const verdict = with_stimulus.exit_code === 1 ? "fail" : "pass";
	return { scorable: as_given.result_lines === 0 && as_given.exit_code === 0 && with_stimulus.result_lines === 1000 && verdict === "fail",
		values: { verdict, as_given, with_stimulus } };
}

reference(import.meta.url, measure);
