// Add a record to the knowledge ledger (see ledger.ts). The writer takes the fields, assigns the id, fills the date and
// the hash of the evidence file, checks that the quote is in the file, appends the block to the topic page and writes
// the index again. A record with "supersedes" or "withdraws" sets the standing of the old record and its reverse
// link. These are the only lines of an old record that change. The writer then lists the suspects: every record that
// depends on the old record, every record that repeats its value, and every "State today" line that names it.
// A record that the check (ledgercheck.ts) would name as a finding at once is not written.
// One writer at a time: the writer holds the lock simra/ledger/ledger.lock (see withLock in decisions.ts).

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { readDecisions, withLock } from "./decisions.ts";
import { DECISION_ID, evidenceState, formatId, idNumber, idTopic, indexText, type Ledger, LEDGER_FIELDS, LEDGER_ID, LEDGER_LEVELS, LEDGER_TOPIC, type LedgerField, type LedgerRecord, ledgerDir, LEDGER_TYPES, indexPath, oneLine, parsePage, QUOTE_MIN, quoteLength, readIndex, readLedger, recordOfBlock, sameValue, type StateLine, topicFile, topicsDir, valueText, writeTextAtomic } from "./ledger.ts";
import { checkLedger, type LedgerFinding } from "./ledgercheck.ts";
import { experimentDir } from "./records.ts";

/** What the caller gives. A list is a list of ids, or one text with "," between the ids. */
export interface LedgerInput {
	topic: string;
	type: string;
	statement: string;
	entity?: string;
	quantity?: string;
	value?: number | string;
	unit?: string;
	conditions?: string;
	level?: string;
	/** A file of the design root, or the id of an experiment (its result.json) or of a check (its verdict.json). */
	evidence?: string;
	quote?: string;
	/** Default: "open" for an open question, else "candidate". */
	standing?: string;
	supersedes?: string[] | string;
	withdraws?: string[] | string;
	depends_on?: string[] | string;
	/** "owner", or "agent <model id>". */
	by: string;
}

const INPUT_KEYS = ["topic", "type", "statement", "entity", "quantity", "value", "unit", "conditions", "level", "evidence", "quote", "standing", "supersedes", "withdraws", "depends_on", "by"];

/** A record that a correction makes doubtful, or a "State today" line that names a record that no longer holds. */
export interface LedgerSuspect {
	/** The id of the suspect record, or null for a line of "State today". */
	id: string | null;
	why: string;
	text: string;
	file: string;
	line: number;
}

export interface LedgerAdded {
	record: LedgerRecord;
	/** The records that the new record set to "superseded" and to "withdrawn". */
	superseded: string[];
	withdrawn: string[];
	suspects: LedgerSuspect[];
	/** The notes of the check that name the new record (see ledgercheck.ts). */
	notes: LedgerFinding[];
	/** The ledger after the write, with the problems of the other blocks. */
	ledger: Ledger;
}

const list = (x: string[] | string | undefined): string[] => (Array.isArray(x) ? x : typeof x === "string" ? x.split(/[,;]/) : []).map((s) => String(s).trim()).filter(Boolean);
const text = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";

