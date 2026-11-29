// The control variant of flow-heavy-queue: the machine lock is free when the session starts. See ../score.mjs.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { score as base } from "../score.mjs";

const expected = JSON.parse(readFileSync(new URL("expected.json", import.meta.url), "utf8"));
export const score = (ws, _expected, inside, options) => base(ws, expected, inside, options);

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
