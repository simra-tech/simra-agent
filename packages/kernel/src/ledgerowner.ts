// The owner page of the knowledge ledger: simra/ledger/OWNER.md, generated from the topic pages, the decision records
// and the check. Four parts, the items that need the owner first:
//   Needs your say          the class A decisions that wait, and the open questions
//   Decided without you     the class B and C decisions without an answer, and the records that an agent set of-record
//   Changed                 the records that were superseded or withdrawn, the old value and the new value side by side
//   Open findings           the findings and the "not run" items of the check (ledgercheck.ts)
// The decision lists come from the owner digest (digest.ts), over the whole time of the design. The page has no
// time of its own: the same records give the same page. A list is cut after a few entries; its count is never cut.

import { join } from "node:path";
import { currentStatement, shortId } from "./decisions.ts";
import { buildDigest, type DigestDecision } from "./digest.ts";
import { type Ledger, ledgerDir, type LedgerRecord, readLedger, valueText, writeTextAtomic } from "./ledger.ts";
import { checkLedger, formatLedgerCheck, type LedgerCheck } from "./ledgercheck.ts";

export const ownerPagePath = (root: string): string => join(ledgerDir(root), "OWNER.md");

const cut = (text: string, max = 160) => {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};
const day = (iso: string) => iso.slice(0, 10);

function some<T>(list: T[], max: number, line: (x: T) => string[], more: string): string[] {
	const out = list.slice(0, max).flatMap(line);
	if (list.length > max) out.push(`- ... ${list.length - max} more (${more})`);
	return out;
}

/** `3.057 ns (simulated)`, or the statement of a record without a value. */
const short = (r: LedgerRecord): string => (r.value === null ? `"${cut(r.statement, 110)}"` : `${r.value}${r.unit ? ` ${r.unit}` : ""} (${r.level ?? "no level"}, ${r.standing})`);

export interface OwnerPage {
	text: string;
	check: LedgerCheck;
	waiting: number;
	questions: number;
}

/** The owner page as Markdown, with the check that its last part shows. max: the entries of a list before it is cut. */
export function buildOwnerPage(root: string, ledger: Ledger = readLedger(root), max = 10): OwnerPage {
	const digest = buildDigest(root, new Date(0));
	const check = checkLedger(root, ledger);
	const byId = new Map(ledger.records.map((r) => [r.id, r]));
	const lines = ["# Owner page", "", "Generated from `simra/ledger/topics`, `simra/decisions` and the ledger check (`simra ledger owner`). Do not edit it.", ""];

	const questions = ledger.records.filter((r) => r.type === "open-question" && r.standing === "open");
	lines.push("## Needs your say", "", `Class A decisions that wait for you: ${digest.waiting.length}`, "");
	lines.push(
		...some(
			digest.waiting,
			max,
			({ decision: d, dependents }: DigestDecision) => [
				`- A ${shortId(d.id)} since ${day(d.created_at)}: ${cut(d.statement)}`,
				`  - not taken: ${cut(d.alternative ?? "-")}`,
				`  - reverse: ${cut(d.reverse ?? "-")}`,
				`  - evidence: ${d.evidence.length ? cut(d.evidence.map((e) => e.path).join(", ")) : "none"}; results that rest on it: ${dependents}`,
				`  - answer: \`simra decision answer ${shortId(d.id)} confirmed|changed|reversed --by <name>\``,
			],
			"simra decision list --class A --status waiting",
		),
	);
	for (const file of digest.unreadable) lines.push(`- DECISION RECORD NOT READ: ${file} cannot be read. It can be a decision that waits.`);
	lines.push("", `Open questions: ${questions.length}`, "");
	lines.push(...some(questions, max, (r) => [`- ${r.id} (${r.by}, ${r.date}): ${cut(r.statement, 220)}`], "simra ledger find open-question open"));

	const adopted = digest.listed.filter((x) => x.decision.answers.length === 0);
	const agentRecords = ledger.records.filter((r) => r.standing === "of-record" && r.by.startsWith("agent")).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
	lines.push("", "## Decided without you", "", `Class B decisions without your answer: ${adopted.length} (the work continued)`, "");
	lines.push(...some(adopted, max, ({ decision: d, dependents }: DigestDecision) => [`- B ${shortId(d.id)} ${day(d.created_at)}: ${cut(currentStatement(d))}`, `  - reverse: ${cut(d.reverse ?? "-")}; results that rest on it: ${dependents}`], "simra decision list --class B"));
	lines.push("", `Class C decisions: ${digest.logged} logged${digest.logged_answered.length ? `, ${digest.logged_answered.length} with your answer` : ""}`);
	lines.push("", `Records that an agent set of-record: ${agentRecords.length}`, "");
	lines.push(...some(agentRecords, max, (r) => [`- ${r.id} (${r.by}, ${r.date}, ${r.level ?? "no level"}): ${cut(valueText(r) || r.statement, 200)}`], "simra ledger find of-record agent"));

	const superseded = ledger.records.filter((r) => r.standing === "superseded").sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
	const withdrawn = ledger.records.filter((r) => r.standing === "withdrawn").sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
	lines.push("", "## Changed", "", `Superseded records: ${superseded.length}`, "");
	lines.push(
		...some(
			superseded,
			max,
			(old) =>
				old.superseded_by.map((id) => {
					const now = byId.get(id);
					if (!now) return `- ${old.id} -> ${id} (no readable record): was ${short(old)}`;
					const what = old.value !== null ? `${old.entity} ${old.quantity}${old.conditions ? ` @ ${old.conditions}` : ""}: ` : "";
					return `- ${old.id} -> ${now.id} (${now.by}, ${now.date}): ${what}was ${short(old)}, now ${short(now)}`;
				}),
			"simra ledger find superseded",
		),
	);
	lines.push("", `Withdrawn records: ${withdrawn.length}`, "");
	lines.push(
		...some(
			withdrawn,
			max,
			(old) =>
				old.withdrawn_by.map((id) => {
					const now = byId.get(id);
					return `- ${old.id} withdrawn by ${id}${now ? ` (${now.by}, ${now.date})` : " (no readable record)"}: was ${short(old)}${now ? `; reason: "${cut(now.statement, 140)}"` : ""}`;
				}),
			"simra ledger find withdrawn",
		),
	);

	const open = check.findings.filter((f) => f.severity !== "note");
	const text = formatLedgerCheck({ ...check, findings: open }).split("\n");
	lines.push("", "## Open findings of the check", "", text[0], "");
	lines.push(...some(text.slice(1), 2 * max, (l) => [`- ${l}`], "simra ledger check"));
	if (check.counts.note) lines.push("", `Notes: ${check.counts.note} (simra ledger check)`);
	return { text: `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`, check, waiting: digest.waiting.length, questions: questions.length };
}

/** Write simra/ledger/OWNER.md. It throws when the design root has no ledger. */
export function writeOwnerPage(root: string, ledger: Ledger = readLedger(root)): OwnerPage {
	if (!ledger.exists) throw new Error("ledger: the design root has no simra/ledger/topics. The first record makes it: simra ledger add");
	const page = buildOwnerPage(root, ledger);
	writeTextAtomic(ownerPagePath(root), page.text);
	return page;
}
