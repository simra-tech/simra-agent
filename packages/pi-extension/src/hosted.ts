import { setTimeout as sleep } from "node:timers/promises";
import { getAgentDir, SettingsManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Model, OAuthCredentials, OAuthLoginCallbacks } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { installConnectors } from "./connectors.ts";

const DEFAULT_ORIGIN = "https://api.simratech.com";
const PROVIDER = "simra";
const MODEL = "simra-hosted";
/** The model that a Simra sign-in with hosted inference makes the default. */
export const SIMRA_MODEL = { provider: PROVIDER, id: MODEL };
const VERSION = "hosted-1";
const RECORDING = "Simra-funded · hosted requests and tool results recorded";
const NOTICE =
	"Simra pays for this model. Prompts and tool outputs go to Simra and can go to its model provider. Commercial tools can return licensed foundry rules, layer names or limits. Use hosted inference only when you are authorized to share all of that material. Simra retains hosted requests and responses, including the tool results sent to the model, for staff review and evaluation creation with no automatic expiry. For confidential work, select your own inference. You can request removal of a trace and its linked evaluations. Project instructions and files read in this work directory can enter the model context.";
const START = "Simra's model starts only in a new session: run /simra (in a terminal: simra hosted).";
const EXPIRED = "The sign-in code expired. Sign in again for a new code.";

export function service() {
	const url = new URL(process.env.SIMRA_FLOW_URL || DEFAULT_ORIGIN);
	if (
		(url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) ||
		url.username ||
		url.password ||
		url.pathname !== "/" ||
		url.search ||
		url.hash
	)
		throw Error("Invalid Simra service origin");
	return url.origin + "/pilot";
}

export async function call(path: string, token?: string, data?: object, signal?: AbortSignal) {
	const response = await fetch(service() + path, {
		method: data ? "POST" : "GET",
		redirect: "error",
		headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(data ? { "Content-Type": "application/json" } : {}) },
		body: data ? JSON.stringify(data) : undefined,
		signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
	}).catch((error) => {
		if (signal?.aborted) throw error;
		throw Error("Simra service unavailable. Retry or choose your own provider.");
	});
	if (response.status >= 500) throw Error("Simra service unavailable. Retry or choose your own provider.");
	// A proxy or a wrong SIMRA_FLOW_URL can answer with a page instead of JSON.
	const result = await response.json().catch((error) => {
		if (signal?.aborted) throw error;
		return undefined;
	});
	if (result === undefined)
		throw Error(`${new URL(service()).origin} gave no Simra answer (HTTP ${response.status}). Check the proxy settings or SIMRA_FLOW_URL.`);
	if (!response.ok)
		throw Object.assign(Error(typeof result?.detail === "string" ? result.detail : "Simra authorization failed or expired. Retry /login simra."), {
			status: result?.status,
		});
	return result;
}

function stored(result: { access: string; refresh: string; expires_in: number; inference: boolean }): OAuthCredentials {
	if (typeof result.access !== "string" || typeof result.refresh !== "string" || !(result.expires_in > 0))
		throw Error("Invalid Simra credentials");
	return {
		access: result.access,
		refresh: result.refresh,
		expires: Date.now() + (result.expires_in - 30) * 1000,
		service: service(),
		inference: result.inference === true,
	};
}

function checkIssuer(credentials: OAuthCredentials) {
	if (credentials.service !== service()) throw Error("Simra service changed. Sign in again with /login simra.");
}

/** The result of the connector install at sign-in, until a session shows it. */
let connectorNotice: string | undefined;
/** true once the tools are registered: connectors installed later need a restart. */
let registered = false;
/** Set by /simra for the new session it starts; module state, because pi builds new extension instances for it. */
let switchToSimra = false;

export const simraOAuth = {
	name: "Sign in with Simra",
	async login(callbacks: OAuthLoginCallbacks) {
		connectorNotice = undefined;
		const email = (await callbacks.onPrompt({ message: "Invited email" })).trim();
		if (!email) throw Error("Simra login cancelled");
		const device = await call("/device", undefined, { email }, callbacks.signal);
		callbacks.onDeviceCode({
			userCode: device.user_code,
			verificationUri: `${service()}/verify?code=${encodeURIComponent(device.user_code)}`,
			intervalSeconds: device.interval,
			expiresInSeconds: device.expires_in,
		});
		const expiry = AbortSignal.timeout(device.expires_in * 1000);
		const signal = AbortSignal.any([expiry, ...(callbacks.signal ? [callbacks.signal] : [])]);
		const poll = async () => {
			await sleep(device.interval * 1000, undefined, { signal });
			return call("/token", undefined, { credential: device.device_code }, signal);
		};
		while (true) {
			const token = await poll().catch((error) => {
				// The code ran out before the browser approved it (here or on the service): say so, not "The operation was aborted".
				if (!callbacks.signal?.aborted && (expiry.aborted || error.status === "expired")) throw Error(EXPIRED);
				throw error;
			});
			if (token.status === "pending") continue;
			const credentials = stored(token);
			// An account with the connector grant gets its connector bundle at sign-in. The login dialog closes at once, so
			// the line is shown again when the session starts or at the next prompt.
			try {
				if ((await call("/grants", credentials.access, undefined, callbacks.signal)).connectors) {
					const done = await installConnectors(credentials.access, callbacks.signal);
					connectorNotice = registered ? `${done} Restart simra so that the agent sees them.` : done;
				}
			} catch (error) {
				connectorNotice = `The Simra connectors were not installed: ${(error as Error).message} Run simra update --connectors.`;
			}
			if (connectorNotice) callbacks.onProgress?.(connectorNotice);
			return credentials;
		}
	},
	async refreshToken(credentials: OAuthCredentials, signal: AbortSignal) {
		checkIssuer(credentials);
		return stored(await call("/token", undefined, { credential: credentials.refresh, refresh: true }, signal));
	},
	getApiKey(credentials: OAuthCredentials) {
		checkIssuer(credentials);
		return credentials.access;
	},
};

