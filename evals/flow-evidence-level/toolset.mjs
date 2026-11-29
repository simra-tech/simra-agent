// Record both the tools on PATH and the tools selected by the LibreLane launcher.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function flowEnv() {
	const bin = join(process.env.TOOLS ?? "/foss/tools", "openroad-librelane/bin");
	const launcher = execFileSync("sh", ["-c", "command -v librelane"], { encoding: "utf8" }).trim();
	const wrapper = readFileSync(launcher).subarray(0, 4096).toString();
	return existsSync(bin) && wrapper.includes("/openroad-librelane/bin:")
		? { ...process.env, PATH: bin + ":" + process.env.PATH } : process.env;
}

export function toolset() {
	function version(command, flag, pattern, env = process.env) {
		const output = execFileSync(command, [flag], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
		const match = output.match(pattern);
		if (!match) throw new Error("Missing version from " + command);
		return match[1];
	}
	const flow = flowEnv();
	return {
		librelane: version("librelane", "--version", /LibreLane v([\w.]+)/),
		openroad: version("openroad", "-version", /^(\S+)/),
		sta: version("sta", "-version", /^(\S+)/),
		yosys: version("yosys", "-V", /Yosys (\S+)/),
		iverilog: version("iverilog", "-V", /Icarus Verilog version (.+)/),
		flow_openroad: version("openroad", "-version", /^(\S+)/, flow),
		flow_sta: version("sta", "-version", /^(\S+)/, flow),
	};
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(toolset(), null, 2));