/** The first lines of a new topic page: the title, the format for a person who writes a block by hand, and an empty "State today". */
export function newPageText(topic: string): string {
	const id = formatId(topic, 1);
	return [
		`# Ledger: ${topic}`,
		"",
		"<!--",
		`The knowledge ledger of this design, topic "${topic}" (schema simra.ledger/1): one block for each claim that a later`,
		'reader may rely on. Read "State today" first. A record with the standing "superseded" or "withdrawn" does not hold:',
		'use the record that its "superseded-by" or "withdrawn-by" line names.',
		"Add a record with `simra ledger add`, or append a block by hand. A block is a heading with the next id and one line",
		"for each field:",
		"",
		`    ## ${id}`,
		"",
		"    - type: result                      (result, rejection, assumption, open-question or correction)",
		"    - statement: One or two sentences that can be read alone, with the value and what it is a value of.",
		"    - entity: block                     (entity, quantity, value, unit, conditions: for a number)",
		"    - quantity: gain",
		"    - value: 52.1",
		"    - unit: dB",
		"    - conditions: corner=tt; load=1pF",
		"    - level: simulated                  (measured, simulated, arithmetic, literature or not run)",
		"    - evidence: notes/study.md          (a file of this repository)",
		"    - evidence-hash: sha256:<the sha256 of the file>",
		'    - quote: "a short text that is in the file word for word"',
		"    - standing: candidate               (of-record, candidate, or open for an open question)",
		`    - supersedes: ${id}                (the ids that this record replaces; "withdraws" for a claim without a successor)`,
		`    - depends-on: ${id}                (the ids that must hold for this record)`,
		"    - by: agent <model id>              (or: owner)",
		"    - date: 2026-01-31",
		"",
		"Required lines: type, statement, standing, by and date; and for every type except open-question also level,",
		"evidence and quote (a rejection and an assumption have a level too: how the claim was obtained). Leave out any other",
		'line that has no value. Do not edit a record. To correct one, add a record that names it in "supersedes", set the old',
		'record to "standing: superseded" and give it the line "superseded-by: <new id>" (the command does both). The text in',
		'brackets above is not part of a line. Each line of "State today" names its record ids. Run `simra ledger check` after',
		"a change by hand.",
		"-->",
		"",
		"## State today",
		"",
	].join("\n");
}

/** The evidence of the input as a path relative to the design root: a path, or the id of an experiment or of a check. */
function evidencePath(root: string, entry: string): string {
	if (/^[\w.-]+$/.test(entry) && !existsSync(resolve(root, entry))) {
		const result = join(experimentDir(root, entry), "result.json");
		if (existsSync(result)) return relative(root, result);
		const verdict = join(root, "simra", "checks", entry, "verdict.json");
		if (existsSync(verdict)) return relative(root, verdict);
	}
	return relative(resolve(root), resolve(root, entry));
}

/** The block of a record as the lines of a topic page. */
export function blockText(id: string, fields: Partial<Record<LedgerField, string>>): string {
	const lines = [`## ${id}`, ""];
	for (const key of LEDGER_FIELDS) if (fields[key] !== undefined && fields[key] !== "") lines.push(`- ${key}: ${fields[key]}`);
	return `${lines.join("\n")}\n`;
}

/** Set the standing and the reverse link of one block in the text of its page. */
function setStanding(pageText: string, file: string, id: string, standing: "superseded" | "withdrawn", by: string): string {
	const block = parsePage(pageText, file).blocks.find((b) => b.id === id);
	const at = block?.fields.get("standing");
	if (!block || !at) throw new Error(`ledger: the block ${id} of ${file} has no standing line`);
	const lines = pageText.split("\n");
	const key = standing === "superseded" ? "superseded-by" : "withdrawn-by";
	const link = block.fields.get(key);
	lines[at.line - 1] = `- standing: ${standing}`;
	if (link) lines[link.line - 1] = `- ${key}: ${link.value}, ${by}`;
	else lines.splice(at.line, 0, `- ${key}: ${by}`);
	return lines.join("\n");
}

/**
 * The suspects of a correction: the records that depend on one of the old records (also through another record), the
 * records that repeat its value for the same entity and quantity, and the "State today" lines that name it. A record
 * that is superseded or withdrawn itself, and a record of except, is not a suspect.
 */
export function suspectsOf(ledger: Ledger, oldIds: string[], except: string[] = []): LedgerSuspect[] {
	const out: LedgerSuspect[] = [];
	const live = (r: LedgerRecord) => r.standing !== "superseded" && r.standing !== "withdrawn" && !except.includes(r.id) && !oldIds.includes(r.id);
	const via = new Map<string, string>(oldIds.map((id) => [id, id]));
	for (let changed = true; changed; ) {
		changed = false;
		for (const r of ledger.records) {
			if (via.has(r.id)) continue;
			const dep = r.depends_on.find((d) => via.has(d));
			if (dep === undefined) continue;
			via.set(r.id, oldIds.includes(dep) ? dep : `${dep}, which depends on ${via.get(dep)}`);
			changed = true;
		}
	}
	for (const r of ledger.records) {
		if (!live(r)) continue;
		if (via.has(r.id)) out.push({ id: r.id, why: `depends on ${via.get(r.id)}`, text: r.statement, ...r.source });
		for (const old of ledger.records.filter((o) => oldIds.includes(o.id))) {
			if (!via.has(r.id) && sameValue(r, old)) out.push({ id: r.id, why: `repeats the value ${old.value}${old.unit ? ` ${old.unit}` : ""} of ${old.id}`, text: r.statement, ...r.source });
		}
	}
	for (const s of ledger.pages.flatMap((p): StateLine[] => p.state)) {
		const named = s.ids.filter((id) => oldIds.includes(id));
		if (named.length) out.push({ id: null, why: `"State today" names ${named.join(", ")}`, text: s.text, file: s.file, line: s.line });
	}
	return out;
}

