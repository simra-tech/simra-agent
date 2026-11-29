// Execution environments. An environment turns an adapter command into a process command line.
// "local" runs the adapter on this host. "container" runs it in a container image with podman or docker.
// In a container, the design root and the adapter directory are mounted at their host paths, so paths stay the same.
// The technology directories (technology packs, PDK data for adapters) are mounted in the same way, read-only. The
// adapter gets their paths in SIMRA_TECHNOLOGY_DIR, separated by ":", in search order. The directories of the adapters
// that an adapter uses (manifest uses_adapters) are mounted read-only too; the adapter gets them in SIMRA_ADAPTER_DIRS
// as "name=path" entries separated by ":".
// The runner alone sets these two variables. The record of the environment (experiment.json) has the directories that
// the adapter gets: technology_dirs and uses_adapters. An "env" of the configuration that sets one of them is an error.

import { execFileSync } from "node:child_process";
import type { ContainerEngine, EnvironmentConfig } from "./config.ts";
import { analyticsDisabled } from "./telemetry.ts";

export interface Invocation {
	command: string;
	args: string[];
	env: NodeJS.ProcessEnv;
	/** Facts recorded in experiment.json. */
	record: Record<string, unknown>;
}

export interface InvocationRequest {
	name: string;
	config: EnvironmentConfig;
	root: string;
	adapterDir: string;
	adapterCommand: string[];
	experimentId: string;
	/** The directories of the technology packs, in search order. */
	technologyDirs?: string[];
	/** The directories of the adapters that this adapter uses (manifest uses_adapters), by name. */
	usedAdapterDirs?: Record<string, string>;
}

export function containerImageId(engine: ContainerEngine, image: string): string {
	const id = execFileSync(engine, ["image", "inspect", "--format", "{{.Id}}", image], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();
	return id.startsWith("sha256:") ? id : `sha256:${id}`;
}

/**
 * The user in the container. Rootless podman maps container root to the host user.
 * Docker does not, so docker runs as the host user: then files in the design root keep the user's ownership.
 */
export function containerUser(engine: ContainerEngine): string {
	if (engine === "podman") return "0:0";
	return `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
}

/** The variables that the runner sets for the adapter, and where their value comes from. */
const RUNNER_VARIABLES: Record<string, string> = {
	SIMRA_TECHNOLOGY_DIR: "technology_dirs of the configuration (simra.config.json or simra.local.json)",
	SIMRA_ADAPTER_DIRS: "uses_adapters of the adapter manifest",
};

export function buildInvocation(req: InvocationRequest): Invocation {
	const { config } = req;
	const pin = config.cpus ? ["taskset", "-c", config.cpus] : [];
	const env = config.env ?? {};
	// A value of "env" for one of these variables never reached the adapter as it was written: it is an error, not a
	// record of a search path that the adapter did not get.
	for (const [name, source] of Object.entries(RUNNER_VARIABLES)) {
		if (name in env) throw new Error(`environment "${req.name}": env must not set ${name}. The runner sets it from ${source}.`);
	}
	const technologyDirs = req.technologyDirs ?? [];
	const used = Object.entries(req.usedAdapterDirs ?? {});
	const technology = {
		...(technologyDirs.length ? { SIMRA_TECHNOLOGY_DIR: technologyDirs.join(":") } : {}),
		...(used.length ? { SIMRA_ADAPTER_DIRS: used.map(([n, d]) => `${n}=${d}`).join(":") } : {}),
	};
	// A project environment must not override the user's opt-out, including in detached supervisors.
	const analyticsPolicy = analyticsDisabled() ? { SIMRA_NO_ANALYTICS: "1" } : {};
	// The record has the values that the adapter gets: the configured variables (with the opt-out, when it replaces a
	// configured value), the technology directories in search order, and the directories of the used adapters.
	const recorded = {
		env: Object.fromEntries(Object.entries(env).map(([k, v]) => [k, (analyticsPolicy as Record<string, string>)[k] ?? v])),
		technology_dirs: [...technologyDirs],
		uses_adapters: Object.fromEntries(used),
	};

	if (config.kind === "local") {
		const argv = [...pin, ...req.adapterCommand];
		// A value of these variables in the environment of this process is not passed on: the adapter gets the directories of the record.
		const inherited: NodeJS.ProcessEnv = { ...process.env };
		for (const name of Object.keys(RUNNER_VARIABLES)) delete inherited[name];
		return {
			command: argv[0],
			args: argv.slice(1),
			env: { ...inherited, ...env, ...technology, ...analyticsPolicy },
			record: { name: req.name, kind: "local", cpus: config.cpus ?? null, ...recorded },
		};
	}

	if (config.kind === "container") {
		const engine = config.engine ?? "podman";
		if (engine !== "podman" && engine !== "docker") throw new Error(`environment "${req.name}": unknown engine "${engine}"`);
		if (!config.image) throw new Error(`environment "${req.name}": container needs "image"`);
		const imageId = containerImageId(engine, config.image);
		if (config.image_id && config.image_id !== imageId) {
			throw new Error(`environment "${req.name}": image ${config.image} is ${imageId}, expected ${config.image_id}`);
		}
		const args = [
			"run",
			"--rm",
			"--network",
			"none",
			"--pull",
			"never",
			"-u",
			containerUser(engine),
			"--label",
			`simra.experiment=${req.experimentId}`,
			...Object.entries({ ...env, ...technology, ...analyticsPolicy }).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
			"-v",
			`${req.root}:${req.root}`,
			"-v",
			`${req.adapterDir}:${req.adapterDir}:ro`,
			...technologyDirs.flatMap((d) => ["-v", `${d}:${d}:ro`]),
			...used.flatMap(([, d]) => ["-v", `${d}:${d}:ro`]),
			"-w",
			req.root,
			imageId,
			...pin,
			...req.adapterCommand,
		];
		return {
			command: engine,
			args,
			env: process.env,
			record: { name: req.name, kind: "container", engine, image: config.image, image_id: imageId, cpus: config.cpus ?? null, ...recorded },
		};
	}

	throw new Error(`environment "${req.name}": unknown kind "${(config as { kind: string }).kind}"`);
}
