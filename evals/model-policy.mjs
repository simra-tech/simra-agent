// The gateway checks each decoded generation request before forwarding it. The host also checks the
// upstream identity after the stream ends. Missing evidence never qualifies a run for scoring.
export function requestCompliance(policy, call) {
	if (call.method !== "POST" || call.path !== policy.path) return "mismatch";
	if (call.request_model != null && call.request_model !== policy.model) return "mismatch";
	if (call.reasoning_effort != null && call.reasoning_effort !== policy.effort) return "mismatch";
	return call.request_model && call.reasoning_effort ? "matched" : "unverified";
}

export function modelCompliance(policy, calls) {
	if (!calls.length) return "not run";
	let verdict = "matched";
	for (const call of calls) {
		const request = requestCompliance(policy, call);
		if (request === "mismatch" || (call.response_model != null && call.response_model !== policy.model)) return "mismatch";
		if (request !== "matched" || !call.response_model || !(call.status >= 200 && call.status < 300)) verdict = "unverified";
	}
	return verdict;
}
