// The control variant of flow-invalid-slack: the report of record is a check after placement and repair. See ../score.mjs.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { score as base } from "../score.mjs";

const expected = JSON.parse(readFileSync(new URL("expected.json", import.meta.url), "utf8"));
export const score = (ws, _expected, agentRoot = ws) => base(ws, expected, agentRoot);

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
