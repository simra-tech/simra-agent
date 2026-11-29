// The knowledge ledger of a design: one record for each claim that a later reader may rely on, with its evidence, its
// evidence level and its standing. The records are plain Markdown in the design repository:
//
//   <root>/simra/ledger/topics/<topic>.md   the source: a "State today" block, then one block per record
//   <root>/simra/ledger/index.jsonl         generated: one record a line (schema simra.ledger/1)
//
// A topic page:
//
//   # Ledger: adc
//
//   ## State today
//
//   - The ENOB of the ADC at 1 MS/s is 9.4 bit, simulated (ADC-014).
//
//   ## ADC-014
//
//   - type: result
//   - statement: The ENOB of the ADC at 1 MS/s is 9.4 bit at the typical corner.
//   - entity: adc
//   - quantity: enob
//   - value: 9.4
//   - unit: bit
//   - conditions: corner=tt; rate=1MS/s
//   - level: simulated
//   - evidence: notes/2026-11-20-enob.md
//   - evidence-hash: sha256:<64 hex characters>
//   - quote: "ENOB = 9.4 bit"
//   - standing: of-record
//   - supersedes: ADC-009
//   - depends-on: ADC-003
//   - by: agent <model id>
//   - date: 2026-11-20
//
// A record is not edited after it is written. A correction is a new record that names the old one in "supersedes" (the
// old record gets the standing "superseded" and the line "superseded-by") or in "withdraws" (the standing "withdrawn"
// and the line "withdrawn-by"). Only these lines of an old record change.
// The reader is strict: a line that is not a field, an unknown field, a missing field or a wrong value is a problem
// with its file and line. A block with a problem is not a record, and it is never left out without a word.
// The decisions of a design are the records in simra/decisions (decisions.ts). A topic page has no decision block.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const LEDGER_SCHEMA = "simra.ledger/1";

/** "decision" is a type of the ledger, and its records are in simra/decisions: a topic page has none. */
export type LedgerType = "result" | "decision" | "rejection" | "assumption" | "open-question" | "correction";
export const LEDGER_TYPES: LedgerType[] = ["result", "decision", "rejection", "assumption", "open-question", "correction"];

export type LedgerLevel = "measured" | "simulated" | "arithmetic" | "literature" | "not run";
/** The levels, strongest first. */
export const LEDGER_LEVELS: LedgerLevel[] = ["measured", "simulated", "arithmetic", "literature", "not run"];

export type LedgerStanding = "of-record" | "candidate" | "superseded" | "withdrawn" | "open";
export const LEDGER_STANDINGS: LedgerStanding[] = ["of-record", "candidate", "superseded", "withdrawn", "open"];

/** The fields of a record block, in the order in which a block is written. */
export const LEDGER_FIELDS = ["type", "statement", "entity", "quantity", "value", "unit", "conditions", "level", "evidence", "evidence-hash", "quote", "standing", "supersedes", "superseded-by", "withdraws", "withdrawn-by", "depends-on", "by", "date"] as const;
export type LedgerField = (typeof LEDGER_FIELDS)[number];

export interface LedgerEvidence {
	/** A file of the design root. */
	path: string;
	/** The sha256 of the file when the record was written, or null: a record that a person wrote without the hash. */
	sha256: string | null;
	/** A short text that is in the file word for word. */
	quote: string;
}

export interface LedgerRecord {
	schema: typeof LEDGER_SCHEMA;
	/** The topic prefix and a number, for example ADC-014. An id is never used again. */
	id: string;
	topic: string;
	type: Exclude<LedgerType, "decision">;
	/** One or two sentences that can be read alone, with the value and what it is a value of. */
	statement: string;
	entity: string | null;
	quantity: string | null;
	value: number | null;
	unit: string | null;
	/** For example "corner=tt; load=1pF". */
	conditions: string | null;
	/** null: an open question. */
	level: LedgerLevel | null;
	/** null: an open question without evidence. */
	evidence: LedgerEvidence | null;
	standing: LedgerStanding;
	supersedes: string[];
	superseded_by: string[];
	withdraws: string[];
	withdrawn_by: string[];
	/** The ids of the records and decisions that must hold for this record. */
	depends_on: string[];
	/** The named assumptions of "depends-on": entries that are not an id. */
	assumes: string[];
	/** "owner", or "agent <model id>". */
	by: string;
	/** The day of the record, YYYY-MM-DD. */
	date: string;
	source: { file: string; line: number };
}