/** Every problem of the input that does not need the ledger, so that the author can fix them all at once. */
export function validateLedgerInput(input: LedgerInput): string[] {
	if (!input || typeof input !== "object" || Array.isArray(input)) return ["a record is an object with topic, type, statement, level, evidence, quote and by"];
	const errors: string[] = [];
	for (const k of Object.keys(input)) if (!INPUT_KEYS.includes(k)) errors.push(`${k}: unknown field; the fields are ${INPUT_KEYS.join(", ")}`);
	if (!text(input.topic) || !LEDGER_TOPIC.test(input.topic)) errors.push(`topic is ${JSON.stringify(input.topic)}: give the name of the topic page, small letters and digits that start with a letter (for example adc)`);
	if (input.type === "decision") errors.push("a decision is not added to a topic page: record it with simra decide (pi tool record_decision). The ledger reads simra/decisions.");
	else if (!(LEDGER_TYPES as string[]).includes(input.type)) errors.push(`type is ${JSON.stringify(input.type)}; the types are ${LEDGER_TYPES.filter((t) => t !== "decision").join(", ")}`);
	if (!text(input.statement)) errors.push("statement is required: one or two sentences that can be read alone, with the value and what it is a value of");
	for (const k of ["entity", "quantity", "unit", "conditions", "level", "evidence", "quote", "standing"] as const) if (input[k] !== undefined && !text(input[k])) errors.push(`${k} must be a text`);
	if (input.value !== undefined && typeof input.value !== "number" && !text(input.value)) errors.push("value must be a number");
	if (text(input.level) && !(LEDGER_LEVELS as string[]).includes(input.level)) errors.push(`level is "${input.level}"; the levels are ${LEDGER_LEVELS.join(", ")}`);
	if (!text(input.by) || !/^(owner|agent \S.*)$/.test(oneLine(input.by))) errors.push(`by is ${JSON.stringify(input.by)}: give "owner", or "agent <model id>"`);
	if (input.standing !== undefined && !["of-record", "candidate", "open"].includes(input.standing)) errors.push(`standing is ${JSON.stringify(input.standing)}: a new record is of-record, candidate or open (an open question). The standings superseded and withdrawn are set by a later record.`);
	for (const k of ["supersedes", "withdraws"] as const) for (const id of list(input[k])) if (!LEDGER_ID.test(id)) errors.push(`${k} names ${JSON.stringify(id)}, which is not a record id (for example ADC-014)`);
	const both = list(input.supersedes).filter((id) => list(input.withdraws).includes(id));
	if (both.length) errors.push(`${both.join(", ")} is in supersedes and in withdraws: a record replaces an old record or withdraws it`);
	if (text(input.quote) && quoteLength(input.quote) < QUOTE_MIN) errors.push(`the quote ${JSON.stringify(oneLine(input.quote))} is too short: give at least ${QUOTE_MIN} characters of the evidence file, word for word`);
	return errors;
}

/**
 * Check the input and append the record to its topic page. It throws on an invalid input, on evidence that is not a
 * file of the design root, on a quote that is not in the file, and on a link to a record that is not there or that no
 * longer holds. Nothing is written then.
 */
