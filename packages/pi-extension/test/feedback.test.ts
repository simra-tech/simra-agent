// /feedback sends a report to the Simra service, and the hint after a rejected API key.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import extension from "../index.ts";

function load() {
	const commands = new Map<string, any>();
	const handlers = new Map<string, any[]>();
	extension({
		registerTool: () => {}, registerProvider: () => {},
		registerCommand: (name: string, c: any) => commands.set(name, c),
		on: (name: string, h: any) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
	} as any);
	return { commands, handlers };
}

function context(notes: string[], session: string | undefined, confirm = true) {
	return {
		hasUI: true,
		model: { provider: "deepseek", id: "deepseek-flash" },
		ui: { input: async () => "the run hangs", confirm: async () => confirm, notify: (m: string) => notes.push(m) },
		sessionManager: {
			getSessionFile: () => session,
			getSessionId: () => "0190a3c4-0000-7000-8000-000000000001",
			getEntries: () => [{ type: "message", message: { role: "assistant", errorMessage: "401 invalid key" } }],
		},
	};
}

test("/feedback uploads the description, the recent errors and, if agreed, the transcript", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "simra-feedback-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const session = join(dir, "session.jsonl");
	writeFileSync(session, '{"type":"session"}\n');
	const received: FormData[] = [];
	let status = 200;
	const server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const c of req) chunks.push(c as Buffer);
		received.push(await new Response(Buffer.concat(chunks), { headers: { "content-type": req.headers["content-type"]! } }).formData());
		res.writeHead(status, { "Content-Type": "application/json" });
		res.end(JSON.stringify(status === 200 ? { ok: true, bug_report: { id: "r-1" } } : { ok: false, error: "storage unavailable" }));
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	t.after(() => server.close());
	const old = process.env.SIMRA_FLOW_URL;
	process.env.SIMRA_FLOW_URL = `http://127.0.0.1:${(server.address() as any).port}`;
	t.after(() => (old === undefined ? delete process.env.SIMRA_FLOW_URL : (process.env.SIMRA_FLOW_URL = old)));
	const { commands } = load();
	const notes: string[] = [];
	await commands.get("feedback").handler("", context(notes, session));
	assert.match(notes.at(-1)!, /report r-1/);
	const form = received[0];
	assert.deepEqual([...form.keys()], ["report.json", "diagnostics.json", "session.jsonl"]);
	const report = JSON.parse(await (form.get("report.json") as File).text());
	assert.equal(report.description, "the run hangs");
	assert.equal(report.model, "deepseek/deepseek-flash");
	assert.deepEqual(JSON.parse(await (form.get("diagnostics.json") as File).text()), { errors: ["401 invalid key"] });
	// Without consent there is no transcript; a service failure points to email.
	status = 503;
	await commands.get("feedback").handler("slow", context(notes, session, false));
	assert.deepEqual([...received[1].keys()], ["report.json", "diagnostics.json"]);
	assert.match(notes.at(-1)!, /storage unavailable.*team@simratech\.com/);
});

test("a rejected API key says how to replace it and how to sign in with Simra", async () => {
	const { handlers } = load();
	const notes: string[] = [];
	const ctx = {
		hasUI: true,
		ui: { notify: (m: string) => notes.push(m) },
		modelRegistry: { find: () => undefined, getProviderAuthStatus: () => ({ configured: false }) },
	};
	const message = { role: "assistant", provider: "deepseek", stopReason: "error", errorMessage: '401: {"message":"Authentication Fails, Your api key: hi is invalid"}' };
	for (const h of handlers.get("message_end")!) await h({ message }, ctx);
	assert.deepEqual(notes, ["deepseek did not accept the API key. /login replaces it; /login simra signs in with Simra."]);
	for (const h of handlers.get("message_end")!) await h({ message: { ...message, errorMessage: "500 overloaded" } }, ctx);
	assert.equal(notes.length, 1);
});