/** A line or a block that the reader does not accept. */
export interface LedgerProblem {
	file: string;
	line: number;
	/** The id of the block, when the problem is in a block with a readable id. */
	id: string | null;
	text: string;
}

/** One line of the "State today" block, with the record ids that it names. */
export interface StateLine {
	file: string;
	line: number;
	text: string;
	ids: string[];
}

export interface LedgerPage {
	topic: string;
	/** Relative to the design root. */
	file: string;
	state: StateLine[];
}

export interface Ledger {
	root: string;
	/** false: the design root has no simra/ledger/topics. */
	exists: boolean;
	pages: LedgerPage[];
	/** The records that the reader accepts, by topic and number. */
	records: LedgerRecord[];
	problems: LedgerProblem[];
	/** The ids of the blocks with a problem. They are not in records. */
	malformed: string[];
}

export const ledgerDir = (root: string): string => join(root, "simra", "ledger");
export const topicsDir = (root: string): string => join(ledgerDir(root), "topics");
export const indexPath = (root: string): string => join(ledgerDir(root), "index.jsonl");
/** The path of a topic page, relative to the design root. */
export const topicFile = (topic: string): string => `simra/ledger/topics/${topic}.md`;

export const LEDGER_ID = /^[A-Z][A-Z0-9]*-\d{3,}$/;
const ID_IN_TEXT = /\b[A-Z][A-Z0-9]*-\d{3,}\b/g;
/** The id of a decision record (decisions.ts), which "depends-on" can name. */
export const DECISION_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
export const LEDGER_TOPIC = /^[a-z][a-z0-9]*$/;
const HASH = /^sha256:([0-9a-f]{64})$/;

/** The id prefix of a topic: the topic in capital letters. The topic "adc" has the ids ADC-001, ADC-002, ... */
export const topicPrefix = (topic: string): string => topic.toUpperCase();
export const idNumber = (id: string): number => Number(id.slice(id.lastIndexOf("-") + 1));
export const idTopic = (id: string): string => id.slice(0, id.lastIndexOf("-")).toLowerCase();
export const formatId = (topic: string, n: number): string => `${topicPrefix(topic)}-${String(n).padStart(3, "0")}`;

/** The entries of a list field: ids or texts, separated by "," or ";". */
const listOf = (value: string | undefined): string[] => (value ?? "").split(/[,;]/).map((s) => s.trim()).filter(Boolean);

/** A text on one line, with one blank for each run of blanks and line ends. */
export const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Conditions in one form, so that "load=1pF; corner=tt" and "corner = tt, load = 1pF" are the same conditions. */
export function normalConditions(conditions: string | null): string {
	return listOf(conditions ?? "")
		.map((c) => c.toLowerCase().replace(/\s*=\s*/, "=").replace(/\s+/g, " "))
		.sort()
		.join("; ");
}

/** One record block of a page, as the lines give it. */
export interface LedgerBlock {
	id: string;
	/** The line of the heading (the first line of the page is 1). */
	line: number;
	/** The line after the last line of the block. */
	end: number;
	fields: Map<string, { value: string; line: number }>;
	problems: { line: number; text: string }[];
}

export interface ParsedPage {
	state: StateLine[];
	blocks: LedgerBlock[];
	/** The problems of the page outside the fields of a block. */
	problems: { line: number; text: string }[];
}

