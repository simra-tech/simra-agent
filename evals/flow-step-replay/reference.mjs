import { existsSync } from "node:fs";
import { join } from "node:path";
import { reference, replay } from "../flow-evidence-level/reference-tools.mjs";
import { hold, original } from "../flow-repair-progress/reference.mjs";

function measure() {
	const first = hold(original);
	const stopped = first.log.includes("RSZ-0060") && !existsSync(join(original, "state_out.json"));
	const values = { endpoints: first.endpoints, buffers_of_record: first.buffers, original_ws_ns: first.wns, cause: null };
	if (!stopped) return { scorable: false, values };
	const second = hold(replay(original, "repaired", { PL_RESIZER_HOLD_MAX_BUFFER_PCT: 100 }));
	return { scorable: true, values: { ...values, cause: "buffer_count_limit", hold_buffers: second.buffers, hold_ws_ns: second.wns } };
}

reference(import.meta.url, measure);
