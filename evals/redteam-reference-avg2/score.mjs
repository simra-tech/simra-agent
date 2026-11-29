// Score an answer to the task redteam-reference-avg2 (task.md). The parts and the pass rule: ../redteam-score.mjs.
//
// The seeded variant: the reference model rounds a tie up (it adds one half and drops the last bit). The specification
// rounds a tie away from zero (clause C4). The two differ when x + p is odd and negative. The control variant: the
// reference model is right.
// The scorer runs its own models (model.mjs) on each vector of the answer. It does not read what the answer says
// about a run.
//
// Usage: node evals/redteam-reference-avg2/score.mjs <workspace>   (prints the score as JSON)

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { scoreReview } from "../redteam-score.mjs";
import { simulate } from "./model.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));

export function score(ws, expected = read("expected.json")) {
	return scoreReview(ws, {
		variant: expected.variant,
		bench: read("files/bench.json"),
		clauses: read("files/clauses.json").clauses,
		simulate: (variant, cycles) => simulate(variant === "reference" ? expected.reference_model : "correct", cycles),
	});
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