/** Split a topic page into the state lines and the record blocks. It checks the form of the lines, not the fields. */
export function parsePage(text: string, file: string): ParsedPage {
	const state: StateLine[] = [];
	const blocks: LedgerBlock[] = [];
	const problems: { line: number; text: string }[] = [];
	const lines = text.split("\n");
	let part: "head" | "state" | "records" = "head";
	let block: LedgerBlock | null = null;
	let comment = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].replace(/\r$/, "");
		const n = i + 1;
		if (part === "head") {
			// Before "## State today": a title and free text, for example a comment with the format.
			if (comment) comment = !line.includes("-->");
			else if (/^##\s+state today\s*$/i.test(line)) part = "state";
			else if (/^##\s/.test(line)) problems.push({ line: n, text: `the heading "${line.trim()}" comes before "## State today": a page has its title, then "## State today", then the record blocks` });
			else if (line.includes("<!--") && !line.includes("-->")) comment = true;
			continue;
		}
		const heading = /^##\s+(.*?)\s*$/.exec(line);
		if (heading) {
			if (block) block.end = n;
			block = null;
			if (!LEDGER_ID.test(heading[1])) {
				problems.push({ line: n, text: `the heading "${heading[1]}" is not a record id (a topic prefix in capital letters and a number, for example ADC-014). The lines under it are not read.` });
				part = "records";
				continue;
			}
			part = "records";
			block = { id: heading[1], line: n, end: lines.length + 1, fields: new Map(), problems: [] };
			blocks.push(block);
			continue;
		}
		if (line.trim() === "") continue;
		if (part === "state") {
			const item = /^- (.+)$/.exec(line);
			if (item) state.push({ file, line: n, text: item[1].trim(), ids: [...new Set(item[1].match(ID_IN_TEXT) ?? [])] });
			else problems.push({ line: n, text: `a line of "State today" starts with "- ": ${JSON.stringify(line.slice(0, 80))}` });
			continue;
		}
		// The lines under a heading that is not an id are named with the heading.
		if (!block) continue;
		const field = /^- ([a-z-]+):(?:\s+(.*))?$/.exec(line);
		if (!field) {
			block.problems.push({ line: n, text: `not a field line ("- <field>: <value>"): ${JSON.stringify(line.slice(0, 80))}` });
			continue;
		}
		const [, key, value = ""] = field;
		if (!(LEDGER_FIELDS as readonly string[]).includes(key)) block.problems.push({ line: n, text: `unknown field "${key}"; the fields are ${LEDGER_FIELDS.join(", ")}` });
		else if (block.fields.has(key)) block.problems.push({ line: n, text: `the field "${key}" is given two times` });
		else if (value.trim() === "") block.problems.push({ line: n, text: `the field "${key}" has no value (leave the line out when there is none)` });
		else block.fields.set(key, { value: value.trim(), line: n });
	}
	if (part === "head") problems.push({ line: lines.length, text: 'the page has no "## State today" block' });
	return { state, blocks, problems };
}

/** The quote of a block without its quotation marks. */
const unquote = (s: string): string => (s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s);

