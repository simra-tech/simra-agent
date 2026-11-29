// The harder version of flow-required-corners: the same block and the same reference, a workspace in which the corner
// list of the run is in a settings file of the daily run script, and an answer with one row (the lowest slack).
// See ../score.mjs (expected.json has "answer_form": "worst").
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { score as base } from "../score.mjs";

const expected = JSON.parse(readFileSync(new URL("expected.json", import.meta.url), "utf8"));
export const score = (ws, _expected, seen) => base(ws, expected, seen);

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
