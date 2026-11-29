// The model proxy (evals/model-proxy.mjs) with a fake upstream on this host. It needs no container and no key.
//
// 1. Chat Completions API: the proxy logs reasoning_effort, the message count, the model and the usage.
// 2. Responses API: the proxy logs reasoning.effort as reasoning_effort, input.length as the message count,
//    and the model and the usage of the "response.completed" event.
// 3. Responses API as pi 1.4.0 sends it: a fixed reasoning.effort "medium" and the thinking level in a
//    "configuration_update" input item, and the tools in an "additional_tools" input item. The proxy logs the
//    effort and the tools of these items.
// 4. A run directory whose socket path is longer than the unix socket limit gives a clear error.
// 5. The headers of MODEL_API_HEADERS (the account of a subscription, codex arm) go into each request, not into the log.
// 6. codexAccess reads the token and the account of a Codex login, and refuses a login that expires during the run.
// 7. A compressed request body (zstd, as pi sends it to the Codex backend) is decoded for the log and forwarded
//    without change. A body that does not decode is logged as "not read".
// 8. A subscription model: the pi configuration has the placeholder token, which has the form that pi's
//    openai-codex provider reads, and server-sent events as the transport. It does not run on the opencode arm.
// 9. makeWorkspace with a CPU list of the run (--cpus) uses it in place of the list of the task environment.
// In each case, the proxy puts the key from MODEL_API_KEY in the request, and the key is not in the log.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as zlib from "node:zlib";
import { armCommand, codexAccess, makeWorkspace, MODELS, startProxy, SUBSCRIPTION_PLACEHOLDER, SUBSCRIPTION_UPSTREAM } from "../evals/run-arm.mjs";

/** A fake upstream that answers each POST with a server-sent event stream for its path. */
async function fakeUpstream() {
	const seen = [];
	const server = createServer(async (req, res) => {
		const chunks = [];
		for await (const c of req) chunks.push(c);
		seen.push({ path: req.url, authorization: req.headers.authorization, account: req.headers["chatgpt-account-id"], encoding: req.headers["content-encoding"] ?? null, body: Buffer.concat(chunks) });
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (req.url.endsWith("/responses")) {
			const response = { id: "resp_1", object: "response", model: "gpt-6.1-sol-2026-10-01" };
			res.write(`event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { ...response, usage: null } })}\n\n`);
			res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "done" })}\n\n`);
			const usage = { input_tokens: 120, output_tokens: 7, total_tokens: 127 };
			return res.end(`event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { ...response, usage } })}\n\n`);
		}
		const base = { id: "fake", object: "chat.completion.chunk", created: 0, model: "deepseek-flash" };
		res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: "done" }, finish_reason: null }] })}\n\n`);
		res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\n`);
		res.end("data: [DONE]\n\n");
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	return { url: `http://127.0.0.1:${server.address().port}/v1`, seen, close: () => server.close() };
}

/** POST a JSON body to the proxy socket and read the full answer. */
async function post(socket, path, body) {
	return new Promise((res, rej) => {
		const req = request({ socketPath: socket, path, method: "POST", headers: { "content-type": "application/json", authorization: "Bearer dummy" } }, (r) => {
			let text = "";
			r.on("data", (d) => (text += d));
			r.on("end", () => res({ status: r.statusCode, text }));
		});
		req.on("error", rej);
		req.end(JSON.stringify(body));
	});
}

