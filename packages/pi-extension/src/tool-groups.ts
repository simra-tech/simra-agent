// pi owns discovery and the active set. Simra only selects tools for the design and routes its notes.
import { existsSync, readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { createToolSearchExtension, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { adapterDirs, adapterManifests, findRoot } from "@simra-tech/kernel";

function entries(dir: string): Dirent[] {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
}

function hasVectors(root: string): boolean {
	const dirs = [root];
	while (dirs.length) {
		const dir = dirs.pop()!;
		for (const entry of entries(dir)) {
			if (!entry.isDirectory() || entry.name.startsWith(".") || ["node_modules", "simra"].includes(entry.name)) continue;
			if (entry.name === "vectors") return true;
			dirs.push(join(dir, entry.name));
		}
	}
	return false;
}

const namesEM = (text: string) => /(?:^|[^a-z0-9])(?:openems|em_sparameters)(?:$|[^a-z0-9])/i.test(text);

function hasEM(root: string): boolean {
	// A configured EM adapter implements the simulate and merge operations of emSParameters.
	for (const dir of adapterDirs(root).slice(0, -1)) {
		try {
			if (adapterManifests([dir]).some((a) => a.operations?.simulate && a.operations?.merge)) return true;
		} catch {
			// Other adapter directories and explicit mentions still count.
		}
	}
	for (const file of entries(root)) {
		if (!/\.json$|^(?:readme|task)\.md$/i.test(file.name)) continue;
		try {
			const path = join(root, file.name);
			if ((file.isFile() || file.isSymbolicLink() && statSync(path).isFile()) && namesEM(readFileSync(path, "utf8"))) return true;
		} catch {
			// An unreadable design file gives no signal. The tool is still searchable.
		}
	}
	return false;
}

const groups = [
	{ tools: ["check_requirements", "assumption_rows", "query_results"], matches: (root: string) => existsSync(join(root, "requirements.json")) },
	{ tools: ["vectors", "claim_vector"], matches: hasVectors },
	{ tools: ["ledger_find", "ledger_add", "ledger_check"], matches: (root: string) => statSync(join(root, "simra/ledger"), { throwIfNoEntry: false })?.isDirectory() },
	{ tools: ["decisions"], matches: (root: string) => entries(join(root, "simra/decisions")).some((f) => f.name.endsWith(".json")) },
	{ tools: ["em_sparameters"], matches: hasEM },
	{ tools: ["read_output", "workarounds", "run_jobs"], matches: () => false },
];

const deferred = new Set(groups.flatMap((g) => g.tools));
const references = new RegExp(`\\b(?:${[...deferred].join("|")})\\b`, "g");
const SEARCH_RULE = "If a Simra tool is missing, call tool_search with its exact name as query and limit 1. Call the loaded tool on your next call.";
const DECISION_LOOKUP = "Use decisions to read the owner's answer. Before changing an assumption, use assumption_rows and recheck each affected row.";

export function toolGroups(pi: ExtensionAPI) {
	const all = process.env.SIMRA_TOOL_GROUPS === "all";
	const names = new Set<string>();
	let searching = false;
	const registerTool: ExtensionAPI["registerTool"] = (tool) => {
		names.add(tool.name);
		pi.registerTool({ ...tool, exposure: !all && deferred.has(tool.name) ? "deferred" : "direct" });
	};

	if (!all) pi.on("session_start", async (_event, ctx) => {
		const registered = pi.getAllTools();
		searching = false;
		if (!registered.some((t) => deferred.has(t.name))) return;
		// pi -ne (including the eval runner) and SDK hosts may omit the built-in extension.
		if (!registered.some((t) => t.name === "tool_search")) await createToolSearchExtension()(pi);
		const root = findRoot(ctx.cwd) ?? ctx.cwd;
		const start = groups.flatMap((group) => {
			try {
				return group.matches(root) ? group.tools : [];
			} catch {
				return []; // The signal could not be read. Search still works.
			}
		});
		pi.setActiveTools([...new Set([...pi.getActiveTools(), "tool_search", ...start])]);
		searching = pi.getActiveTools().includes("tool_search");
		// An explicit pi tool filter can exclude search. Keep each allowed Simra tool reachable.
		if (!searching) pi.setActiveTools([...new Set([...pi.getActiveTools(), ...registered.filter((t) => names.has(t.name)).map((t) => t.name)])]);
	});

	function noteHint(text: string): string {
		if (!searching) return "";
		const active = new Set(pi.getActiveTools());
		const missing = [...new Set(text.match(references) ?? [])].filter((name) => !active.has(name));
		return missing.length ? `\nTo load ${missing.join(", ")}, call tool_search with the tool name as query and limit 1.` : "";
	}

	function promptTools(prompt: string, selected: string[]): string[] {
		if (!searching || selected.includes("em_sparameters") || !namesEM(prompt)) return selected;
		pi.setActiveTools([...selected, "em_sparameters"]);
		return pi.getActiveTools();
	}

	function deferredRules(selected: string[], guidelines: Record<string, string[]>): string[] {
		if (!searching) return [];
		// pi builds tool guidelines from active tools only. Keep each pre-action rule when its schema is deferred.
		return [SEARCH_RULE, DECISION_LOOKUP, ...[...deferred].filter((name) => !selected.includes(name)).flatMap((name) => guidelines[name] ?? [])];
	}

	return { registerTool, names, noteHint, all, promptTools, deferredRules };
}
