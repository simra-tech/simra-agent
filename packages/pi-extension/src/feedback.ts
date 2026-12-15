// /feedback sends a problem report or a suggestion to the Simra team, with this session's transcript if the user agrees.
// pi's /bug stays as it is: it reports to the pi developers.

import { existsSync, readFileSync, statSync } from "node:fs";
import { arch, platform, release } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { service } from "./hosted.ts";

/** Flow takes at most 20 MiB per report; the transcript gets what the other parts leave. */
const TRANSCRIPT_LIMIT = 19 * 1024 * 1024;

export function registerFeedback(pi: ExtensionAPI, versions: { simra: string; pi: string }) {
	pi.registerCommand("feedback", {
		description: "Send a problem report or a suggestion to the Simra team",
		handler: async (args, ctx) => {
			const description = args.trim() || (await ctx.ui.input("What happened, or what should change?"))?.trim();
			if (!description) return ctx.ui.notify("Feedback cancelled", "info");
			const file = ctx.sessionManager.getSessionFile();
			const size = file && existsSync(file) ? statSync(file).size : 0;
			const transcript =
				size > 0 &&
				size <= TRANSCRIPT_LIMIT &&
				(await ctx.ui.confirm(
					"Include this session?",
					"The transcript holds your prompts, the model's answers and the tool outputs. Only the Simra team reads it.",
				));
			const errors = ctx.sessionManager
				.getEntries()
				.flatMap((e) => (e.type === "message" && e.message.role === "assistant" && e.message.errorMessage ? [e.message.errorMessage] : []))
				.slice(-5);
			const form = new FormData();
			const part = (name: string, type: string, data: string) => form.append(name, new Blob([data], { type }), name);
			part("report.json", "application/json", JSON.stringify({
				description,
				simra: versions.simra,
				pi: versions.pi,
				os: `${platform()} ${release()} ${arch()}`,
				model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
				session: ctx.sessionManager.getSessionId(),
			}, null, 2));
			part("diagnostics.json", "application/json", JSON.stringify({ errors }, null, 2));
			if (transcript && file) part("session.jsonl", "application/x-ndjson", readFileSync(file, "utf8"));
			try {
				const response = await fetch(new URL(service()).origin + "/v1/bug-reports", {
					method: "POST",
					body: form,
					redirect: "error",
					signal: AbortSignal.timeout(60000),
				});
				const result = (await response.json().catch(() => undefined)) as { ok?: boolean; bug_report?: { id?: string }; error?: string } | undefined;
				if (!response.ok || result?.ok !== true || !result.bug_report?.id) throw Error(result?.error || `HTTP ${response.status}`);
				ctx.ui.notify(`Sent to the Simra team (report ${result.bug_report.id}). Thank you.`, "info");
			} catch (error) {
				ctx.ui.notify(`Could not send the report: ${(error as Error).message}. Email team@simratech.com instead.`, "error");
			}
		},
	});
}