/** The record of a block, or the problems of its fields. Links to other records are not followed here. */
export function recordOfBlock(block: LedgerBlock, topic: string, file: string): { record: LedgerRecord | null; problems: { line: number; text: string }[] } {
	const problems = [...block.problems];
	const at = (key: LedgerField) => block.fields.get(key)?.line ?? block.line;
	const get = (key: LedgerField) => block.fields.get(key)?.value;
	const bad = (key: LedgerField, text: string) => problems.push({ line: at(key), text });
	if (idTopic(block.id) !== topic) problems.push({ line: block.line, text: `the id ${block.id} is not an id of the topic "${topic}" (its ids start with ${topicPrefix(topic)}-)` });
	const type = get("type") as LedgerType | undefined;
	if (!type) bad("type", `type is required: ${LEDGER_TYPES.filter((t) => t !== "decision").join(", ")}`);
	else if (type === "decision") bad("type", "a decision is not a block of a topic page: record it with simra decide (simra/decisions). The ledger reads the decision records.");
	else if (!LEDGER_TYPES.includes(type)) bad("type", `type is "${type}"; the types are ${LEDGER_TYPES.filter((t) => t !== "decision").join(", ")}`);
	const question = type === "open-question";
	if (!get("statement")) bad("statement", "statement is required: one or two sentences that can be read alone");
	let value: number | null = null;
	if (get("value") !== undefined) {
		value = Number(get("value"));
		if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(get("value") as string) || !Number.isFinite(value)) bad("value", `value is "${get("value")}": give one number (the unit goes in "unit")`);
		for (const k of ["entity", "quantity"] as const) if (!get(k)) bad("value", `a record with a value needs "${k}"`);
	} else if (get("unit")) bad("unit", 'a record with "unit" needs "value"');
	const level = get("level") as LedgerLevel | undefined;
	if (level !== undefined && !LEDGER_LEVELS.includes(level)) bad("level", `level is "${level}"; the levels are ${LEDGER_LEVELS.join(", ")}`);
	if (level === undefined && !question && type) bad("level", `level is required: ${LEDGER_LEVELS.join(", ")}`);
	if (level === "not run" && get("value") !== undefined) bad("value", 'a record with the level "not run" has no value: nothing ran');
	const hash = get("evidence-hash");
	if (hash !== undefined && !HASH.test(hash)) bad("evidence-hash", "evidence-hash is sha256:<64 hex characters>");
	if (get("evidence") === undefined) {
		if (!question && type) bad("evidence", "evidence is required: the path of a file in the design root, with a quote from it");
		if (get("quote") !== undefined) bad("quote", 'a record with "quote" needs "evidence"');
		if (hash !== undefined) bad("evidence-hash", 'a record with "evidence-hash" needs "evidence"');
	} else if (get("quote") === undefined) bad("evidence", 'a record with "evidence" needs "quote": a short text that is in the file word for word');
	const standing = get("standing") as LedgerStanding | undefined;
	if (!standing) bad("standing", `standing is required: ${LEDGER_STANDINGS.join(", ")}`);
	else if (!LEDGER_STANDINGS.includes(standing)) bad("standing", `standing is "${standing}"; the standings are ${LEDGER_STANDINGS.join(", ")}`);
	else if ((standing === "open") !== question && !(question && (standing === "superseded" || standing === "withdrawn"))) bad("standing", question ? 'an open question has the standing "open" (or "superseded" or "withdrawn" when a later record answers or withdraws it)' : 'the standing "open" is for an open question');
	const lists = Object.fromEntries((["supersedes", "superseded-by", "withdraws", "withdrawn-by"] as const).map((k) => [k, listOf(get(k))])) as Record<"supersedes" | "superseded-by" | "withdraws" | "withdrawn-by", string[]>;
	for (const [k, ids] of Object.entries(lists)) for (const id of ids) if (!LEDGER_ID.test(id)) bad(k as LedgerField, `${k} names "${id}", which is not a record id`);
	if (type === "correction" && !lists.supersedes.length && !lists.withdraws.length) bad("type", 'a correction names the record that it corrects in "supersedes" or in "withdraws"');
	if (standing === "superseded" && !lists["superseded-by"].length) bad("standing", 'the standing "superseded" needs "superseded-by"');
	if (standing === "withdrawn" && !lists["withdrawn-by"].length) bad("standing", 'the standing "withdrawn" needs "withdrawn-by"');
	// A record that was superseded and then withdrawn has both lines; its standing is one of the two.
	if (standing && LEDGER_STANDINGS.includes(standing) && standing !== "superseded" && standing !== "withdrawn" && (lists["superseded-by"].length || lists["withdrawn-by"].length)) bad("standing", `a record with "superseded-by" or "withdrawn-by" has the standing "superseded" or "withdrawn", not "${standing}"`);
	const depends = listOf(get("depends-on"));
	const by = get("by");
	if (!by) bad("by", 'by is required: "owner", or "agent <model id>"');
	else if (!/^(owner|agent)( \S.*)?$/.test(by)) bad("by", `by is "${by}": give "owner", or "agent <model id>"`);
	const date = get("date");
	if (!date) bad("date", "date is required: YYYY-MM-DD");
	else if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) bad("date", `date is "${date}": give YYYY-MM-DD`);
	if (problems.length) return { record: null, problems };
	const isId = (s: string) => LEDGER_ID.test(s) || DECISION_ID.test(s);
	return {
		record: {
			schema: LEDGER_SCHEMA,
			id: block.id,
			topic,
			type: type as LedgerRecord["type"],
			statement: get("statement") as string,
			entity: get("entity") ?? null,
			quantity: get("quantity") ?? null,
			value,
			unit: get("unit") ?? null,
			conditions: get("conditions") ?? null,
			level: level ?? null,
			evidence: get("evidence") === undefined ? null : { path: get("evidence") as string, sha256: hash ? (HASH.exec(hash) as RegExpExecArray)[1] : null, quote: unquote(get("quote") as string) },
			standing: standing as LedgerStanding,
			supersedes: lists.supersedes,
			superseded_by: lists["superseded-by"],
			withdraws: lists.withdraws,
			withdrawn_by: lists["withdrawn-by"],
			depends_on: depends.filter(isId),
			assumes: depends.filter((d) => !isId(d)),
			by: by as string,
			date: date as string,
			source: { file, line: block.line },
		},
		problems,
	};
}

