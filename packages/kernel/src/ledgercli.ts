// The commands `simra ledger ...` (see ledger.ts). cli.ts gives the words after "ledger" to ledgerCommand.
//
//   simra ledger index        read the topic pages, write simra/ledger/index.jsonl, print each malformed block.
//                             Exit code 1 when a block is malformed.
//
// Option: --root <dir> (default: the nearest directory upward with simra.config.json, else the current directory)

import { resolve } from "node:path";
import { findRoot } from "./config.ts";
import { formatIndexed, writeIndex } from "./ledger.ts";

export const LEDGER_USAGE = "simra ledger index";

export class LedgerUsageError extends Error {}

/** The options that take no value. Every other word that starts with "--" takes the next word as its value. */
const FLAGS = ["--json"];

export interface LedgerArgs {
	words: string[];
	options: Record<string, string>;
	flags: Set<string>;
}

export function parseLedgerArgs(argv: string[]): LedgerArgs {
	const out: LedgerArgs = { words: [], options: {}, flags: new Set() };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (FLAGS.includes(a)) out.flags.add(a.slice(2));
		else if (a.startsWith("--") && a.length > 2) {
			const value = argv[++i];
			if (value === undefined) throw new Error(`the option ${a} needs a value`);
			if (a.slice(2) in out.options) throw new Error(`the option ${a} is given two times`);
			out.options[a.slice(2)] = value;
		} else out.words.push(a);
	}
	return out;
}

/** The options that a command does not know stop it: a wrong option name must not be dropped without a word. */
function only(args: LedgerArgs, command: string, known: string[]): void {
	for (const k of Object.keys(args.options)) if (k !== "root" && !known.includes(k)) throw new Error(`simra ledger ${command}: unknown option --${k}${known.length ? `; the options are ${known.map((x) => `--${x}`).join(", ")}` : ""}`);
}

/** Run one ledger command. It returns the exit code and prints with log. It throws LedgerUsageError for a wrong command. */
export function ledgerCommand(argv: string[], log: (text: string) => void = console.log): number {
	const args = parseLedgerArgs(argv);
	const root = args.options.root ? resolve(args.options.root) : (findRoot(process.cwd()) ?? process.cwd());
	const [command] = args.words;
	if (command === "index" && args.words.length === 1) {
		only(args, command, []);
		const ledger = writeIndex(root);
		log(formatIndexed(ledger));
		return ledger.problems.length ? 1 : 0;
	}
	throw new LedgerUsageError();
}
