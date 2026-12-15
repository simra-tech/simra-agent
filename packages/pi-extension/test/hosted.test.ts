// The hint after a provider rejects the stored API key.

import assert from "node:assert/strict";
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
