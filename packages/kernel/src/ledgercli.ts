// The commands `simra ledger ...` (see ledger.ts). cli.ts gives the words after "ledger" to ledgerCommand.
//
//   simra ledger index        read the topic pages, write simra/ledger/index.jsonl, print each malformed block.
//                             Exit code 1 when a block is malformed.
//   simra ledger add --topic <topic> --type <type> --statement <text> --level <level> --evidence <file> --quote <text>
//                    --by owner|agent:<model id> [--entity <name> --quantity <name> --value <number> --unit <unit>
//                    --conditions <text>] [--standing of-record|candidate|open] [--supersedes <id,...>]
//                    [--withdraws <id,...>] [--depends-on <id,...>]
//   simra ledger add <record.json> [--by owner|agent:<model id>]
//                             add one record: the command assigns the id, fills the date and the hash of the evidence
//                             file, checks the quote against the file, appends the block and writes the index. The types
//                             are result, rejection, assumption, open-question and correction. --supersedes sets the old
//                             record to superseded; --withdraws sets it to withdrawn; the command prints the suspects.
//                             The JSON file can hold a list of records: they are written in the order of the list, "#<n>"
//                             in supersedes, withdraws and depends_on is the record of entry n, and the list stops at the
//                             first entry that is refused (exit code 1; the entries before it are written).
//   simra ledger find [<word>...] [--limit <n>] [--json]
//                             the records that have every word, with standing and level. For a superseded record
//                             that matches, the record that holds now comes first. Without a word: every record.
//   simra ledger check [--json]
//                             check the ledger: evidence and quotes, records that depend on a record that no longer
//                             holds, links, two records of-record for one value, levels, class A decisions, the
//                             "State today" lines, removed and edited records. Exit code 0 only for PASS; a check
//                             that did not run gives INCOMPLETE.
//   simra ledger owner        write simra/ledger/OWNER.md and print it: what needs the owner (class A decisions that
//                             wait, open questions), what was decided without the owner, what changed (old value and
//                             new value), and the open findings of the check. `add` and `index` write the page too.
//
// Option: --root <dir> (default: the nearest directory upward with simra.config.json, else the current directory)

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { findRoot } from "./config.ts";
import { formatIndexed, writeIndex } from "./ledger.ts";
import { addRecord, addRecords, formatAdded, formatAddedList, type LedgerInput } from "./ledgeradd.ts";
import { checkLedger, formatLedgerCheck } from "./ledgercheck.ts";
import { findRecords, formatFound } from "./ledgerfind.ts";
import { writeOwnerPage } from "./ledgerowner.ts";

export const LEDGER_USAGE =
	"simra ledger index | simra ledger add --topic <topic> --type result|rejection|assumption|open-question|correction --statement <text> --level measured|simulated|arithmetic|literature|\"not run\" --evidence <file> --quote <text> --by owner|agent:<model id> [--entity <name> --quantity <name> --value <number> --unit <unit> --conditions <text>] [--standing of-record|candidate|open] [--supersedes <id,...>] [--withdraws <id,...>] [--depends-on <id,...>] | simra ledger add <record.json> [--by owner|agent:<model id>] | simra ledger find [<word>...] [--limit <n>] [--json] | simra ledger check [--json] | simra ledger owner";

const ADD_OPTIONS = ["topic", "type", "statement", "entity", "quantity", "value", "unit", "conditions", "level", "evidence", "quote", "standing", "supersedes", "withdraws", "depends-on", "by"];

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
		writeOwnerPage(root, ledger);
		log(`${formatIndexed(ledger)}\nowner page: simra/ledger/OWNER.md`);
		return ledger.problems.length ? 1 : 0;
	}
	if (command === "add" && args.words.length <= 2) {
		let inputs: Record<string, unknown>[];
		let isList = false;
		if (args.words.length === 2) {
			only(args, command, ["by"]);
			const parsed = JSON.parse(readFileSync(args.words[1], "utf8"));
			isList = Array.isArray(parsed);
			inputs = isList ? parsed : [parsed];
			if (!inputs.length || inputs.some((x) => !x || typeof x !== "object" || Array.isArray(x))) throw new Error(`${args.words[1]}: expected one record as a JSON object, or a list of records`);
			inputs = inputs.map((x) => ({ ...x, ...(args.options.by !== undefined ? { by: args.options.by } : {}) }));
		} else {
			only(args, command, ADD_OPTIONS);
			inputs = [{ ...args.options }];
			delete inputs[0].root;
		}
		for (const input of inputs) {
			if ("depends-on" in input) {
				input.depends_on = input["depends-on"];
				delete input["depends-on"];
			}
			// "agent:<model id>" is one word on a command line.
			if (typeof input.by === "string") input.by = input.by.replace(/^agent:\s*/, "agent ");
			if (input.by === undefined) throw new Error("ledger add: give who writes the record with --by owner or --by agent:<model id>");
		}
		if (!isList) {
			const added = addRecord(root, inputs[0] as unknown as LedgerInput);
			writeOwnerPage(root, added.ledger);
			log(formatAdded(added));
			return 0;
		}
		const done = addRecords(root, inputs as unknown as LedgerInput[]);
		if (done.added.length) writeOwnerPage(root, done.added[done.added.length - 1].ledger);
		log(formatAddedList(done));
		return done.refused ? 1 : 0;
	}
	if (command === "find") {
		only(args, command, ["limit"]);
		if (args.options.limit !== undefined && !/^[1-9]\d*$/.test(args.options.limit)) throw new Error("simra ledger find: --limit is a number, 1 or more");
		const found = findRecords(root, args.words.slice(1));
		log(args.flags.has("json") ? JSON.stringify(found, null, 2) : formatFound(found, args.options.limit === undefined ? undefined : Number(args.options.limit)));
		return 0;
	}
	if (command === "check" && args.words.length === 1) {
		only(args, command, []);
		const check = checkLedger(root);
		log(args.flags.has("json") ? JSON.stringify(check, null, 2) : formatLedgerCheck(check));
		return check.status === "pass" ? 0 : 1;
	}
	if (command === "owner" && args.words.length === 1) {
		only(args, command, []);
		log(writeOwnerPage(root).text.trimEnd());
		return 0;
	}
	throw new LedgerUsageError();
}
