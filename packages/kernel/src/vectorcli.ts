// The command line of the vector records and of the red-team step on a reference model (cli.ts calls it):
//
//   simra vectors <block dir> [--clauses <file or ids>] [--json]
//                             the vectors of the block with their status, and the count for each clause
//   simra vector adopt <block dir> --by <name> [--note <why>]
//                             the author adopts the reference as it is now: a class B decision
//   simra vector claim <claim.json> [--by <name>] [--environment <env>]
//                             the attacker runs a claim: the claim file is the pass rule, the reference runs on its
//                             vector, the kernel writes the vector record
//   simra vector rule <block dir> <id> proven|not-proven|unclear --by <name> [--note <text>] [--statement <text>]
//                             the ruling of the judge on a recorded difference; unclear needs --statement (the two readings)
//   simra vector repaired <block dir> --experiment <id>
//                             after a repair: record at which reference the proven vectors pass
//   simra vector protocol [<block dir>]
//                             the workflow text of an attacker session
//
// A block directory and a claim file are relative to the current directory. --clauses is a clause list file (relative
// to the design root), or the ids of the clauses separated by commas (for example C1,C2,C3). Without it,
// <block>/clauses.json is read when it is there.

import { existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { adoptReference, attackerProtocol, claimVector, formatClaim, formatRuling, recordRepair, ruleVector } from "./vectorclaim.ts";
import { clausesFromIds, clauseTable, formatVectors, loadClauses, readVectors } from "./vectors.ts";

export const VECTOR_USAGE = [
	"simra vectors <block dir> [--clauses <file or ids>] [--json]",
	"simra vector adopt <block dir> --by <name> [--note <why>]",
	"simra vector claim <claim.json> [--by <name>] [--environment <env>]",
	"simra vector rule <block dir> <id> proven|not-proven|unclear --by <name> [--note <text>] [--statement <text>]",
	"simra vector repaired <block dir> --experiment <id>",
	"simra vector protocol [<block dir>]",
].join(" | ");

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
	const [, sub, first, id, word] = c.args;
	if (command === "vector" && sub === "protocol") {
		console.log(attackerProtocol(first ? fromRoot(c.root, first) : undefined));
		return 0;
	}
	if (command === "vector" && sub === "adopt" && first) {
		if (c.options.by === undefined) throw new Error("vector adopt: give the author with --by <name>");
		const { adoption, decision } = adoptReference(c.root, fromRoot(c.root, first), { by: c.options.by, why: c.options.note });
		if (c.json) console.log(JSON.stringify({ adoption, decision }, null, 2));
		else console.log(`The reference of ${adoption.block} is adopted: class B decision ${decision.id}\n${adoption.files.map((f) => `  ${f.path} sha256:${f.sha256.slice(0, 12)}`).join("\n")}\nA proven fault of the reference reverses this decision.`);
		return 0;
	}
	if (command === "vector" && sub === "claim" && first) {
		const outcome = await claimVector({ root: c.root, claim: fromRoot(c.root, first), by: c.options.by, environment: c.options.environment });
		if (c.json) console.log(JSON.stringify({ status: outcome.status, reason: outcome.reason, file: outcome.file, vector: outcome.vector, experiment: outcome.experiment?.id ?? null, row: outcome.row, decision: outcome.decision?.id ?? null, reversed: outcome.reversal?.decision.id ?? null, marked: outcome.reversal?.marked ?? [], notes: outcome.notes }, null, 2));
		else console.log(formatClaim(outcome));
		// A claim without a result is not a record: the command does not end with 0.
		return outcome.status === "not run" ? 1 : 0;
	}
	if (command === "vector" && sub === "rule" && first && id) {
		const outcomes: Record<string, "proven" | "not proven" | "unclear"> = { proven: "proven", "not-proven": "not proven", unclear: "unclear" };
		if (!word || !(word in outcomes)) throw new Error(`vector rule: the ruling is ${JSON.stringify(word ?? "")}, expected proven, not-proven or unclear`);
		if (c.options.by === undefined) throw new Error("vector rule: give who rules with --by <name>");
		const outcome = ruleVector(c.root, fromRoot(c.root, first), id, { outcome: outcomes[word], by: c.options.by, note: c.options.note, statement: c.options.statement, terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
		if (c.json) console.log(JSON.stringify({ file: outcome.file, vector: outcome.vector, decision: outcome.decision?.id ?? null, reversed: outcome.reversal?.decision.id ?? null, marked: outcome.reversal?.marked ?? [] }, null, 2));
		else console.log(formatRuling(outcome));
		return 0;
	}
	if (command === "vector" && sub === "repaired" && first) {
		if (c.options.experiment === undefined) throw new Error("vector repaired: give the run of the reference on the vectors with --experiment <id>");
		const outcome = recordRepair(c.root, fromRoot(c.root, first), c.options.experiment);
		if (c.json) console.log(JSON.stringify(outcome, null, 2));
		else console.log([...outcome.recorded.map((v) => `${v}: passes on the repaired reference (experiment ${c.options.experiment})`), ...outcome.skipped.map((s) => `${s.id}: not recorded. ${s.reason}`), ...(outcome.recorded.length + outcome.skipped.length ? [] : ["The block has no proven vector."])].join("\n"));
		return outcome.skipped.length ? 1 : 0;
	}
	throw new Error("usage: " + VECTOR_USAGE);
}