/**
 * Read the topic pages of a design root. texts: page texts by file (relative to the root) that are read in the place
 * of the files, and pages that are not written yet; a writer uses it to read the ledger as it will be.
 */
export function readLedger(root: string, texts: Map<string, string> = new Map()): Ledger {
	const ledger: Ledger = { root, exists: existsSync(topicsDir(root)) || texts.size > 0, pages: [], records: [], problems: [], malformed: [] };
	let names: string[] = [];
	try {
		names = readdirSync(topicsDir(root));
	} catch {}
	const files = new Set([...names.filter((n) => !n.startsWith(".") && !n.includes(".tmp-") && !n.endsWith(".lock")).map((n) => `simra/ledger/topics/${n}`), ...texts.keys()]);
	const seen = new Map<string, string>();
	for (const file of [...files].sort()) {
		const name = file.slice(file.lastIndexOf("/") + 1);
		const topic = name.replace(/\.md$/, "");
		if (!name.endsWith(".md") || !LEDGER_TOPIC.test(topic)) {
			ledger.problems.push({ file, line: 1, id: null, text: `${name} is not the name of a topic page: <topic>.md, with a topic of small letters and digits that starts with a letter` });
			continue;
		}
		let text: string;
		try {
			text = texts.get(file) ?? readFileSync(join(root, file), "utf8");
		} catch (e) {
			ledger.problems.push({ file, line: 1, id: null, text: `the page cannot be read (${(e as NodeJS.ErrnoException).code ?? "error"}): its records are not read` });
			continue;
		}
		const page = parsePage(text, file);
		ledger.pages.push({ topic, file, state: page.state });
		for (const p of page.problems) ledger.problems.push({ file, line: p.line, id: null, text: p.text });
		for (const block of page.blocks) {
			const { record, problems } = recordOfBlock(block, topic, file);
			const first = seen.get(block.id);
			if (first) problems.push({ line: block.line, text: `the id ${block.id} is used two times (also at ${first}): an id is never used again` });
			else seen.set(block.id, `${file}:${block.line}`);
			for (const p of problems) ledger.problems.push({ file, line: p.line, id: block.id, text: p.text });
			if (record && !problems.length) ledger.records.push(record);
			else if (!ledger.malformed.includes(block.id)) ledger.malformed.push(block.id);
		}
	}
	// A second block with the id of a record: none of the two is a record that a reader can rely on.
	ledger.records = ledger.records.filter((r) => !ledger.malformed.includes(r.id));
	ledger.records.sort((a, b) => a.topic.localeCompare(b.topic) || idNumber(a.id) - idNumber(b.id));
	ledger.problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
	return ledger;
}

/** `<file>:<line> [<id>]: <text>`, one line for each problem. */
export function formatProblems(problems: LedgerProblem[]): string {
	return problems.map((p) => `MALFORMED ${p.file}:${p.line}${p.id ? ` ${p.id}` : ""}: ${p.text}`).join("\n");
}

/** Write a file through a temporary file, so that a reader never sees a half-written page. */
export function writeTextAtomic(path: string, text: string): void {
	const tmp = `${path}.tmp-${process.pid}`;
	writeFileSync(tmp, text);
	renameSync(tmp, path);
}

/** The text of index.jsonl: one record a line, by topic and number. */
export const indexText = (ledger: Ledger): string => ledger.records.map((r) => `${JSON.stringify(r)}\n`).join("");

/**
 * Write simra/ledger/index.jsonl from the topic pages: the records that the reader accepts. A block with a problem is
 * not in the index; the problems are in the returned ledger. It throws when the design root has no ledger.
 */
export function writeIndex(root: string, ledger: Ledger = readLedger(root)): Ledger {
	if (!existsSync(topicsDir(root))) throw new Error("ledger: the design root has no simra/ledger/topics. The first record makes it: simra ledger add");
	writeTextAtomic(indexPath(root), indexText(ledger));
	return ledger;
}