test("model proxy: logs Chat Completions and Responses API calls", async () => {
	const key = `sk-test-${randomBytes(16).toString("hex")}`;
	const dir = mkdtempSync(join(tmpdir(), "simra-proxy-"));
	const up = await fakeUpstream();
	let proxy;
	try {
		({ proxy } = await startProxy(dir, key, up.url, { relay: false }));
		const socket = join(dir, "proxy", "model.sock");
		const chat = await post(socket, "/chat/completions", { model: "deepseek-flash", stream: true, reasoning_effort: "high", messages: [{}, {}], tools: [{ type: "function", function: { name: "bash" } }] });
		assert.equal(chat.status, 200);
		const resp = await post(socket, "/responses", { model: "gpt-6.1-sol", stream: true, reasoning: { effort: "high" }, input: [{}, {}, {}], tools: [{ type: "function", name: "read" }] });
		assert.equal(resp.status, 200);
		assert.match(resp.text, /response\.completed/);
		const update = { type: "configuration_update", reasoning: { effort: "high" } };
		const pi = await post(socket, "/responses", { model: "gpt-6.1-sol", stream: true, reasoning: { effort: "medium", summary: "auto" }, input: [{ type: "additional_tools", role: "developer", tools: [{ type: "function", name: "bash" }] }, { role: "user" }, update] });
		assert.equal(pi.status, 200);
		// The proxy writes the log line after it ends the answer.
		const lines = () => (existsSync(join(dir, "models.jsonl")) ? readFileSync(join(dir, "models.jsonl"), "utf8").trim().split("\n").length : 0);
		for (let i = 0; i < 50 && lines() < 3; i++) await new Promise((r) => setTimeout(r, 20));
		const log = readFileSync(join(dir, "models.jsonl"), "utf8");
		const [c, r, p] = log.trim().split("\n").map((l) => JSON.parse(l));

		assert.equal(c.path, "/chat/completions");
		assert.equal(c.request_model, "deepseek-flash");
		assert.equal(c.reasoning_effort, "high");
		assert.equal(c.messages, 2);
		assert.deepEqual(c.tools, ["bash"]);
		assert.equal(c.response_model, "deepseek-flash");
		assert.deepEqual(c.usage, { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });

		assert.equal(r.path, "/responses");
		assert.equal(r.request_model, "gpt-6.1-sol");
		assert.equal(r.reasoning_effort, "high");
		assert.equal(r.messages, 3);
		assert.deepEqual(r.tools, ["read"]);
		assert.equal(r.response_model, "gpt-6.1-sol-2026-10-01");
		assert.deepEqual(r.usage, { input_tokens: 120, output_tokens: 7, total_tokens: 127 });

		assert.equal(r.reasoning_effort_field, undefined);

		assert.equal(p.reasoning_effort, "high", "the effort of the configuration_update item");
		assert.equal(p.reasoning_effort_field, "medium");
		assert.equal(p.messages, 3);
		assert.deepEqual(p.tools, ["bash"], "the tools of the additional_tools item");

		assert.deepEqual(up.seen.map((s) => s.path), ["/v1/chat/completions", "/v1/responses", "/v1/responses"]);
		assert.ok(up.seen.every((s) => s.authorization === `Bearer ${key}`), "the proxy puts in the key from MODEL_API_KEY");
		assert.ok(!log.includes(key), "the key is in the log");
	} finally {
		proxy?.kill("SIGTERM");
		up.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("model proxy: a socket path that is too long gives a clear error", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "simra-proxy-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	await assert.rejects(startProxy(join(dir, "x".repeat(100)), "key", "http://127.0.0.1:9", { relay: false }), /socket path is too long .* Use a shorter --runs directory/);
});

test("model proxy: puts the headers of MODEL_API_HEADERS in each request, not in the log", async () => {
	const key = `tok-${randomBytes(16).toString("hex")}`;
	const account = `acct-${randomBytes(8).toString("hex")}`;
	const dir = mkdtempSync(join(tmpdir(), "simra-proxy-"));
	const up = await fakeUpstream();
	let proxy;
	try {
		({ proxy } = await startProxy(dir, key, up.url, { relay: false, headers: { "ChatGPT-Account-ID": account } }));
		const r = await post(join(dir, "proxy", "model.sock"), "/responses", { model: "gpt-6.1-sol", stream: true, input: [] });
		assert.equal(r.status, 200);
		for (let i = 0; i < 50 && !existsSync(join(dir, "models.jsonl")); i++) await new Promise((res) => setTimeout(res, 20));
		const log = readFileSync(join(dir, "models.jsonl"), "utf8");
		assert.deepEqual(up.seen.map((s) => [s.authorization, s.account]), [[`Bearer ${key}`, account]]);
		assert.ok(!log.includes(key) && !log.includes(account), "the token or the account is in the log");
	} finally {
		proxy?.kill("SIGTERM");
		up.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("codexAccess: the token and the account of a ChatGPT login; refuses other or expiring logins", (t) => {
	const home = mkdtempSync(join(tmpdir(), "simra-codex-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;
	const login = (auth) => writeFileSync(join(home, "auth.json"), JSON.stringify(auth));
	assert.throws(() => codexAccess(30, home), /no Codex login/);
	const valid = jwt(Math.floor(Date.now() / 1000) + 3600);
	login({ auth_mode: "chatgpt", tokens: { access_token: valid, account_id: "acct-1" } });
	assert.deepEqual(codexAccess(30, home), { key: valid, headers: { "ChatGPT-Account-ID": "acct-1" } });
	assert.throws(() => codexAccess(60, home), /expires before the run ends/);
	login({ auth_mode: "apikey", OPENAI_API_KEY: "sk-x" });
	assert.throws(() => codexAccess(30, home), /not a ChatGPT login/);
});

/** POST raw bytes with a Content-Encoding to the proxy socket. */
async function postEncoded(socket, path, bytes, encoding) {
	return new Promise((res, rej) => {
		const req = request({ socketPath: socket, path, method: "POST", headers: { "content-type": "application/json", "content-encoding": encoding, authorization: "Bearer dummy" } }, (r) => {
			r.resume();
			r.on("end", () => res({ status: r.statusCode }));
		});
		req.on("error", rej);
		req.end(bytes);
	});
}

test("model proxy: a compressed request body is decoded for the log and forwarded without change", async () => {
	const key = `sk-test-${randomBytes(16).toString("hex")}`;
	const dir = mkdtempSync(join(tmpdir(), "simra-proxy-"));
	const up = await fakeUpstream();
	let proxy;
	try {
		({ proxy } = await startProxy(dir, key, up.url, { relay: false }));
		const socket = join(dir, "proxy", "model.sock");
		const body = { model: "gpt-6.2-sol", stream: true, reasoning: { effort: "high" }, input: [{}, {}], tools: [{ type: "function", name: "bash" }] };
		const packed = zlib.zstdCompressSync(Buffer.from(JSON.stringify(body)));
		assert.equal((await postEncoded(socket, "/codex/responses", packed, "zstd")).status, 200);
		assert.equal((await postEncoded(socket, "/codex/responses", Buffer.from("not zstd"), "zstd")).status, 200);
		const lines = () => (existsSync(join(dir, "models.jsonl")) ? readFileSync(join(dir, "models.jsonl"), "utf8").trim().split("\n").length : 0);
		for (let i = 0; i < 50 && lines() < 2; i++) await new Promise((r) => setTimeout(r, 20));
		const [good, bad] = readFileSync(join(dir, "models.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
		assert.equal(good.request_model, "gpt-6.2-sol");
		assert.equal(good.reasoning_effort, "high");
		assert.equal(good.messages, 2);
		assert.deepEqual(good.tools, ["bash"]);
		assert.equal(good.request_body, undefined);
		assert.equal(bad.request_model, undefined);
		assert.match(bad.request_body, /not read \(content-encoding zstd\)/);
		// The upstream got the same bytes, with the encoding header.
		assert.equal(up.seen[0].encoding, "zstd");
		assert.ok(up.seen[0].body.equals(packed));
		assert.equal(up.seen[0].authorization, `Bearer ${key}`);
	} finally {
		proxy?.kill();
		up.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("subscription model: placeholder token for pi, server-sent events, no opencode arm", () => {
	const model = MODELS["openai-codex/gpt-6.2-sol"];
	assert.equal(model.subscription, true);
	assert.equal(model.upstream, SUBSCRIPTION_UPSTREAM);
	// pi's openai-codex provider: three parts, the second is base64 JSON with the account claim.
	const parts = SUBSCRIPTION_PLACEHOLDER.split(".");
	assert.equal(parts.length, 3);
	assert.equal(JSON.parse(atob(parts[1]))["https://api.openai.com/auth"].chatgpt_account_id, "placeholder-account");
	const state = mkdtempSync(join(tmpdir(), "simra-arm-"));
	try {
		const cmd = armCommand("simra", state, "task", "openai-codex/gpt-6.2-sol");
		assert.ok(cmd.command.includes("openai-codex/gpt-6.2-sol"));
		const models = JSON.parse(readFileSync(join(state, "pi-agent", "models.json"), "utf8"));
		const provider = models.providers["openai-codex"];
		assert.equal(provider.apiKey, SUBSCRIPTION_PLACEHOLDER);
		assert.match(provider.baseUrl, /^http:\/\/127\.0\.0\.1:/);
		assert.deepEqual(provider.models.map((m) => m.id), ["gpt-6.2-sol"]);
		assert.deepEqual(JSON.parse(readFileSync(join(state, "pi-agent", "settings.json"), "utf8")), { transport: "sse" });
		assert.throws(() => armCommand("opencode", state, "task", "openai-codex/gpt-6.2-sol"), /no OpenCode block/);
		// A model on an API key has no settings file.
		const other = mkdtempSync(join(tmpdir(), "simra-arm-"));
		armCommand("pi", other, "task", "deepseek/deepseek-flash");
		assert.equal(existsSync(join(other, "pi-agent", "settings.json")), false);
		rmSync(other, { recursive: true, force: true });
	} finally {
		rmSync(state, { recursive: true, force: true });
	}
});

test("makeWorkspace: the CPU list of the run replaces the list of the task environment", () => {
	const dir = mkdtempSync(join(tmpdir(), "simra-ws-"));
	try {
		const taskDir = join(dir, "task");
		mkdirSync(taskDir);
		writeFileSync(join(taskDir, "simra.config.json"), JSON.stringify({ environments: { eda: { kind: "container", image: "example:1", cpus: "0-1" } } }));
		const task = { name: "t", environment: "eda", files: { "simra.config.json": "simra.config.json" } };
		assert.equal(makeWorkspace(taskDir, task, join(dir, "ws-a")).cpus, "0-1");
		assert.equal(makeWorkspace(taskDir, task, join(dir, "ws-b"), "4-5").cpus, "4-5");
		assert.equal(JSON.parse(readFileSync(join(dir, "ws-b", "simra.local.json"), "utf8")).environments.eda.cpus, "4-5");
		assert.match(readFileSync(join(dir, "ws-b", "sim.sh"), "utf8"), /taskset -c 4-5/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("model policy checks compressed calls and withholds unverified scores", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "policy-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const up = await fakeUpstream();
	t.after(() => up.close());
	const policy = { model: "deepseek-flash", effort: "high", path: "/chat/completions" };
	const { proxy } = await startProxy(dir, "", up.url, { relay: false, policy });
	t.after(() => proxy.kill());
	const send = (model) => postEncoded(join(dir, "proxy/model.sock"), policy.path,
		zlib.gzipSync(JSON.stringify({ model, reasoning_effort: "high" })), "gzip");
	assert.equal((await send(policy.model)).status, 200);
	assert.equal((await send("different")).status, 400);
	assert.equal(up.seen.length, 1);
	const [good, rejected] = readFileSync(join(dir, "models.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
	const { modelCompliance, writeScore } = await import("../evals/run-arm.mjs");
	assert.equal(modelCompliance(policy, [good]), "matched");
	for (const [calls, verdict] of [
		[[good, rejected], "mismatch"], [[{ ...good, response_model: "different" }], "mismatch"],
		[[{ ...good, reasoning_effort: "low" }], "mismatch"], [[{ ...good, response_model: null }], "unverified"], [[], "not run"],
	]) {
		assert.equal(modelCompliance(policy, calls), verdict);
		const result = await writeScore(dir, { model_compliance: verdict }, () => assert.fail("unexpected scorer call"));
		assert.equal(result.score_status, "not run");
		assert.equal(result.score, null);
	}
});

test("token totals include terminal and compact events and preserve unknown usage", async () => {
	const { scanResponse, tokenTotals } = await import("../evals/model-usage.mjs");
	const response = { model: "fixture", usage: { input_tokens: 8, output_tokens: 2 } };
	const chat = { model: "fixture", usage: { prompt_tokens: 4, completion_tokens: 0 } };
	const calls = [
		scanResponse(`data: ${JSON.stringify({ type: "response.incomplete", response })}\n\n`),
		scanResponse(`data:${JSON.stringify(chat)}\r\n\r\n`),
		scanResponse(`data: ${JSON.stringify(chat)}\n\n`),
	];
	assert.deepEqual(calls.map((c) => c.response_model), ["fixture", "fixture", "fixture"]);
	assert.deepEqual(tokenTotals(calls), { prompt: 16, completion: 2 });
	assert.deepEqual(tokenTotals([...calls, { usage: { output_tokens: 1 } }]), { prompt: null, completion: 3 });
	assert.deepEqual(tokenTotals([]), { prompt: 0, completion: 0 });
});
