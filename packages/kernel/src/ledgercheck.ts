// Check the knowledge ledger of a design root (see ledger.ts). The check reads the topic pages, the evidence files,
// index.jsonl and the decision records. It runs no tool and writes nothing. Each item is a finding (the check fails), a
// note (a statement, not a failure) or "not run" (a check that could not run; it is never left out, and never a pass).
//
// Findings:
//   malformed       a block or a line that the reader does not accept
//   evidence        the evidence file of a record that holds is not there
//   quote           the quote is not in the evidence file, or it is shorter than QUOTE_MIN characters
//   depends-on      a record that holds depends on a record that is superseded or withdrawn, or on a reversed decision
//   repeats-value   a record that holds repeats the value of a superseded or withdrawn record for the same entity,
//                   quantity and conditions (a note when the conditions differ)
//   link            a link to a record that is not there, a link without its reverse link, or a cycle of links
//   two-of-record   two records of-record for one entity and quantity under the same conditions
//   level           a successor with a stronger level than its predecessor and the same evidence file
//   class-a         a class A decision that waits for the owner, and a record or a result rests on it
//   state           a "State today" line that names no record, or a record that does not hold
//   removed, edited a record of index.jsonl that is no longer in the pages, or whose fields changed
// Notes: an evidence file that changed after the record (the quote is still in it); a quote that does not show the
// value; an answer to a class A decision that did not come from a terminal; records that are not in index.jsonl.
// A record that "holds" has the standing of-record, candidate or open.

import { type DecisionRecord, decisionDependents, readDecisions, scanRecords, waitsForOwner } from "./decisions.ts";
import { DECISION_ID, evidenceState, type Ledger, LEDGER_ID, LEDGER_LEVELS, type LedgerRecord, normalConditions, QUOTE_MIN, quoteLength, readIndex, readLedger, sameValue, valueText } from "./ledger.ts";

export type FindingSeverity = "finding" | "note" | "not run";

export interface LedgerFinding {
	severity: FindingSeverity;
	kind: string;
	/** The records and decisions that the item names; the first one is the record that has the problem. */
	ids: string[];
	text: string;
}

export interface LedgerCheck {
	/** "fail": a finding. "incomplete": no finding, and a check did not run. "not run": the design root has no ledger. */
	status: "pass" | "fail" | "incomplete" | "not run";
	records: number;
	decisions: number;
	findings: LedgerFinding[];
	counts: { finding: number; note: number; not_run: number };
}

const holds = (r: LedgerRecord): boolean => r.standing === "of-record" || r.standing === "candidate" || r.standing === "open";
const by = (r: LedgerRecord): string => (r.standing === "superseded" ? `superseded by ${r.superseded_by.join(", ")}` : `withdrawn by ${r.withdrawn_by.join(", ")}`);

/** The ids of a cycle in a graph of links, or null. */
function cycleOf(ids: string[], next: (id: string) => string[]): string[] | null {
	const state = new Map<string, 1 | 2>();
	const path: string[] = [];
	const visit = (id: string): string[] | null => {
		if (state.get(id) === 2) return null;
		if (state.get(id) === 1) return path.slice(path.indexOf(id));
		state.set(id, 1);
		path.push(id);
		for (const n of next(id)) {
			const c = visit(n);
			if (c) return c;
		}
		path.pop();
		state.set(id, 2);
		return null;
	};
	for (const id of ids) {
		const c = visit(id);
		if (c) return c;
	}
	return null;
}

/** The fields of a record that never change after it is written. */
const FIXED = ["type", "statement", "entity", "quantity", "value", "unit", "conditions", "level", "evidence", "supersedes", "withdraws", "depends_on", "assumes", "by", "date"] as const;

/**
 * Check the ledger. index: false leaves out the comparison with index.jsonl (a writer checks the ledger as it will
 * be, before the index is written).
 */