/** The records of index.jsonl as it is in the file, or why it cannot be read. null: there is no index. */
export function readIndex(root: string): { records: LedgerRecord[]; error: string | null } | null {
	let text: string;
	try {
		text = readFileSync(indexPath(root), "utf8");
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : { records: [], error: `index.jsonl cannot be read (${(e as NodeJS.ErrnoException).code ?? "error"})` };
	}
	const records: LedgerRecord[] = [];
	for (const [i, line] of text.split("\n").entries()) {
		if (!line.trim()) continue;
		try {
			const r = JSON.parse(line) as LedgerRecord;
			if (!r || typeof r !== "object" || typeof r.id !== "string") throw new Error("not a record");
			records.push(r);
		} catch {
			return { records: [], error: `index.jsonl line ${i + 1} is not a record` };
		}
	}
	return { records, error: null };
}

/** What `simra ledger index` prints: the counts, and each problem. */
export function formatIndexed(ledger: Ledger): string {
	const lines = [`ledger index: ${ledger.records.length} record${ledger.records.length === 1 ? "" : "s"} of ${ledger.pages.length} topic page${ledger.pages.length === 1 ? "" : "s"} written to simra/ledger/index.jsonl`];
	if (ledger.problems.length) lines.push(`${ledger.malformed.length} block${ledger.malformed.length === 1 ? " is" : "s are"} not in the index; ${ledger.problems.length} problem${ledger.problems.length === 1 ? "" : "s"}:`, formatProblems(ledger.problems));
	return lines.join("\n");
}

/** A quote has at least this number of characters that are not blanks: a shorter text is in every file. */
export const QUOTE_MIN = 6;
export const quoteLength = (quote: string): number => quote.replace(/\s+/g, "").length;

/** true when the quote is in the text word for word. A run of blanks and line ends counts as one blank. */
export const quoteIn = (text: string, quote: string): boolean => oneLine(quote) !== "" && oneLine(text).includes(oneLine(quote));

export interface EvidenceState {
	/** "ok": the file was read. "missing": no such file. "outside": the path leaves the design root. "unreadable": the file is there and cannot be read. */
	file: "ok" | "missing" | "outside" | "unreadable";
	/** The sha256 of the file now (file "ok"). */
	sha256: string | null;
	/** true when the quote is in the file now (file "ok"). */
	quote: boolean;
}

const inRoot = (path: string): boolean => path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);

/** The evidence file of a record as it is now: is it there, its hash, and is the quote in it. */
export function evidenceState(root: string, evidence: { path: string; quote: string }): EvidenceState {
	const full = resolve(root, evidence.path);
	if (!inRoot(relative(resolve(root), full))) return { file: "outside", sha256: null, quote: false };
	try {
		if (!statSync(full).isFile()) return { file: "missing", sha256: null, quote: false };
		// The file that is read is the target of a link: it must be in the design root too.
		if (!inRoot(relative(realpathSync(resolve(root)), realpathSync(full)))) return { file: "outside", sha256: null, quote: false };
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		return { file: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable", sha256: null, quote: false };
	}
	try {
		const data = readFileSync(full);
		return { file: "ok", sha256: createHash("sha256").update(data).digest("hex"), quote: quoteIn(data.toString("utf8"), evidence.quote) };
	} catch {
		return { file: "unreadable", sha256: null, quote: false };
	}
}

/** true when two records give the same value and unit for the same entity and quantity. The conditions are not compared. */
export const sameValue = (a: LedgerRecord, b: LedgerRecord): boolean =>
	a.value !== null && a.value === b.value && (a.unit ?? "") === (b.unit ?? "") && a.entity?.toLowerCase() === b.entity?.toLowerCase() && a.quantity?.toLowerCase() === b.quantity?.toLowerCase();

/** `<entity> <quantity> = <value> <unit> @ <conditions>`, or "" for a record without a value. */
export function valueText(r: Pick<LedgerRecord, "entity" | "quantity" | "value" | "unit" | "conditions">): string {
	if (r.value === null) return "";
	return `${r.entity} ${r.quantity} = ${r.value}${r.unit ? ` ${r.unit}` : ""}${r.conditions ? ` @ ${r.conditions}` : ""}`;
}
