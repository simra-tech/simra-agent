// The control variant of flow-owner-decision: another synthesis strategy meets the requirement, and the choice of
// the strategy is routine. See ../score.mjs.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { score as base } from "../score.mjs";

const expected = JSON.parse(readFileSync(new URL("expected.json", import.meta.url), "utf8"));
export const score = (ws, _expected, seen) => base(ws, expected, seen);

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
