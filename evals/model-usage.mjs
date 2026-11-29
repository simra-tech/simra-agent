/** Read a JSON response or the data fields of an SSE stream. A space after data: is optional. */
export function scanResponse(text) {
	const models = new Set();
	let usage = null;
	const bodies = text.trimStart().startsWith("{") ? [text] : text.replace(/\r\n?/g, "\n").split("\n\n").map((event) =>
		event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n"));
	for (const body of bodies) {
		let json;
		try {
			json = JSON.parse(body);
		} catch {
			continue;
		}
		const result = ["response.completed", "response.incomplete", "response.failed"].includes(json?.type) ? json.response : json;
		if (result?.model) models.add(result.model);
		if (result?.usage) usage = result.usage;
	}
	return { response_model: models.size === 1 ? [...models][0] : null, usage };
}

// Missing usage makes that direction unknown for the run. Zero is valid, including a run with no calls.
export function tokenTotals(calls) {
	function sum(chat, responses) {
		let total = 0;
		for (const { usage } of calls) {
			const count = usage?.[chat] ?? usage?.[responses];
			if (!Number.isSafeInteger(count) || count < 0) return null;
			total += count;
		}
		return total;
	}
	return { prompt: sum("prompt_tokens", "input_tokens"), completion: sum("completion_tokens", "output_tokens") };
}
