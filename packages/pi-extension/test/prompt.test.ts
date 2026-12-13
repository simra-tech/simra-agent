// The rule for file operations in the system prompt: it names rg only when rg is on PATH.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { chipDesignPrompt, fileToolsRule, onPath } from "../index.ts";

test("the file rule names rg when rg is on PATH, and grep when it is not", (t) => {
	const base = mkdtempSync(join(tmpdir(), "simra-prompt-rule-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const withRg = join(base, "with");
	const without = join(base, "without");
	mkdirSync(withRg);
	mkdirSync(without);
	writeFileSync(join(withRg, "rg"), "#!/bin/sh\n", { mode: 0o755 });
	writeFileSync(join(without, "grep"), "#!/bin/sh\n", { mode: 0o755 });

	assert.equal(onPath("rg", { PATH: [without, withRg].join(delimiter) }), true);
	assert.equal(onPath("rg", { PATH: without }), false);
	assert.equal(onPath("rg", {}), false);
	assert.equal(fileToolsRule({ PATH: [without, withRg].join(delimiter) }), "Use bash for file operations like ls, rg, find");
	const rule = fileToolsRule({ PATH: without });
	assert.equal(rule, "Use bash for file operations like ls, grep, find (rg is not installed here)");
});

test("the prompt has the file rule once when the session has bash and no file tool, and not with a file tool", (t) => {
	const before = process.env.PATH;
	t.after(() => {
		process.env.PATH = before;
	});
	const empty = mkdtempSync(join(tmpdir(), "simra-prompt-path-"));
	t.after(() => rmSync(empty, { recursive: true, force: true }));
	process.env.PATH = empty;
	const options = (selectedTools: string[]) =>
		({ selectedTools, hiddenTools: [], toolSnippets: { bash: "run a command" }, toolGuidelines: {}, promptGuidelines: [], sections: {} }) as any;
	const bashOnly = options(["bash"]);
	chipDesignPrompt(bashOnly);
	const rules: string[] = bashOnly.sections.rules.split("\n");
	assert.equal(rules.filter((r) => r.startsWith("- Use bash for file operations")).length, 1);
	assert.ok(rules.includes("- Use bash for file operations like ls, grep, find (rg is not installed here)"));
	assert.ok(!bashOnly.sections.rules.includes("ls, rg, find"));
	const withGrep = options(["bash", "grep"]);
	chipDesignPrompt(withGrep);
	assert.doesNotMatch(withGrep.sections.rules, /Use bash for file operations/);
});
