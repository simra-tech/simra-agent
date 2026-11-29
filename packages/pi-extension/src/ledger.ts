// The ledger tools of the extension: ledger_find, ledger_add and ledger_check. They call the kernel (ledger.ts,
// ledgeradd.ts, ledgerfind.ts, ledgercheck.ts, ledgerowner.ts), which works without pi.

import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { addRecords, checkLedger, findRecords, findRoot, formatAddedList, formatFound, formatLedgerCheck, type LedgerInput, writeOwnerPage } from "@simra-tech/kernel";

const TYPES = ["result", "rejection", "assumption", "open-question", "correction"];
const LEVELS = ["measured", "simulated", "arithmetic", "literature", "not run"];

export function registerLedger(registerTool: ExtensionAPI["registerTool"]): void {
	registerTool({
		name: "ledger_find",
		label: "Ledger find",
		description: [
			"Find records of the knowledge ledger of the design (simra/ledger/topics/<topic>.md): one record for each claim that a",
			"later reader may rely on, with its evidence, its level (measured, simulated, arithmetic, literature, not run) and its",
			"standing (of-record, candidate, superseded, withdrawn, open).",
			"query: words; a record matches when it has every word (id, statement, entity, quantity, value, conditions, level,",
			"standing, evidence path). Without a query: every record.",
			"For a superseded record that matches, the record that holds now comes first, and the old record is a line under it with",
			'the words "do not use". A note, a README or a report can still have the old number: the ledger says which record holds.',
			"The decisions of simra/decisions are searched too.",
		].join("\n"),
		promptSnippet: "find the records of the knowledge ledger: which number or claim holds now, with its level and id",
		promptGuidelines: [
			"When the design root has simra/ledger: before you use a number or a claim from a note, a README or a report, look it up with ledger_find. Use the record that holds (of-record, or else a candidate, named as a candidate) and give its id and its level. Do not use a record that is superseded or withdrawn. A simulated number is simulated, not measured.",
		],
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "Words, for example \"setup slack slow\" or an id (ADC-014). Default: every record." })),
			limit: Type.Optional(Type.Number({ description: "The number of groups in the answer (default 10)" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const root = findRoot(ctx.cwd) ?? ctx.cwd;
			const found = findRecords(root, (params.query ?? "").split(/\s+/).filter(Boolean));
			const limit = typeof params.limit === "number" && params.limit >= 1 ? Math.floor(params.limit) : undefined;
			return { content: [{ type: "text", text: formatFound(found, limit) }], details: { matched: found.matched, records: found.records, hits: found.hits.map((h) => h.record.id) } };
		},
	});

	registerTool({
		name: "ledger_add",
		label: "Ledger add",
		description: [
			"Add records to the knowledge ledger of the design: a result, a rejection (an option that was tried and not taken), an",
			"assumption, an open question, or a correction. One record for each claim that a later session may rely on.",
			"records is a list: give all records of a piece of work in one call. They are written in the order of the list. In",
			"supersedes, withdraws and depends_on, \"#<n>\" is the record of entry n of the same list (1 is the first entry; only an",
			"earlier entry). The list stops at the first entry that is refused: the result says which entries are written.",
			"The tool assigns the id (topic prefix and number), fills the date, who wrote it and the sha256 of the evidence file,",
			"checks that the quote is in the evidence file word for word, appends the block to simra/ledger/topics/<topic>.md and",
			"writes simra/ledger/index.jsonl and simra/ledger/OWNER.md. A record is never edited: to correct one, add a record with",
			"supersedes (the old record becomes superseded) or withdraws (a claim that no longer holds and has no successor). The",
			"result then lists the suspects: the records that depend on the old record or repeat its value. Judge each of them.",
			"level: measured (an instrument on a sample), simulated (a tool run), arithmetic (computed from other records), literature,",
			"not run. standing: candidate (default; a result of a study) or of-record (the record of the project). A second record",
			"of-record for the same entity, quantity and conditions is refused: supersede the old one, or add a candidate.",
			"A decision is not a ledger record: use record_decision. Its id can be named in depends_on.",
		].join("\n"),
		promptSnippet: "add a record (result, rejection, assumption, open question, correction) to the knowledge ledger, with evidence and level",
		promptGuidelines: [
			"When your work gives a result, rejects an option, makes an assumption or corrects an earlier claim, and a later session may rely on it, write it with ledger_add: one record per claim, all records of a piece of work in one call, each with the evidence file (a result record, a report, a log or a note of the design root) and a short quote from it. Record only what a run or a file supports; a check that did not run has the level \"not run\" and no value. Call ledger_check before you end.",
		],
		parameters: Type.Object({
			records: Type.Array(
				Type.Object({
					topic: Type.String({ description: "The topic page, small letters and digits (for example the block name: adc). Its ids are ADC-001, ADC-002, ..." }),
					type: Type.Union(TYPES.map((t) => Type.Literal(t)), { description: "result, rejection, assumption, open-question or correction (a correction names supersedes or withdraws)" }),
					statement: Type.String({ description: "One or two sentences that can be read alone, with the value and what it is a value of" }),
					entity: Type.Optional(Type.String({ description: "For a number: what the value belongs to (a block, a net, a cell)" })),
					quantity: Type.Optional(Type.String({ description: "For a number: the quantity, for example setup_ws or gain" })),
					value: Type.Optional(Type.Number({ description: "For a number: the value" })),
					unit: Type.Optional(Type.String()),
					conditions: Type.Optional(Type.String({ description: "For a number: the conditions as name=value pairs, for example \"corner=slow; wires=none; period=7.1ns\"" })),
					level: Type.Optional(Type.Union(LEVELS.map((l) => Type.Literal(l)), { description: "Required, except for an open question" })),
					evidence: Type.Optional(Type.String({ description: "A file of the design root, or the id of an experiment (its result.json) or of a check. Required, except for an open question." })),
					quote: Type.Optional(Type.String({ description: "A short text (6 characters or more) that is in the evidence file word for word, best with the value" })),
					standing: Type.Optional(Type.Union([Type.Literal("candidate"), Type.Literal("of-record"), Type.Literal("open")], { description: "Default: candidate (open for an open question)" })),
					supersedes: Type.Optional(Type.Array(Type.String(), { description: "The ids of the records that this record replaces" })),
					withdraws: Type.Optional(Type.Array(Type.String(), { description: "The ids of the records that no longer hold and have no successor" })),
					depends_on: Type.Optional(Type.Array(Type.String(), { description: "The ids of the records or decisions that must hold for this record, or a named assumption as text" })),
				}),
				{ minItems: 1, description: "The records, one for each claim, in the order in which they are written" },
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const root = findRoot(ctx.cwd) ?? ctx.cwd;
			// The agent cannot write a record as the owner: "by" is the model of the session.
			const by = `agent ${ctx.model?.id ?? "unknown-model"}`;
			const list = Array.isArray(params.records) ? params.records : [];
			if (!list.length) return { content: [{ type: "text", text: "ledger add: nothing was written.\n- records is a list with one record or more" }], details: { error: true } };
			const done = addRecords(root, list.map((r) => ({ ...(r as Omit<LedgerInput, "by">), by })));
			let page = "";
			const last = done.added.at(-1);
			if (last) {
				try {
					writeOwnerPage(root, last.ledger);
				} catch (e) {
					page = `\nsimra/ledger/OWNER.md was not written: ${(e as Error).message}`;
				}
			}
			const sum = (f: (a: (typeof done.added)[number]) => string[]) => done.added.flatMap(f);
			return {
				content: [{ type: "text", text: `${formatAddedList(done)}${page}` }],
				details: { ids: done.added.map((a) => a.record.id), superseded: sum((a) => a.superseded), withdrawn: sum((a) => a.withdrawn), suspects: done.added.reduce((n, a) => n + a.suspects.length, 0), ...(done.refused ? { error: true, refused_entry: done.refused.entry, not_tried: done.not_tried } : {}) },
			};
		},
	});

	registerTool({
		name: "ledger_check",
		label: "Ledger check",
		description: [
			"Check the knowledge ledger of the design. Findings: a malformed block; a record without its evidence file or with a quote",
			"that is not in the file; a record that depends on a superseded or withdrawn record or repeats its value; a broken link;",
			"two records of-record for one value; a stronger level without new evidence; a class A decision that waits while a record",
			"rests on it; a \"State today\" line that names no record or a record that does not hold; a record that was removed or",
			"edited. A check that could not run is NOT RUN, and the status is then INCOMPLETE, not PASS. The tool reads; it changes nothing.",
		].join("\n"),
		promptSnippet: "check the knowledge ledger: evidence, quotes, records that rest on what no longer holds",
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			const check = checkLedger(findRoot(ctx.cwd) ?? ctx.cwd);
			return { content: [{ type: "text", text: formatLedgerCheck(check) }], details: { status: check.status, counts: check.counts } };
		},
	});
}
