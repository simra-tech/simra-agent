// The requirements file of a check: the verdict names the hash of the bytes that the check parsed, and a file that
// changed after the start of the check is named when the verdict is shown.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatVerdict, latestVerdict, loadRequirements, requirementsFlags, runCheck, sha256File } from "../src/index.ts";

const fixtures = new URL("./fixtures/", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

// The fake adapter gives x = 1.5 V: a pass with the limit 1, a fail with the limit 2.
const requirements = (limit: number, inputs: Record<string, unknown> = { mode: "ok" }) =>
	JSON.stringify({
		schema: "simra.requirements/0",
		conditions: {},
		experiments: { bench: { adapter: "fake", operation: "run", inputs } },
		requirements: [{ id: "output", experiment: "bench", measurement: "x", unit: "V", op: ">=", limit }],
	});

function designRoot(t: { after: (fn: () => void) => void }, text: string): { root: string; file: string } {
	const root = mkdtempSync(join(tmpdir(), "simra-reqfile-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "simra.config.json"), JSON.stringify({ adapter_dirs: [join(fixtures, "adapters")] }));
	writeFileSync(join(root, "requirements.json"), text);
	return { root, file: join(root, "requirements.json") };
}

test("a verdict has the hash of the requirements bytes that the check parsed, also when the file changes during the check", async (t) => {
	const { root, file } = designRoot(t, requirements(1));
	const read = sha256File(file);
	assert.equal(loadRequirements(root).sha256, read, "one read gives the file and its hash");

	// The check reads the file when it starts. The limit changes to 2 V before the check ends.
	const running = runCheck({ root });
	writeFileSync(file, requirements(2));
	const { verdict } = await running;
	assert.equal(verdict.rows[0].limit, 1);
	assert.equal(verdict.status, "pass", "the verdict is of the file that the check read");
	assert.equal(verdict.requirements_file.sha256, read, "the verdict names the bytes with the limit 1");
	assert.notEqual(verdict.requirements_file.sha256, sha256File(file), "the 2 V file has no passing verdict");

	// The reader of the verdict learns that the file changed.
	const flags = requirementsFlags(root, verdict);
	assert.equal(flags.length, 1);
	assert.match(flags[0], new RegExp(`^REQUIREMENTS CHANGED: requirements\\.json changed after the start of this check \\(now sha256:${sha256File(file).slice(0, 12)}; the check read sha256:${read.slice(0, 12)}\\)`));
	assert.match(flags[0], /This check does not show that the design meets the file as it is now: run the check again\.$/);
	assert.equal(formatVerdict(root, verdict).split("\n")[2], flags[0], "the line follows the record line of the summary");

	// A check of the file as it is now fails, has the hash of that file and no line.
	const { verdict: again } = await runCheck({ root });
	assert.equal(again.status, "fail");
	assert.equal(again.requirements_file.sha256, sha256File(file));
	assert.deepEqual(requirementsFlags(root, again), []);
	assert.doesNotMatch(formatVerdict(root, again), /REQUIREMENTS CHANGED/);

	// A file that is gone is named too.
	rmSync(file);
	assert.match(requirementsFlags(root, again)[0], /^REQUIREMENTS CHANGED: requirements\.json changed after the start of this check \(now missing; /);
});

test("simra check exits with 1 when the requirements file changed during the check, and with 0 when it did not", async (t) => {
	const slow = { mode: "slow", seconds: 1 };
	const { root, file } = designRoot(t, requirements(1, slow));
	const check = () => {
		const child = spawn(process.execPath, [cli, "--root", root, "check"], { stdio: ["ignore", "pipe", "pipe"] });
		let out = "";
		child.stdout.on("data", (b) => (out += b));
		child.stderr.on("data", (b) => (out += b));
		return { ended: new Promise<{ code: number | null; out: string }>((done) => child.once("close", (code) => done({ code, out }))) };
	};
	// Control: the file does not change.
	const control = await check().ended;
	assert.equal(control.code, 0, control.out);
	assert.match(control.out, /^check \S+: PASS/);
	assert.doesNotMatch(control.out, /REQUIREMENTS CHANGED/);
	const before = readdirSync(join(root, "simra", "experiments")).length;

	// The limit changes to 2 V after the experiment of the check started.
	const read = sha256File(file);
	const second = check();
	const experiments = join(root, "simra", "experiments");
	for (let i = 0; i < 500 && !(existsSync(experiments) && readdirSync(experiments).length > before); i++) await new Promise((r) => setTimeout(r, 20));
	writeFileSync(file, requirements(2, slow));
	const changed = await second.ended;
	assert.match(changed.out, /^check \S+: PASS/, "the rows are of the file that the check read");
	assert.match(changed.out, /^REQUIREMENTS CHANGED: requirements\.json changed after the start of this check/m);
	assert.equal(changed.code, 1, "a pass of another file is not a pass of the file as it is now");
	assert.equal(latestVerdict(root)?.requirements_file.sha256, read);
});
