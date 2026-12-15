// A start without a model connects one: a Simra sign-in (an invitation on another device) or a provider API key.

import { ANALYTICS_NOTICE, analyticsOptedOut, getAnalyticsConsent, setAnalyticsConsent, telemetry } from "@simra-tech/kernel/telemetry";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { service, simraOAuth, SIMRA_MODEL } from "../pi-extension/src/hosted.ts";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { showStartupInput, showStartupSelector } from "../../node_modules/@earendil-works/pi-coding-agent/dist/cli/startup-ui.js";
import { AuthStorage } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js";

const PROVIDERS = [
	{ label: "Use my DeepSeek API key", name: "DeepSeek", provider: "deepseek", model: "deepseek-flash", keys: "https://platform.deepseek.com/api_keys", check: "https://api.deepseek.com/models" },
	{ label: "Use my OpenAI API key", name: "OpenAI", provider: "openai", model: "gpt-6.1-sol", keys: "https://platform.openai.com/api-keys", check: "https://api.openai.com/v1/models" },
];

/** Ask before any setup event. Existing model settings or an old analytics identifier are not consent. */
export async function askAnalyticsConsent(agentDir: string, options: {
	env?: NodeJS.ProcessEnv;
	select?: () => Promise<boolean | undefined>;
} = {}): Promise<void> {
	const env = { ...(options.env ?? process.env), SIMRA_CODING_AGENT_DIR: agentDir };
	if (analyticsOptedOut(env) || getAnalyticsConsent(env) !== undefined) return;
	const select = options.select ?? (() => showStartupSelector(
		SettingsManager.create(process.cwd(), agentDir, { projectTrusted: false }), ANALYTICS_NOTICE, [
			{ label: "Share usage data", value: true },
			{ label: "Don't share", value: false },
		],
	));
	try {
		const choice = await select();
		// Escape is not a choice to share: it keeps analytics off and avoids another prompt on the next launch.
		setAnalyticsConsent(choice === true, env);
	} catch {
		console.error("Could not complete analytics setup. Analytics stays off.");
	}
}

/** true when no model can run: no stored login or key, and pi finds no key in the environment or models.json. */
export async function needsModel(agentDir: string): Promise<boolean> {
	try {
		// The Simra login is a provider of the extension, which pi's runtime alone does not know. A connector-only Simra
		// login, or one for an earlier service address, gives no model.
		const stored = Object.entries(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8")) as Record<string, { inference?: boolean; service?: string }>);
		const usable = ([provider, c]: [string, { inference?: boolean; service?: string }]) =>
			provider !== SIMRA_MODEL.provider || (c.inference !== false && c.service === service());
		if (stored.some(usable)) return false;
	} catch {}
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json") });
	return runtime.getAvailableSnapshot().length === 0;
}

/** Ask the provider whether it accepts the key. Only a 401 rejects it: a 403 can come from a proxy, a region or a key scope, and a
 * network failure must not block setup either. */
export async function checkKey(url: string, key: string, fetchKey: typeof fetch = fetch): Promise<"accepted" | "rejected" | "unknown"> {
	try {
		const response = await fetchKey(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
		await response.body?.cancel();
		return response.ok ? "accepted" : response.status === 401 ? "rejected" : "unknown";
	} catch {
		return "unknown";
	}
}

/** Connect a model, then pi starts. A Simra sign-in with hosted inference makes the Simra model the default. */
export async function firstRun(agentDir: string): Promise<void> {
	telemetry.capture("setup_started");
	try {
		const settings = SettingsManager.create(process.cwd(), agentDir, { projectTrusted: false });
		const save = (provider: string, credential: object) => AuthStorage.create(join(agentDir, "auth.json")).modify(provider, async () => credential);
		while (true) {
			const choice = await showStartupSelector<typeof PROVIDERS[number] | "simra" | undefined>(settings, "Connect a model to start.", [
				{ label: "Sign in with Simra (invited; Simra pays)", value: "simra" },
				...PROVIDERS.map((p) => ({ label: p.label, value: p })),
				{ label: "Later: another provider or a subscription with /login", value: undefined },
			]);
			if (!choice) { telemetry.capture("setup_completed", { outcome: "deferred" }); return; }
			if (choice === "simra") {
				// A wrong email, a proxy page or Escape goes back to the menu, like a rejected API key.
				const cred = await simraOAuth.login({
					onPrompt: async (p) => (await showStartupInput(settings, p.message)) || "",
					onDeviceCode: (d) => console.error(`Open ${d.verificationUri} and check that the code is ${d.userCode}. Ctrl-C cancels.`),
					onAuth: (a) => console.error(a.url), onSelect: async () => undefined, onProgress: (m) => console.error(m),
				}).catch((error: Error) => {
					if (error.message !== "Simra login cancelled") console.error(`Simra sign-in failed: ${error.message}`);
					return undefined;
				});
				if (!cred) continue;
				await save("simra", { ...cred, type: "oauth" });
				if (cred.inference !== true) {
					console.error("Signed in. Your invitation covers connectors; connect a model for them.");
					continue;
				}
				settings.setDefaultModelAndProvider(SIMRA_MODEL.provider, SIMRA_MODEL.id);
				await settings.flush();
				console.error("Signed in. Simra's model is your default model now.");
				telemetry.capture("setup_completed", { outcome: "configured", provider: "simra" });
				return;
			}
			const key = await askKey(settings, choice);
			if (!key) continue;
			await save(choice.provider, { type: "api_key", key });
			settings.setDefaultModelAndProvider(choice.provider, choice.model);
			await settings.flush();
			telemetry.capture("setup_completed", { outcome: "configured", provider: choice.provider });
			return;
		}
	} catch (error) {
		telemetry.capture("setup_completed", { outcome: "error" });
		throw error;
	}
}

/** A key the provider accepted, or one it could not be asked about. Undefined goes back to the menu. */
async function askKey(settings: SettingsManager, choice: typeof PROVIDERS[number]): Promise<string | undefined> {
	let title = `Paste your ${choice.name} API key (from ${choice.keys}). Enter alone goes back:`;
	while (true) {
		const key = (await showStartupInput(settings, title))?.trim();
		if (!key) return undefined;
		const result = await checkKey(choice.check, key);
		if (result === "accepted") return key;
		if (result === "unknown") {
			console.error(`Could not reach ${choice.name} to check the key. It is saved; /login replaces it.`);
			return key;
		}
		title = `${choice.name} rejected that key. Paste a key from ${choice.keys}, or press Enter to go back:`;
	}
}