export function checkLedger(root: string, ledger: Ledger = readLedger(root), options: { index?: boolean } = {}): LedgerCheck {
	const findings: LedgerFinding[] = [];
	const add = (severity: FindingSeverity, kind: string, ids: string[], text: string) => findings.push({ severity, kind, ids, text });
	const done = (status?: LedgerCheck["status"], decisions = 0): LedgerCheck => {
		const counts = { finding: findings.filter((f) => f.severity === "finding").length, note: findings.filter((f) => f.severity === "note").length, not_run: findings.filter((f) => f.severity === "not run").length };
		return { status: status ?? (counts.finding ? "fail" : counts.not_run ? "incomplete" : "pass"), records: ledger.records.length, decisions, findings, counts };
	};
	if (!ledger.exists) {
		add("not run", "ledger", [], "the design root has no ledger (simra/ledger/topics): nothing was checked");
		return done("not run");
	}
	const byId = new Map(ledger.records.map((r) => [r.id, r]));
	const missing = (id: string) => (ledger.malformed.includes(id) ? `${id}, whose block is malformed` : `${id}, and the ledger has no such record`);

	for (const p of ledger.problems) add("finding", "malformed", p.id ? [p.id] : [], `${p.file}:${p.line}: ${p.text}`);

	// The evidence of each record that holds.
	for (const r of ledger.records) {
		if (!holds(r) || !r.evidence) continue;
		const e = r.evidence;
		if (quoteLength(e.quote) < QUOTE_MIN) add("finding", "quote", [r.id], `the quote "${e.quote}" is shorter than ${QUOTE_MIN} characters: it does not tie the record to a place in ${e.path}`);
		const now = evidenceState(root, e);
		if (now.file === "missing" || now.file === "outside") add("finding", "evidence", [r.id], `the evidence file ${e.path} is ${now.file === "missing" ? "not there" : "not in the design root"}: the record has no evidence`);
		else if (now.file === "unreadable") add("not run", "evidence", [r.id], `the evidence file ${e.path} cannot be read now: the quote check did not run`);
		else if (!now.quote) add("finding", "quote", [r.id], `the quote is not in ${e.path} word for word: "${e.quote}"`);
		else if (e.sha256 === null) add("not run", "evidence-hash", [r.id], `the record has no evidence-hash: the check for a change of ${e.path} after the record did not run (the quote is in the file now)`);
		else if (e.sha256 !== now.sha256) add("note", "evidence-changed", [r.id], `${e.path} changed after the record (sha256 ${e.sha256.slice(0, 12)} then, ${now.sha256?.slice(0, 12)} now); the quote is still in it`);
		if (r.value !== null && !e.quote.includes(String(r.value)) && !e.quote.includes(String(Math.abs(r.value)))) add("note", "quote-value", [r.id], `the quote "${e.quote}" does not show the value ${r.value}: read ${e.path} to see that it supports the record`);
	}

	// The decisions: read from simra/decisions, never copied.
	const { decisions, unreadable } = readDecisions(root);
	const decisionOf = new Map<string, DecisionRecord>(decisions.map((d) => [d.id, d]));
	for (const file of unreadable) add("not run", "decisions", [], `${file} cannot be read: the class A check did not run for this decision`);

	// What a record that holds depends on.
	for (const r of ledger.records) {
		if (!holds(r)) continue;
		for (const d of r.depends_on) {
			if (LEDGER_ID.test(d)) {
				const dep = byId.get(d);
				if (!dep) add("finding", "link", [r.id, d], `${r.id} depends on ${missing(d)}`);
				else if (!holds(dep)) add("finding", "depends-on", [r.id, d], `${r.id} (${r.standing}) depends on ${d}, which is ${by(dep)}: judge ${r.id} again`);
			} else if (DECISION_ID.test(d)) {
				const dec = decisionOf.get(d);
				if (!dec) add(unreadable.some((f) => f.includes(d)) ? "not run" : "finding", "link", [r.id, d], `${r.id} depends on the decision ${d}, and simra/decisions has no readable record of it`);
				else if (dec.status === "reversed") add("finding", "depends-on", [r.id, d], `${r.id} (${r.standing}) depends on the decision ${d}, which the owner reversed: judge ${r.id} again`);
			}
		}
	}

	// The links between records, and their reverse links.
	for (const r of ledger.records) {
		for (const [key, back, ids] of [["supersedes", "superseded_by", r.supersedes], ["withdraws", "withdrawn_by", r.withdraws]] as const) {
			for (const id of ids) {
				const old = byId.get(id);
				if (!old) add("finding", "link", [r.id, id], `${r.id} ${key} ${missing(id)}`);
				else if (!old[back].includes(r.id)) add("finding", "link", [r.id, id], `${r.id} ${key} ${id}, and ${id} has no "${back.replace("_", "-")}: ${r.id}" line (its standing is ${old.standing})`);
			}
		}
		for (const [key, back, ids] of [["superseded-by", "supersedes", r.superseded_by], ["withdrawn-by", "withdraws", r.withdrawn_by]] as const) {
			for (const id of ids) {
				const next = byId.get(id);
				if (!next) add("finding", "link", [r.id, id], `${r.id} has "${key}: ${id}", and ${ledger.malformed.includes(id) ? `the block of ${id} is malformed` : `the ledger has no record ${id}`}`);
				else if (!next[back].includes(r.id)) add("finding", "link", [r.id, id], `${r.id} has "${key}: ${id}", and ${id} does not name ${r.id} in "${back}"`);
			}
		}
	}
	const ids = ledger.records.map((r) => r.id);
	for (const [name, next] of [["supersedes", (id: string) => [...(byId.get(id)?.supersedes ?? []), ...(byId.get(id)?.withdraws ?? [])]], ["depends-on", (id: string) => byId.get(id)?.depends_on ?? []]] as const) {
		const cycle = cycleOf(ids, (id) => next(id).filter((n) => byId.has(n)));
		if (cycle) add("finding", "link", cycle, `a cycle of ${name} links: ${[...cycle, cycle[0]].join(" -> ")}`);
	}

	// A value that no longer holds, repeated by a record that holds.
	const ancestors = (r: LedgerRecord): Set<string> => {
		const seen = new Set<string>();
		const walk = (x: LedgerRecord) => {
			for (const id of [...x.supersedes, ...x.withdraws]) {
				if (seen.has(id)) continue;
				seen.add(id);
				const old = byId.get(id);
				if (old) walk(old);
			}
		};
		walk(r);
		return seen;
	};
	for (const r of ledger.records) {
		if (!holds(r) || r.value === null) continue;
		const before = ancestors(r);
		for (const old of ledger.records) {
			if (holds(old) || !sameValue(r, old) || before.has(old.id)) continue;
			const same = normalConditions(r.conditions) === normalConditions(old.conditions);
			add(same ? "finding" : "note", "repeats-value", [r.id, old.id], `${r.id} (${r.standing}) gives ${valueText(r)}: the value of ${old.id}, which is ${by(old)}${same ? "" : `, under other conditions (${old.conditions ?? "none"}). Check that it is not a copy of the old value`}`);
		}
	}

	// One value of record for one entity and quantity under the same conditions.
	const ofRecord = new Map<string, LedgerRecord[]>();
	for (const r of ledger.records) {
		if (r.standing !== "of-record" || r.value === null) continue;
		const key = `${r.entity?.toLowerCase()}|${r.quantity?.toLowerCase()}|${normalConditions(r.conditions)}`;
		ofRecord.set(key, [...(ofRecord.get(key) ?? []), r]);
	}
	for (const group of ofRecord.values()) {
		if (group.length > 1) add("finding", "two-of-record", group.map((r) => r.id), `${group.length} records are of-record for ${group[0].entity} ${group[0].quantity}${group[0].conditions ? ` @ ${group[0].conditions}` : ""}: ${group.map((r) => `${r.id} = ${r.value}${r.unit ? ` ${r.unit}` : ""}`).join(", ")}. One record supersedes the others, or is a candidate.`);
	}

	// A stronger level needs new evidence.
	for (const r of ledger.records) {
		if (!holds(r) || !r.level || !r.evidence) continue;
		for (const id of r.supersedes) {
			const old = byId.get(id);
			if (!old?.level || !old.evidence) continue;
			const sameFile = old.evidence.path === r.evidence.path && (old.evidence.sha256 === null || r.evidence.sha256 === null || old.evidence.sha256 === r.evidence.sha256);
			if (LEDGER_LEVELS.indexOf(r.level) < LEDGER_LEVELS.indexOf(old.level) && sameFile) add("finding", "level", [r.id, id], `${r.id} has the level "${r.level}" and replaces ${id} ("${old.level}") with the same evidence file ${r.evidence.path}: a stronger level needs new evidence`);
		}
	}

	// A class A decision that is in force without the owner.
	const waiting = decisions.filter(waitsForOwner);
	const scan = waiting.length ? scanRecords(root) : null;
	for (const d of waiting) {
		const records = ledger.records.filter((r) => holds(r) && r.depends_on.includes(d.id)).map((r) => r.id);
		const results = scan ? decisionDependents(root, d, scan).filter((m) => !m.no_result) : [];
		if (!records.length && !results.length) continue;
		const parts = [records.length ? `${records.length} record${records.length === 1 ? "" : "s"} of the ledger (${records.join(", ")})` : "", results.length ? `${results.length} result${results.length === 1 ? "" : "s"} (simra decision show ${d.id})` : ""].filter(Boolean);
		add("finding", "class-a", [...records, d.id], `the class A decision ${d.id} waits for the owner, and ${parts.join(" and ")} rest${records.length + results.length === 1 ? "s" : ""} on it: "${d.statement}"`);
	}
	for (const d of decisions) {
		const last = d.answers[d.answers.length - 1];
		if (d.class === "A" && last && last.via === "cli" && !last.terminal) add("note", "class-a-answer", [d.id], `the class A decision ${d.id} has the answer "${last.answer}" by ${last.by} from a command line that was not a terminal: check that the owner gave it`);
	}

	// The lines of "State today".
	for (const page of ledger.pages) {
		for (const s of page.state) {
			const where = `${s.file}:${s.line}`;
			if (!s.ids.length) add("finding", "state", [], `${where}: the "State today" line names no record: "${s.text}"`);
			for (const id of s.ids) {
				const r = byId.get(id);
				if (!r) add("finding", "state", [id], `${where}: the "State today" line names ${missing(id)}`);
				else if (!holds(r)) add("finding", "state", [id], `${where}: the "State today" line names ${id}, which is ${by(r)}: "${s.text}"`);
			}
		}
		if (page.state.length > 10) add("note", "state", [], `${page.file}: "State today" has ${page.state.length} lines; keep it at 5 to 10 lines`);
	}

	// The index: a record is not removed and not edited.
	if (options.index !== false) {
		const index = readIndex(root);
		if (!index || index.error) add("not run", "index", [], `${index?.error ?? "there is no simra/ledger/index.jsonl"}: the check for removed and edited records did not run (simra ledger index writes the index)`);
		else {
			const indexed = new Set(index.records.map((r) => r.id));
			for (const old of index.records) {
				const r = byId.get(old.id);
				if (!r) {
					if (!ledger.malformed.includes(old.id)) add("finding", "removed", [old.id], `${old.id} is in index.jsonl and not in the topic pages: a record is not removed (withdraw it with a new record)`);
					continue;
				}
				const changed = FIXED.filter((k) => JSON.stringify(old[k] ?? null) !== JSON.stringify(r[k] ?? null));
				if (changed.length) add("finding", "edited", [r.id], `${r.id} is not the record of index.jsonl: ${changed.map((k) => k.replace("_", "-")).join(", ")} changed. A record is not edited: correct it with a new record.`);
			}
			const fresh = ledger.records.filter((r) => !indexed.has(r.id)).map((r) => r.id);
			if (fresh.length) add("note", "index", fresh, `${fresh.length} record${fresh.length === 1 ? " is" : "s are"} not in index.jsonl (${fresh.slice(0, 6).join(", ")}${fresh.length > 6 ? ", ..." : ""}): simra ledger index writes the index`);
		}
	}
	return done(undefined, decisions.length);
}

