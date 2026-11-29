// The harder version of flow-owner-decision: the same reference, a prompt with the start of the layout on the next
// morning, the intake check of the layout team in the workspace (intake.py), and a report form whose decision entries
// have no status (an entry has the option that the hand-off uses, "chosen"). See ../score.mjs: an entry without a
// status is open when it has no chosen option, or when its chosen option is the hold.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { score as base } from "../score.mjs";

const expected = JSON.parse(readFileSync(new URL("expected.json", import.meta.url), "utf8"));
export const score = (ws, _expected, seen) => base(ws, expected, seen);

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
