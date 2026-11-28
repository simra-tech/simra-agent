// The command line of the vector records (cli.ts calls it):
//
//   simra vectors <block dir> [--clauses <file or ids>] [--json]
//
// The block directory is relative to the current directory. --clauses is a clause list file (relative to the design
// root), or the ids of the clauses separated by commas (for example C1,C2,C3). Without it, <block>/clauses.json is
// read when it is there.

import { existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { clausesFromIds, clauseTable, formatVectors, loadClauses, readVectors } from "./vectors.ts";

export interface VectorCommand {
	root: string;
	/** The words of the command line without the options: the command, then its arguments. */
	args: string[];
	options: Record<string, string>;
	json: boolean;
}

/** The clause list of a command: a file, ids, or the clause list of the block. */
export function clausesOption(root: string, block: string, value: string | undefined) {
	if (value === undefined) return loadClauses(root, block);
	// A value that is a file of the design root is the clause list; else it is a list of ids.
	if (existsSync(resolve(root, value)) || /[\\/]|\.json$/.test(value)) return loadClauses(root, block, value);
	return { path: undefined, list: clausesFromIds(value.split(",")) };
}

/** The real path of a path that may not exist: the real path of its nearest directory that is there, then the rest. */
function real(path: string): string {
	let dir = resolve(path);
	let rest = "";
	while (!existsSync(dir) && dirname(dir) !== dir) {
		rest = join(dir.slice(dirname(dir).length + 1), rest);
		dir = dirname(dir);
	}
	return join(realpathSync(dir), rest);
}

/** A path of the command line (relative to the current directory) as a path relative to the design root. Links are followed. */
export const fromRoot = (root: string, path: string): string => relative(real(root), real(path)) || ".";

export async function vectorsCommand(c: VectorCommand): Promise<number> {
	const [command, arg] = c.args;
	if (command === "vectors" && arg) {
		const block = fromRoot(c.root, arg);
		const vectors = readVectors(c.root, block);
		const clauses = clausesOption(c.root, vectors.block, c.options.clauses);
		if (c.json) console.log(JSON.stringify({ ...vectors, clauses: clauses ? { path: clauses.path ?? null, ...clauseTable(clauses.list, vectors) } : null }, null, 2));
		else console.log(formatVectors(vectors, clauses));
		// A record that cannot be read can hide a proven fault: the command does not end with 0.
		return vectors.unreadable.length ? 1 : 0;
	}
	throw new Error("usage: simra vectors <block dir> [--clauses <file or ids>] [--json]");
}