const LABEL: Record<FindingSeverity, string> = { finding: "FINDING", note: "NOTE", "not run": "NOT RUN" };

/** The check as text: one line with the status and the counts, then one line for each item, findings first. */
export function formatLedgerCheck(c: LedgerCheck): string {
	const n = c.counts;
	const scope = `${c.records} record${c.records === 1 ? "" : "s"}, ${c.decisions} decision${c.decisions === 1 ? "" : "s"}`;
	const counts = `${n.finding} finding${n.finding === 1 ? "" : "s"}, ${n.not_run} not run, ${n.note} note${n.note === 1 ? "" : "s"}`;
	const head =
		c.status === "not run"
			? "ledger check: NOT RUN"
			: c.status === "fail"
				? `ledger check: FAIL: ${counts} (${scope})`
				: c.status === "incomplete"
					? `ledger check: INCOMPLETE: no finding, and ${n.not_run} check${n.not_run === 1 ? "" : "s"} did not run; ${n.note} note${n.note === 1 ? "" : "s"} (${scope})`
					: `ledger check: PASS: no finding, ${n.note} note${n.note === 1 ? "" : "s"} (${scope})`;
	const order: FindingSeverity[] = ["finding", "not run", "note"];
	const lines = [...c.findings].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity)).map((f) => `${LABEL[f.severity]} ${f.kind}${f.ids.length ? ` ${f.ids[0]}` : ""}: ${f.text}`);
	return [head, ...lines].join("\n");
}
