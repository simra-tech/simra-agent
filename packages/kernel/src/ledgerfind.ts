// Find records of the knowledge ledger (see ledger.ts) by words. A record matches when each word is in its id, type,
// statement, entity, quantity, value, unit, conditions, level, standing or evidence path. The answer is grouped by the
// record that holds now: for a superseded record that matches, the current successor comes first, and the old record
// is a line under it with the words "do not use". The decisions of simra/decisions are searched too.

import { currentStatement, type DecisionRecord, formatCited, readDecisions } from "./decisions.ts";
import { type Ledger, type LedgerRecord, readLedger } from "./ledger.ts";
import { valueText } from "./ledgeradd.ts";

/** One record that holds now (or that nothing replaces), with the old records that matched and that it replaces. */
export interface LedgerHit {
	record: LedgerRecord;
	/** true when the record itself has the words; false when only a record that it replaces has them. */
	matched: boolean;
	/** The superseded records that matched and that this record replaces, also through other records. */
	replaces: LedgerRecord[];
}

export interface LedgerFound {
	words: string[];
	/** false: the design root has no ledger. */
	exists: boolean;
	hits: LedgerHit[];
	/** The decisions that match. */
	decisions: DecisionRecord[];
	/** The number of records that have the words. */
	matched: number;
	/** The number of records of the ledger. */
	records: number;
	/** The number of blocks that the reader does not accept: they are not searched. */
	malformed: number;
}

const has = (text: string, words: string[]): boolean => words.every((w) => text.includes(w));

const recordText = (r: LedgerRecord): string => [r.id, r.topic, r.type, r.statement, r.entity, r.quantity, r.value, r.unit, r.conditions, r.level, r.standing, r.evidence?.path, r.by, r.date].filter((x) => x !== null && x !== undefined).join(" ").toLowerCase();

/** The records that hold in the place of a superseded record: the ends of its "superseded-by" links. */
export function successors(ledger: Ledger, record: LedgerRecord): LedgerRecord[] {
	const byId = new Map(ledger.records.map((r) => [r.id, r]));
	const out: LedgerRecord[] = [];
	const seen = new Set<string>([record.id]);
	const walk = (r: LedgerRecord) => {
		for (const id of r.superseded_by) {
			const next = byId.get(id);
			if (!next || seen.has(id)) continue;
			seen.add(id);
			if (next.standing === "superseded") walk(next);
			else out.push(next);
		}
	};
	if (record.standing === "superseded") walk(record);
	return out;
}

const RANK: Record<string, number> = { "of-record": 0, candidate: 1, open: 2, superseded: 3, withdrawn: 4 };

/** The records and decisions that have every word (capital and small letters are the same). No word: every record. */
export function findRecords(root: string, words: string[], ledger: Ledger = readLedger(root)): LedgerFound {
	const want = words.map((w) => w.toLowerCase().trim()).filter(Boolean);
	const hits = new Map<string, LedgerHit>();
	const hit = (r: LedgerRecord): LedgerHit => {
		if (!hits.has(r.id)) hits.set(r.id, { record: r, matched: false, replaces: [] });
		return hits.get(r.id) as LedgerHit;
	};
	const matches = ledger.records.filter((r) => has(recordText(r), want));
	for (const r of matches) {
		const now = successors(ledger, r);
		// A superseded record without a successor that can be read is a hit of its own: the check names the broken link.
		if (!now.length) hit(r).matched = true;
		for (const n of now) hit(n).replaces.push(r);
	}
	const decisions = readDecisions(root).decisions.filter((d) => want.length > 0 && has(`decision ${d.id} class ${d.class} ${d.status} ${currentStatement(d)}`.toLowerCase(), want));
	return {
		words: want,
		exists: ledger.exists,
		hits: [...hits.values()].sort((a, b) => RANK[a.record.standing] - RANK[b.record.standing] || b.record.date.localeCompare(a.record.date) || a.record.id.localeCompare(b.record.id)),
		decisions,
		matched: matches.length,
		records: ledger.records.length,
		malformed: ledger.malformed.length,
	};
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 3)}...` : s);

/** The lines of one hit: the record that holds, its value and evidence, and the old records that it replaces. */
function hitLines(h: LedgerHit): string[] {
	const r = h.record;
	const out: string[] = [];
	const standing = r.standing === "withdrawn" ? `WITHDRAWN by ${r.withdrawn_by.join(", ")} (do not use)` : r.standing === "superseded" ? `SUPERSEDED by ${r.superseded_by.join(", ")} (do not use)` : r.standing;
	out.push(`${r.id} ${standing}${r.level ? `, ${r.level}` : ""}, ${r.type}: ${cut(r.statement, 220)}`);
	const value = valueText(r);
	const parts = [value ? `value: ${value}` : "", r.evidence ? `evidence: ${r.evidence.path}` : "", `${r.by}, ${r.date}`, r.depends_on.length ? `depends on ${r.depends_on.join(", ")}` : ""].filter(Boolean);
	out.push(`  ${parts.join("; ")}`);
	for (const old of h.replaces) out.push(`  replaces ${old.id} (superseded, do not use): ${valueText(old) || cut(old.statement, 120)}`);
	return out;
}

/** The answer as text: one group for each record that holds, at most limit groups, then the decisions. */
export function formatFound(f: LedgerFound, limit = 10): string {
	const what = f.words.length ? `"${f.words.join(" ")}"` : "all records";
	if (!f.exists && !f.decisions.length) return `ledger find ${what}: the design root has no ledger (simra/ledger/topics). The first record makes it: simra ledger add`;
	const lines = [`ledger find ${what}: ${f.matched} of ${f.records} record${f.records === 1 ? "" : "s"} match${f.matched === 1 ? "es" : ""}${f.decisions.length ? `, and ${f.decisions.length} decision${f.decisions.length === 1 ? "" : "s"}` : ""}`];
	for (const h of f.hits.slice(0, limit)) lines.push(...hitLines(h));
	if (f.hits.length > limit) lines.push(`... ${f.hits.length - limit} more: give more words, or --limit ${f.hits.length}`);
	for (const d of f.decisions.slice(0, limit)) lines.push(formatCited(d));
	if (f.decisions.length > limit) lines.push(`... ${f.decisions.length - limit} more decisions (simra decision list)`);
	if (f.malformed) lines.push(`${f.malformed} malformed block${f.malformed === 1 ? " is" : "s are"} not searched: simra ledger check`);
	return lines.join("\n");
}
