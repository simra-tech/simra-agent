import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

export const HARNESS_DIRS = ["packages", "adapters", "technologies", "workarounds"];
const install = "/opt/simra-agent";

// Snapshot the runtime source, adapter programs and technology packs. Leave the registry empty.
// Tests, fixtures and documentation can contain worked answers. Never follow checkout symlinks.
export function harnessPayload(source, dest) {
	const mounts = {};
	const files = {};
	function visit(path) {
		for (const entry of readdirSync(join(source, path), { withFileTypes: true })) {
			const name = entry.name;
			if (name.startsWith(".") || ["fixtures", "test", "tests", "node_modules", "__pycache__"].includes(name)) continue;
			const file = join(path, name);
			if (entry.isDirectory()) {
				visit(file);
				continue;
			}
			if (!entry.isFile() || name.startsWith("test_") || name.includes(".test.")) continue;
			if (!/^packages\/[^/]+\/(?:package\.json|(?:src\/.*)?[^/]+\.ts)$/.test(file)
				&& !/^adapters\/[^/]+\/(?:adapter\.json|[^/]+\.py)$/.test(file)
				&& file !== "adapters/openroad/compact_timing.json"
				&& !/^technologies\/[^/]+\/technology\.json$/.test(file)) continue;
			const target = join(dest, file);
			mkdirSync(dirname(target), { recursive: true });
			copyFileSync(join(source, file), target);
			files[file] = createHash("sha256").update(readFileSync(target)).digest("hex");
		}
	}
	for (const root of HARNESS_DIRS) {
		const dir = join(dest, root);
		mkdirSync(dir, { recursive: true });
		mounts[dir] = join(install, root);
		if (root === "workarounds") continue;
		if (!lstatSync(join(source, root)).isDirectory()) throw new Error(`missing runtime directory ${root}`);
		visit(root);
	}
	return { mounts, files };
}

// Apply the same filter to the pinned image. A stopped container supplies its files without running image code.
export function imagePayload(engine, imageId, dest, env) {
	const source = mkdtempSync(join(dirname(dest), "image-"));
	const cli = (...args) => execFileSync(engine, args, { env, encoding: "utf8" });
	const id = cli("create", "--network", "none", "--pull", "never", imageId, "true").trim();
	try {
		for (const root of HARNESS_DIRS.filter((d) => d !== "workarounds")) cli("cp", `${id}:${install}/${root}`, source);
		return harnessPayload(source, dest);
	} finally {
		try {
			cli("rm", id);
		} finally {
			rmSync(source, { recursive: true, force: true });
		}
	}
}
