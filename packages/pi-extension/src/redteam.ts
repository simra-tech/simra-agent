// The red-team step on a reference model, for a session (the logic is in the kernel: vectors.ts, vectorclaim.ts).
//   tool vectors        the vector records of a block with their status, and the count for each clause
//   tool claim_vector   run a claim of the attacker: the claim file is the pass rule, the reference runs on its vector,
//                       the kernel writes the vector record
//   command /attack     the user gives the attacker protocol to the session: /attack <block dir>
// The session has no tool that rules on a difference or adopts a reference: the judge and the author are other parties.

import { relative, resolve } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { attackerProtocol, blockPath, claimVector, clauseTable, findRoot, formatClaim, formatVectors, loadClauses, readVectors } from "@simra-tech/kernel";

export const ATTACK_TYPE = "simra-attack";

export function registerRedTeam(pi: ExtensionAPI, registerTool: ExtensionAPI["registerTool"], noteHint: (text: string) => string): void {
	registerTool({
		name: "vectors",
		label: "Vectors",
		description: [
			"List the vector records of a block (<block>/vectors/<id>.json) with their status: proven (a fault of the reference,",
			"with a recorded run and a ruling), difference open (the reference gave another output; no ruling yet), waiting for owner",
			"(the clause has two readings) or not proven (the reference gave the expected output). With a clause list",
			"(<block>/clauses.json), the table gives for each normative clause the count of vectors that ran, or \"not run\".",
			"A clause without a vector is not checked: say \"not run\" for it in a report, not \"no fault\".",
		].join("\n"),
		promptSnippet: "list the vectors of record of a block and the count of vectors for each clause",
		parameters: Type.Object({
			block: Type.String({ description: "The block directory, relative to the design root" }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const root = findRoot(ctx.cwd) ?? ctx.cwd;
			const vectors = readVectors(root, blockPath(root, relative(root, resolve(ctx.cwd, params.block)) || "."));
			const clauses = loadClauses(root, vectors.block);
			const table = clauses ? clauseTable(clauses.list, vectors) : null;
			return {
				content: [{ type: "text", text: formatVectors(vectors, clauses) }],
				details: { block: vectors.block, vectors: vectors.entries.length, unreadable: vectors.unreadable.length, clauses_not_run: table ? table.rows.filter((r) => r.normative && r.vectors === 0).map((r) => r.clause) : null },
			};
		},
	});
	registerTool({
		name: "claim_vector",
		label: "Claim vector",
		description: [
			"Test the reference model of a block against one clause of its specification, with a vector. Write a claim file first",
			"(for example <block>/claims/<id>.json): {\"id\", \"block\", \"clause\", \"stimulus\", \"expected\", \"reading\"}. stimulus and",
			"expected have the form of the bench of the block (<block>/reference/bench.json). expected is the output that the clause",
			"gives; you work it out from the text of the clause before the run, not from an output of the reference or the netlist.",
			"The tool records the claim file with its hash as the pass rule, runs the reference on the vector, and writes the vector",
			"record <block>/vectors/<id>.json. Result: not proven (the reference gave the expected output), difference open (another",
			"output; the judge rules), proven (the claim is a known answer of the clause list), waiting for owner (give the two",
			"readings of an unclear clause in the field \"unclear\"), or NOT RUN with the reason (no record is written).",
			"Not a proof: an argument without a vector, a difference between the netlist and the reference, a vector outside the",
			"input domain of the bench, a property that no clause states. You cannot rule on a difference and you do not change the",
			"reference, the specification or a vector record.",
		].join("\n"),
		promptSnippet: "run a claim against the reference model: a vector with its expected output from a clause, recorded before the run",
		promptGuidelines: [
			"When you review or attack a reference model, give each finding as a vector: write the claim file with the expected output from the clause, then call claim_vector. Report a difference as a proven fault only when the status is proven; report difference open as a difference that waits for the ruling of the specification owner, with the vector, the experiment id and the two values.",
			"End a review of a reference model with the table of the tool vectors: for each normative clause the count of vectors, or \"not run\". A review that found nothing does not show that the reference is right.",
		],
		parameters: Type.Object({
			claim: Type.String({ description: "The claim file, relative to the design root" }),
			by: Type.Optional(Type.String({ description: "Your name as the attacker (default: attacker session). The author of the reference cannot attack it." })),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const root = findRoot(ctx.cwd) ?? ctx.cwd;
			const outcome = await claimVector({ root, claim: relative(root, resolve(ctx.cwd, params.claim)), by: params.by?.trim() || "attacker session", signal });
			return {
				content: [{ type: "text", text: formatClaim(outcome) }],
				details: { status: outcome.status, vector: outcome.vector?.id ?? null, file: outcome.file, experiment: outcome.experiment?.id ?? null, decision: outcome.decision?.id ?? null, reversed: outcome.reversal?.decision.id ?? null },
			};
		},
	});
	// The user gives the role of the attacker to the session: the model cannot call a command.
	pi.registerCommand("attack", {
		description: "Attack the reference model of a block: /attack <block dir>. The session gets the attacker protocol and starts.",
		handler: async (args, ctx) => {
			const root = findRoot(ctx.cwd) ?? ctx.cwd;
			try {
				if (!args.trim()) throw new Error("usage: /attack <block dir>");
				const block = blockPath(root, relative(root, resolve(ctx.cwd, args.trim())) || ".");
				const protocol = attackerProtocol(block);
				pi.sendMessage({ customType: ATTACK_TYPE, content: protocol + noteHint(protocol), display: true }, { triggerTurn: true });
			} catch (e) {
				ctx.ui.notify((e as Error).message, "error");
			}
		},
	});
}
