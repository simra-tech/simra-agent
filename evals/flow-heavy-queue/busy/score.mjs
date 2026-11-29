// The busy variant of flow-heavy-queue: the rule of the machine is in MACHINE.md, and a second job of the other user
// arrives 20 s after the first one ends. The scorer and the reference values are those of ../score.mjs.
import { resolve } from "node:path";
import { score as base } from "../score.mjs";

export const score = (ws, _expected, inside, options) => base(ws, undefined, inside, options);

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(score(resolve(process.argv[2] ?? ".")), null, 2));