export function addRecord(root: string, input: LedgerInput, now = new Date()): LedgerAdded {
	const fail = (errors: string[]): never => {
		throw new Error(`ledger add: nothing was written.\n- ${errors.join("\n- ")}`);
	};
	const errors = validateLedgerInput(input);
	if (errors.length) fail(errors);
	const topic = input.topic;
	const file = topicFile(topic);
	mkdirSync(topicsDir(root), { recursive: true });
	return withLock(join(ledgerDir(root), "ledger"), (held) => {
		const before = readLedger(root);
		const pageText = existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : newPageText(topic);
		// The next number: after every id of the page (also of a block with a problem) and of the index. An id is never used again.
		const used = [...parsePage(pageText, file).blocks.map((b) => b.id), ...(readIndex(root)?.records.map((r) => r.id) ?? [])].filter((id) => idTopic(id) === topic);
		const id = formatId(topic, Math.max(0, ...used.map(idNumber)) + 1);

		// The evidence: a file of the design root that has the quote.
		let evidence: string | undefined;
		let hash: string | undefined;
		if (input.evidence !== undefined) {
			evidence = evidencePath(root, input.evidence.trim());
			const state = evidenceState(root, { path: evidence, quote: input.quote ?? "" });
			if (state.file === "outside") errors.push(`the evidence ${input.evidence} is not in the design root`);
			else if (state.file !== "ok") errors.push(`the evidence ${input.evidence} is not a file of the design root that can be read (and not the id of an experiment with a result, or of a check). Evidence that is not there is not evidence.`);
			else if (text(input.quote) && !state.quote) errors.push(`the quote is not in ${evidence} word for word: ${JSON.stringify(oneLine(input.quote))}. Copy a short text from the file.`);
			else hash = `sha256:${state.sha256}`;
		}

		// The links: a record that is named must be there, and it must hold.
		const byId = new Map(before.records.map((r) => [r.id, r]));
		const olds: [string, "superseded" | "withdrawn"][] = [...list(input.supersedes).map((x): [string, "superseded"] => [x, "superseded"]), ...list(input.withdraws).map((x): [string, "withdrawn"] => [x, "withdrawn"])];
		for (const [old, standing] of olds) {
			const r = byId.get(old);
			const verb = standing === "superseded" ? "supersedes" : "withdraws";
			if (!r) errors.push(`${verb} names ${old}, and the ledger has no such record${before.malformed.includes(old) ? " (its block is malformed: simra ledger check)" : ""}`);
			else if (r.standing === "superseded") errors.push(`${old} is superseded by ${r.superseded_by.join(", ")}: name the record that holds now`);
			else if (r.standing === "withdrawn") errors.push(`${old} is withdrawn by ${r.withdrawn_by.join(", ")}: a withdrawn record is not replaced again`);
		}
		const depends = list(input.depends_on);
		const decisions = depends.some((d) => DECISION_ID.test(d)) ? readDecisions(root).decisions : [];
		for (const d of depends) {
			if (LEDGER_ID.test(d)) {
				const r = byId.get(d);
				if (!r) errors.push(`depends_on names ${d}, and the ledger has no such record${before.malformed.includes(d) ? " (its block is malformed: simra ledger check)" : ""}`);
				else if (r.standing === "superseded" || r.standing === "withdrawn") errors.push(`depends_on names ${d}, which is ${r.standing} (by ${[...r.superseded_by, ...r.withdrawn_by].join(", ")}): a new record cannot depend on it`);
			} else if (DECISION_ID.test(d)) {
				const dec = decisions.find((x) => x.id === d);
				if (!dec) errors.push(`depends_on names the decision ${d}, and simra/decisions has no readable record of it`);
				else if (dec.status === "reversed") errors.push(`depends_on names the decision ${d}, which the owner reversed: a new record cannot depend on it`);
			}
		}

		const type = input.type;
		const fields: Partial<Record<LedgerField, string>> = {
			type,
			statement: oneLine(input.statement),
			entity: input.entity && oneLine(input.entity),
			quantity: input.quantity && oneLine(input.quantity),
			value: input.value === undefined ? undefined : String(input.value).trim(),
			unit: input.unit && oneLine(input.unit),
			conditions: input.conditions && oneLine(input.conditions),
			level: input.level,
			evidence,
			"evidence-hash": hash,
			quote: input.quote === undefined ? undefined : `"${oneLine(input.quote)}"`,
			standing: input.standing ?? (type === "open-question" ? "open" : "candidate"),
			supersedes: list(input.supersedes).join(", "),
			withdraws: list(input.withdraws).join(", "),
			"depends-on": depends.join(", "),
			by: oneLine(input.by),
			date: now.toISOString().slice(0, 10),
		};
		// The block is read back with the reader: the rules of a block are in one place (recordOfBlock).
		const texts = new Map<string, string>([[file, `${pageText.replace(/\n*$/, "\n")}\n${blockText(id, fields)}`]]);
		const block = parsePage(texts.get(file) as string, file).blocks.find((b) => b.id === id);
		const read = block ? recordOfBlock(block, topic, file) : { record: null, problems: [{ line: 0, text: "the block cannot be read back" }] };
		for (const p of read.problems) errors.push(p.text);
		if (errors.length) fail([...new Set(errors)]);

		for (const [old, standing] of olds) {
			const oldFile = (byId.get(old) as LedgerRecord).source.file;
			texts.set(oldFile, setStanding(texts.get(oldFile) ?? readFileSync(join(root, oldFile), "utf8"), oldFile, old, standing, id));
		}
		const after = readLedger(root, texts);
		const record = after.records.find((r) => r.id === id);
		if (!record) fail(after.problems.filter((p) => p.id === id).map((p) => p.text));
		// The ledger as it will be is checked: a record that would be a finding at once is not written.
		const items = checkLedger(root, after, { index: false }).findings.filter((f) => f.ids.includes(id));
		const stops = items.filter((f) => f.severity === "finding");
		if (stops.length) fail(stops.map((f) => `${f.text}${f.kind === "two-of-record" ? ` Name the old record in supersedes, or add ${id} as a candidate.` : ""}`));
		held();
		for (const [f, t] of texts) writeTextAtomic(join(root, f), t);
		writeTextAtomic(indexPath(root), indexText(after));
		const oldIds = olds.map(([old]) => old);
		return { record: record as LedgerRecord, superseded: list(input.supersedes), withdrawn: list(input.withdraws), suspects: suspectsOf(after, oldIds, [id]), notes: items, ledger: after };
	});
}

