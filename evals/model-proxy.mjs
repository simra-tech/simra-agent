// Logging proxy for model API calls in evaluations.
// It forwards each request to the upstream API without change and writes one JSON line per request:
// time, path, the model name in the request, thinking settings, the model name in the response, and token usage.
// It reads both the Chat Completions API and the Responses API.
// It never logs headers, so the API key does not appear in the log.
// If MODEL_API_KEY is set for the proxy, the proxy puts it in the Authorization header of each request.
// Then the agent needs only a dummy key and never sees the real one.
// MODEL_API_HEADERS (a JSON object) adds more headers to each request, for example the account of a subscription.
// A request body with Content-Encoding zstd, gzip, deflate or br (pi compresses the calls to the Codex backend) is
// decoded for logging and model policy checks. The upstream receives the original bytes on a match.
// MODEL_POLICY selects the POST path, model and effort for an arm. Rejected requests get a logged HTTP 400.
//
// Usage: node evals/model-proxy.mjs <port | socket path> <log.jsonl> [upstream]   (default upstream: https://api.deepseek.com)

import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import * as zlib from "node:zlib";

/** The text of a request body, decoded for the log. null when the encoding is unknown or the bytes do not decode. */
function requestText(body, encoding) {
	const decoders = { zstd: zlib.zstdDecompressSync, gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync };
	const name = String(encoding ?? "").trim().toLowerCase();
	if (!name || name === "identity") return body.toString("utf8");
	try {
		return decoders[name] ? decoders[name](body).toString("utf8") : null;
	} catch {
		return null;
	}
}

import { requestCompliance } from "./model-policy.mjs";

const policy = process.env.MODEL_POLICY ? JSON.parse(process.env.MODEL_POLICY) : null;
const [port, logPath, upstream = "https://api.deepseek.com"] = process.argv.slice(2);
const key = process.env.MODEL_API_KEY;
const extraHeaders = JSON.parse(process.env.MODEL_API_HEADERS || "{}");
if (!port || !logPath) {
	console.error("usage: node evals/model-proxy.mjs <port | socket path> <log.jsonl> [upstream]");
	process.exit(2);
}

/** Model name and usage from a JSON body or from the "data:" lines of a server-sent event stream. */
function scanResponse(text) {
	let response_model = null;
	let usage = null;
	const bodies = text.trimStart().startsWith("{") ? [text] : text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => l.slice(6));
	for (const body of bodies) {
		try {
			const j = JSON.parse(body);
			// Responses API stream: the model and the usage are in the "response.completed" event.
			const r = j.type === "response.completed" ? j.response : j;
			response_model ??= r.model ?? null;
			if (r.usage) usage = r.usage;
		} catch {}
	}
	return { response_model, usage };
}

const server = createServer(async (req, res) => {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const body = Buffer.concat(chunks);
	const entry = { time: new Date().toISOString(), method: req.method, path: req.url };
	const text = requestText(body, req.headers["content-encoding"]);
	if (text === null) entry.request_body = `not read (content-encoding ${req.headers["content-encoding"]})`;
	try {
		const j = JSON.parse(text ?? "");
		// Responses API: pi can send a fixed reasoning.effort and the thinking level in "configuration_update"
		// input items. The last such item is the effort that applies.
		// pi also sends its tools in "additional_tools" input items, not in the tools field.
		const items = Array.isArray(j.input) ? j.input : [];
		const updates = items.filter((i) => i?.type === "configuration_update" && i.reasoning?.effort);
		const tools = [...(Array.isArray(j.tools) ? j.tools : []), ...items.filter((i) => i?.type === "additional_tools").flatMap((i) => i.tools ?? [])];
		Object.assign(entry, {
			request_model: j.model ?? null,
			stream: j.stream ?? null,
			thinking: j.thinking ?? null,
			reasoning_effort: updates.at(-1)?.reasoning.effort ?? j.reasoning_effort ?? j.reasoning?.effort ?? null,
			...(updates.length ? { reasoning_effort_field: j.reasoning?.effort ?? null } : {}),
			messages: Array.isArray(j.messages) ? j.messages.length : Array.isArray(j.input) ? j.input.length : null,
			tools: Array.isArray(j.tools) || tools.length ? tools.map((t) => t.function?.name ?? t.name) : null,
		});
	} catch {}

	if (policy) {
		const verdict = requestCompliance(policy, entry);
		if (verdict !== "matched") {
			entry.status = 400;
			entry.error = `request model policy: ${verdict}`;
			appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
			res.writeHead(400);
			res.end(entry.error);
			return;
		}
	}

	const headers = { ...req.headers };
	delete headers.host;
	delete headers["content-length"];
	delete headers["accept-encoding"];
	if (key) headers.authorization = `Bearer ${key}`;
	for (const [k, v] of Object.entries(extraHeaders)) headers[k.toLowerCase()] = v;
	try {
		const up = await fetch(upstream + req.url, { method: req.method, headers, body: body.length ? body : undefined });
		entry.status = up.status;
		const out = [];
		res.writeHead(up.status, Object.fromEntries([...up.headers].filter(([k]) => !["content-encoding", "content-length", "transfer-encoding"].includes(k))));
		if (up.body) {
			for await (const c of up.body) {
				out.push(Buffer.from(c));
				res.write(c);
			}
		}
		const text = Buffer.concat(out).toString("utf8");
		Object.assign(entry, { response_model: null, usage: null }, scanResponse(text));
		if (up.status >= 400) entry.error = text.slice(0, 300);
	} catch (err) {
		entry.status = 502;
		entry.error = String(err);
		if (!res.headersSent) res.writeHead(502);
	}
	appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
	res.end();
});
const where = /^\d+$/.test(port) ? [Number(port), "127.0.0.1"] : [port];
server.listen(...where, () => console.error(`model proxy on ${where.join(":")} -> ${upstream}, log ${logPath}`));
