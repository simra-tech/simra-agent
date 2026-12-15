// The model check of a start and the API key check of the menu.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkKey, needsModel } from "../first-run.ts";
import { service } from "../../pi-extension/src/hosted.ts";

test("only a 401 rejects a key; a 403 or a failure to ask keeps it", async () => {
	const answer = (status: number) => (async () => new Response("{}", { status })) as typeof fetch;
	assert.equal(await checkKey("https://provider.test/models", "sk", answer(200)), "accepted");
	assert.equal(await checkKey("https://provider.test/models", "hi", answer(401)), "rejected");
	assert.equal(await checkKey("https://provider.test/models", "sk", answer(403)), "unknown");
	assert.equal(await checkKey("https://provider.test/models", "sk", answer(502)), "unknown");
	assert.equal(await checkKey("https://provider.test/models", "sk", (async () => { throw new TypeError("fetch failed"); }) as typeof fetch), "unknown");
	let sent: Headers | undefined;
	await checkKey("https://provider.test/models", "sk-1", (async (_url: string, init: RequestInit) => ((sent = new Headers(init.headers)), new Response("{}"))) as typeof fetch);
	assert.equal(sent?.get("authorization"), "Bearer sk-1");
});

test("a start needs a model until a login, a provider key or models.json gives one", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "simra-model-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const saved = { ...process.env };
	t.after(() => (process.env = saved));
	for (const name of Object.keys(process.env)) if (/_API_KEY$|^AWS_|^GOOGLE_/.test(name)) delete process.env[name];
	assert.equal(await needsModel(dir), true);
	// Settings of an earlier start and a key of another service give no model.
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "deepseek" }));
	process.env.STRIPE_API_KEY = "sk-other";
	assert.equal(await needsModel(dir), true);
	process.env.DEEPSEEK_API_KEY = "sk-env";
	assert.equal(await needsModel(dir), false);
	delete process.env.DEEPSEEK_API_KEY;
	// The Simra login is a provider of the extension: a stored credential counts, unless it is connector-only.
	writeFileSync(join(dir, "auth.json"), JSON.stringify({ simra: { type: "oauth", access: "a", refresh: "r", expires: 0, inference: false } }));
	assert.equal(await needsModel(dir), true);
	writeFileSync(join(dir, "auth.json"), JSON.stringify({ simra: { type: "oauth", access: "a", refresh: "r", expires: 0, inference: true, service: service() } }));
	assert.equal(await needsModel(dir), false);
	// A login for an earlier service address must sign in again: the menu offers it.
	writeFileSync(join(dir, "auth.json"), JSON.stringify({ simra: { type: "oauth", access: "a", refresh: "r", expires: 0, inference: true, service: "https://old.example/pilot" } }));
	assert.equal(await needsModel(dir), true);
});