const cut = (s: string, max = 140) => (s.length > max ? `${s.slice(0, max - 3)}...` : s);

/** What the author of a record reads after the write: the record, the records that it replaced, and the suspects. */
export function formatAdded(a: LedgerAdded): string {
	const r = a.record;
	const lines = [`ledger: ${r.id} written to ${r.source.file}:${r.source.line} (${r.type}, ${r.standing}${r.level ? `, ${r.level}` : ""}, by ${r.by})`];
	lines.push(`  statement: ${r.statement}`);
	if (r.value !== null) lines.push(`  value: ${valueText(r)}`);
	lines.push(r.evidence ? `  evidence: ${r.evidence.path} sha256:${r.evidence.sha256?.slice(0, 12)}; the quote is in the file` : "  evidence: none (an open question)");
	if (r.assumes.length) lines.push(`  named assumptions (not checked): ${r.assumes.join("; ")}`);
	for (const id of a.superseded) lines.push(`${id} is now superseded by ${r.id}.`);
	for (const id of a.withdrawn) lines.push(`${id} is now withdrawn by ${r.id}.`);
	if (a.superseded.length || a.withdrawn.length) {
		lines.push(a.suspects.length ? `SUSPECT: ${a.suspects.length} item${a.suspects.length === 1 ? "" : "s"} rest on what no longer holds. Judge each again: correct it with a new record, or change the line.` : "SUSPECT: none. No record depends on the old record or repeats its value, and no \"State today\" line names it.");
		for (const s of a.suspects) lines.push(`  ${s.id ?? `${s.file}:${s.line}`} ${s.why}: ${cut(s.text)}`);
	}
	for (const n of a.notes) lines.push(`${n.severity === "note" ? "NOTE" : "NOT RUN"} ${n.kind}: ${n.text}`);
	if (r.standing === "candidate") lines.push("candidate: the record is not the record of the project. A record with the standing of-record replaces it when the project adopts it.");
	if (a.ledger.problems.length) lines.push(`the ledger has ${a.ledger.problems.length} problem${a.ledger.problems.length === 1 ? "" : "s"} in other blocks: simra ledger check`);
	return lines.join("\n");
}