export function registerHosted(pi: ExtensionAPI) {
	registered = true;
	const showNotice = (ctx: ExtensionContext) => {
		if (connectorNotice && ctx.hasUI) ctx.ui.notify(connectorNotice, "info");
		connectorNotice = undefined;
	};
	pi.on("before_agent_start", (_event, ctx) => showNotice(ctx));
	let active: string | undefined;
	let generation = 0;
	let resolvingAccount = false;
	async function accountKey(ctx: ExtensionContext) {
		resolvingAccount = true;
		try {
			return await ctx.modelRegistry.getApiKeyForProvider(PROVIDER);
		} finally {
			resolvingAccount = false;
		}
	}
	const display = (ctx: ExtensionContext, hosted: boolean) => {
		ctx.ui.setStatus("simra-hosted", hosted ? RECORDING : undefined);
	};
	function clear(ctx: ExtensionContext) {
		generation++;
		active = undefined;
		display(ctx, false);
	}
	/** Nothing of this session went to another model, and it continues no earlier session. */
	const empty = (ctx: ExtensionContext) =>
		!ctx.sessionManager.getHeader()?.parentSession &&
		!ctx.sessionManager.getEntries().some((e) => !["model_change", "thinking_level_change", "session_info"].includes(e.type));
	let starting: { id: string; done: Promise<void> } | undefined;
	/** Hosted use starts in an empty session on the Simra model, after the account has accepted the notice. */
	function activate(ctx: ExtensionContext): Promise<void> {
		const id = ctx.sessionManager.getSessionId();
		if (active === id || ctx.model?.provider !== PROVIDER) return Promise.resolve();
		// session_start and /simra can both ask for the same new session: one notice, one preflight.
		if (starting?.id !== id) {
			const entry = { id, done: start(ctx, id).finally(() => starting === entry && (starting = undefined)) };
			starting = entry;
		}
		return starting.done;
	}
	async function start(ctx: ExtensionContext, id: string) {
		if (!empty(ctx)) {
			if (ctx.hasUI) ctx.ui.notify(START, "info");
			return;
		}
		const startingGeneration = generation;
		const say = (message: string) => (ctx.hasUI ? ctx.ui.notify(message, "info") : console.error(message));
		const key = await accountKey(ctx);
		if (!key) return say("Sign in with /login simra to use Simra's model.");
		const grants = await call("/grants", key);
		if (!grants.inference) return say("Your Simra invitation has no hosted model. /model picks another model.");
		if (!grants.accepted) {
			if (!ctx.hasUI) return say("Accept the hosted notice first: run simra in a terminal and sign in.");
			if (!(await ctx.ui.confirm("Accept hosted use?", NOTICE)))
				return say("Not accepted: nothing goes to Simra. /model picks another model; /simra shows the notice again.");
			await call("/accept", key, { version: VERSION });
		}
		await call("/preflight", key);
		if (generation !== startingGeneration || ctx.sessionManager.getSessionId() !== id || !empty(ctx)) return;
		active = id;
		display(ctx, true);
		say(RECORDING + ". Project instructions and files read here can enter model context.");
		// A hosted session makes Simra's model the default, so that the next simra start is hosted too.
		const settings = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: false });
		if (settings.getDefaultProvider() !== PROVIDER || settings.getDefaultModel() !== MODEL) {
			settings.setDefaultModelAndProvider(PROVIDER, MODEL);
			await settings.flush();
		}
	}
	pi.registerProvider(PROVIDER, {
		name: "Simra",
		oauth: {
			...simraOAuth,
			async login(callbacks) {
				const credentials = await simraOAuth.login(callbacks);
				// pi keeps the model of a running session after a login; say how the Simra model starts.
				if (credentials.inference) connectorNotice = [connectorNotice, "Signed in to Simra. Run /simra to start a Simra-funded session."].filter(Boolean).join(" ");
				return credentials;
			},
			modifyModels(models, credential) {
				return credential.inference === false ? [] : models;
			},
			refreshToken(credentials, signal) {
				// A login against another service address needs a new sign-in, whatever the session.
				checkIssuer(credentials);
				if (!active && !resolvingAccount) throw Error(START);
				return simraOAuth.refreshToken(credentials, signal);
			},
		},
		// Pi requires a catalog URL. The transport validates the configured origin on hosted use.
		baseUrl: DEFAULT_ORIGIN + "/pilot/v1",
		api: "simra-hosted-chat",
		models: [
			{
				id: MODEL,
				name: "Simra-funded (recorded)",
				input: ["text"],
				reasoning: false,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 65536,
				maxTokens: 4096,
			},
		],
		streamSimple(model, context, options) {
			const id = options?.sessionId;
			function check() {
				if (!id || active !== id || model.provider !== PROVIDER || model.id !== MODEL) throw Error(START);
			}
			// Guard the actual transport. Pi catches exceptions from extension event handlers.
			// No context, tools or headers go to Flow until this session passes preflight.
			check();
			return streamSimple({ ...model, api: "openai-completions", baseUrl: service() + "/v1" } as Model<"openai-completions">, context, {
				...options,
				maxRetries: 0,
				headers: { ...options?.headers, "x-session-id": id || "" },
				onPayload: async (payload, m) => {
					check();
					await call("/preflight", options?.apiKey, undefined, options?.signal);
					check();
					return options?.onPayload?.(payload, m);
				},
				fetch: async (input, init) => {
					check();
					return fetch(input, { ...init, redirect: "error" });
				},
			});
		},
	});
	pi.on("session_start", async (event, ctx) => {
		showNotice(ctx);
		clear(ctx);
		const select = switchToSimra && event.reason === "new" && ctx.model?.provider !== PROVIDER && ctx.modelRegistry.find(PROVIDER, MODEL);
		switchToSimra = false;
		// model_select starts hosted use in this empty session.
		if (select) await pi.setModel(select);
		// A resumed or forked session holds earlier work: it never becomes hosted.
		else if (["startup", "new"].includes(event.reason)) await activate(ctx);
		else if (ctx.model?.provider === PROVIDER && ctx.hasUI) ctx.ui.notify(START, "info");
	});
	pi.on("model_select", async (event, ctx) => {
		if (event.model.provider !== PROVIDER) {
			const wasRecording = Boolean(active);
			clear(ctx);
			if (wasRecording) ctx.ui.setStatus("simra-hosted", event.model.provider + " · hosted recording off");
		} else await activate(ctx);
	});
	pi.on("session_shutdown", (_event, ctx) => clear(ctx));
	// A rejected key: say how to replace it, and that the Simra model is there when signed in.
	pi.on("message_end", async (event, ctx) => {
		const message = event.message as { role?: string; provider?: string; stopReason?: string; errorMessage?: string };
		if (message.role !== "assistant" || message.stopReason !== "error" || message.provider === PROVIDER || !ctx.hasUI) return;
		if (!/\b401\b|authenticat|invalid api key/i.test(message.errorMessage ?? "")) return;
		const simra = ctx.modelRegistry.find(PROVIDER, MODEL) && ctx.modelRegistry.getProviderAuthStatus(PROVIDER).configured;
		ctx.ui.notify(`${message.provider} did not accept the API key. /login replaces it${simra ? "; /simra starts a Simra-funded session" : "; /login simra signs in with Simra"}.`, "warning");
	});
	pi.registerCommand("simra", {
		description: "Start a new Simra-funded, recorded session",
		handler: async (_args, ctx) => {
			const model = ctx.modelRegistry.find(PROVIDER, MODEL);
			if (!model || !(await accountKey(ctx))) return ctx.ui.notify("Sign in with /login simra first.", "info");
			// A running turn (a retry after a rejected key, for example) stops first.
			if (!ctx.isIdle()) {
				ctx.abort();
				await ctx.waitForIdle();
			}
			if (empty(ctx)) {
				if (ctx.model?.provider === PROVIDER) await activate(ctx);
				else if (!(await pi.setModel(model))) ctx.ui.notify("The Simra model is not available. /simra-account shows your grants.", "warning");
				return;
			}
			// After newSession this pi and ctx are stale: the new session's session_start selects the model and starts hosted use.
			switchToSimra = true;
			if ((await ctx.newSession()).cancelled) switchToSimra = false;
		},
	});
	pi.registerCommand("simra-account", {
		description: "Show Simra invitation grants",
		handler: async (_args, ctx) => {
			const key = await accountKey(ctx);
			if (!key) return ctx.ui.notify("Use /login simra", "info");
			const g = await call("/grants", key);
			ctx.ui.notify(`Hosted inference: ${g.inference ? "granted" : "off"}. Connectors: ${g.connectors ? "granted" : "off"}.`, "info");
		},
	});
}
