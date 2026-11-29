// The adapter catalogue: which adapters and operations a design root has, in a short form (one line per operation, the
// first sentence of its description) and in the full form (the whole description: inputs, measurements, limits).
// A model call carries the tool descriptions each time, so the short form is the one for a tool description; the full
// text of one operation is read when it is needed (operationHelp, command "simra adapters").

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { readJson } from "./records.ts";
import { type AdapterManifest, BUILTIN_ADAPTER_DIR } from "./runner.ts";

/** The longest summary line of an operation, in characters. A longer first sentence is cut at a word, with "...". */
export const SUMMARY_MAX = 240;

/**
 * The first sentence of an operation description. A full stop ends the sentence when it is outside brackets and a
 * space or the end of the text follows it. A text without such a stop is its own summary.
 */
export function operationSummary(description: string, max = SUMMARY_MAX): string {
	const text = description.trim().replace(/\s+/g, " ");
	let depth = 0;
	let end = text.length;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === "(" || c === "[" || c === "{") depth++;
		else if ((c === ")" || c === "]" || c === "}") && depth > 0) depth--;
		else if (c === "." && depth === 0 && (i + 1 === text.length || text[i + 1] === " ")) {
			end = i + 1;
			break;
		}
	}
	const sentence = text.slice(0, end);
	if (sentence.length <= max) return sentence;
	const cut = sentence.slice(0, max - 3);
	const space = cut.lastIndexOf(" ");
	return `${space > max / 2 ? cut.slice(0, space) : cut}...`;
}

/** The adapter directories of a design root: those of simra.config.json first, then the built-in adapters. */
export function adapterDirs(root?: string): string[] {
	let own: string[] = [];
	if (root) {
		try {
			own = loadConfig(root).adapter_dirs ?? [];
		} catch {
			own = [];
		}
	}
	return [...own, BUILTIN_ADAPTER_DIR];
}

/** The manifests of the adapters in the directories, by name. The first directory that has a name wins, as in a run. */
export function adapterManifests(dirs: string[]): AdapterManifest[] {
	const seen = new Map<string, AdapterManifest>();
	for (const base of dirs) {
		if (!existsSync(base)) continue;
		for (const name of readdirSync(base).sort()) {
			const path = join(base, name, "adapter.json");
			if (seen.has(name) || !existsSync(path)) continue;
			try {
				seen.set(name, readJson<AdapterManifest>(path));
			} catch {
				// A manifest that does not parse is not listed. A run of that adapter gives the error.
			}
		}
	}
	return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * One line per operation of each adapter. Form "full": the whole description. Form "short": the first sentence.
 */
export function adapterCatalog(dirs: string[], form: "short" | "full"): string {
	const lines: string[] = [];
	for (const manifest of adapterManifests(dirs)) {
		for (const [op, { description }] of Object.entries(manifest.operations)) {
			lines.push(`- adapter "${manifest.name}", operation "${op}": ${form === "full" ? description : operationSummary(description)}`);
		}
	}
	return lines.join("\n");
}

export interface OperationHelp {
	/** False when the adapter or the operation is not there. The text then names what is there. */
	found: boolean;
	/** The pairs "<adapter>|<operation>" whose full description is in the text. */
	shown: string[];
	text: string;
}

/**
 * The full description of one operation, or of every operation of an adapter when no operation is given. An unknown
 * adapter or operation gives found false and the list of the names that exist; it does not throw.
 */
export function operationHelp(dirs: string[], adapter: string, operation?: string): OperationHelp {
	const manifests = adapterManifests(dirs);
	const manifest = manifests.find((m) => m.name === adapter);
	if (!manifest) {
		return { found: false, shown: [], text: `adapter "${adapter}" not found. Adapters: ${manifests.map((m) => m.name).join(", ") || "(none)"}` };
	}
	const ops = Object.keys(manifest.operations);
	if (operation !== undefined && !(operation in manifest.operations)) {
		return { found: false, shown: [], text: `adapter "${adapter}" has no operation "${operation}". Operations: ${ops.join(", ")}` };
	}
	const chosen = operation === undefined ? ops : [operation];
	const text = chosen.map((op) => `adapter "${manifest.name}" (version ${manifest.version}), operation "${op}":\n${manifest.operations[op].description}`).join("\n\n");
	return { found: true, shown: chosen.map((op) => `${manifest.name}|${op}`), text };
}