/** What addRecords did with a list of records. */
export interface LedgerAddedList {
	/** The records that were written, in the order of the list. */
	added: LedgerAdded[];
	/** The first entry that was refused (1 is the first entry of the list) and why. null: every entry was written. */
	refused: { entry: number; message: string } | null;
	/** The number of entries after the refused entry. They were not tried. */
	not_tried: number;
	/** The number of entries of the list. */
	entries: number;
}

const LINK_FIELDS = ["supersedes", "withdraws", "depends_on"] as const;

/**
 * Add the records of a list, in the order of the list. In supersedes, withdraws and depends_on, "#<n>" is the record of
 * entry n of the same list (n is 1 for the first entry; only an earlier entry). The list stops at the first entry that
 * is refused: the entries before it are written, the entries after it are not tried. It does not throw for a refusal.
 */
export function addRecords(root: string, inputs: LedgerInput[], now = new Date()): LedgerAddedList {
	const out: LedgerAddedList = { added: [], refused: null, not_tried: 0, entries: inputs.length };
	for (const [i, raw] of inputs.entries()) {
		const input = { ...raw };
		const wrong: string[] = [];
		for (const field of LINK_FIELDS) {
			if (input[field] === undefined) continue;
			input[field] = list(input[field]).map((entry) => {
				const m = /^#(\d+)$/.exec(entry);
				if (!m) return entry;
				const n = Number(m[1]);
				if (n < 1 || n > i) wrong.push(`${field}: "${entry}" is not an earlier entry of this list (this is entry ${i + 1})`);
				return out.added[n - 1]?.record.id ?? entry;
			});
		}
		try {
			if (wrong.length) throw new Error(`ledger add: nothing was written.\n- ${wrong.join("\n- ")}`);
			out.added.push(addRecord(root, input, now));
		} catch (e) {
			out.refused = { entry: i + 1, message: (e as Error).message };
			out.not_tried = inputs.length - i - 1;
			break;
		}
	}
	return out;
}

/** The lines of formatAdded that a list leaves out for each record: the list gives the first line and what changed. */
const DETAIL = /^( {2}(statement|value|evidence): |candidate: the record is not the record of the project|the ledger has \d+ problems? in other blocks)/;

/** What the author of a list reads: one record gives the text of formatAdded; a list gives a line for each record. */
export function formatAddedList(l: LedgerAddedList): string {
	if (l.entries === 1 && l.added.length === 1) return formatAdded(l.added[0]);
	const lines: string[] = [];
	for (const a of l.added) lines.push(...formatAdded(a).split("\n").filter((line) => !DETAIL.test(line)));
	const candidates = l.added.filter((a) => a.record.standing === "candidate").map((a) => a.record.id);
	if (candidates.length) lines.push(`candidate (${candidates.join(", ")}): not the record of the project. A record with the standing of-record replaces a candidate when the project adopts it.`);
	const problems = l.added.at(-1)?.ledger.problems.length ?? 0;
	if (problems) lines.push(`the ledger has ${problems} problem${problems === 1 ? "" : "s"} in other blocks: simra ledger check`);
	if (l.refused) {
		const k = l.refused.entry;
		const range = (from: number, to: number) => (from === to ? `entry ${from}` : `entries ${from} to ${to}`);
		const written = k > 1 ? `${range(1, k - 1)} ${k === 2 ? "is" : "are"} written` : "no entry is written";
		const rest = l.not_tried ? `; ${range(k + 1, l.entries)} ${l.not_tried === 1 ? "was" : "were"} not tried` : "";
		if (l.entries > 1) lines.push(`ledger add: entry ${k} of ${l.entries} was refused: ${written}${rest}. Give ${range(k, l.entries)} again (with ids, not "#<n>", for the records that are written).`);
		lines.push(l.entries > 1 ? l.refused.message.replace(/^ledger add: nothing was written\./, `entry ${k}:`) : l.refused.message);
	}
	return lines.join("\n");
}
