import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { buildInvocation } from "../src/environments.ts";
import { setAnalyticsConsent } from "../src/telemetry.ts";

const IMAGE_ID = `sha256:${"a".repeat(64)}`;

/** Fake podman and docker on PATH: "image inspect" prints IMAGE_ID. */
function fakeEngines(t: { after: (fn: () => void) => void }): void {
	const bin = mkdtempSync(join(tmpdir(), "simra-engines-"));
	for (const engine of ["podman", "docker"]) {
		writeFileSync(join(bin, engine), `#!/bin/sh\n[ "$1 $2" = "image inspect" ] && echo ${IMAGE_ID}\n`);
		chmodSync(join(bin, engine), 0o755);
	}
	const path = process.env.PATH;
	process.env.PATH = `${bin}${delimiter}${path}`;
	t.after(() => {
		process.env.PATH = path;
		rmSync(bin, { recursive: true, force: true });
	});
}

const request = (config: object) => ({
	name: "eda",
	config: { kind: "container", image: "eda:1", cpus: "0-1", env: { HOME: "/tmp" }, ...config } as never,
	root: "/designs/ota",
	adapterDir: "/adapters/ngspice",
	adapterCommand: ["python3", "/adapters/ngspice/adapter.py", "request.json"],
	experimentId: "e1",
});

test("project environment cannot re-enable analytics opted out by the parent", (t) => {
	fakeEngines(t);
	const dir = mkdtempSync(join(tmpdir(), "simra-env-consent-"));
	const names = ["SIMRA_CODING_AGENT_DIR", "SIMRA_NO_ANALYTICS", "DO_NOT_TRACK", "NODE_TEST_CONTEXT", "NODE_ENV"];
	const previous = names.map((name) => [name, process.env[name]] as const);
	t.after(() => {
		for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
		rmSync(dir, { recursive: true, force: true });
	});
	for (const name of names) delete process.env[name];
	process.env.SIMRA_CODING_AGENT_DIR = dir;
	setAnalyticsConsent(true);
	assert.equal(buildInvocation(request({ kind: "local" })).env.SIMRA_NO_ANALYTICS, undefined);
	assert.ok(!buildInvocation(request({})).args.includes("SIMRA_NO_ANALYTICS=1"));
	for (const optout of ["SIMRA_NO_ANALYTICS", "DO_NOT_TRACK"]) {
		process.env[optout] = "1";
		const env = { SIMRA_NO_ANALYTICS: "0", DO_NOT_TRACK: "0" };
		assert.equal(buildInvocation(request({ kind: "local", env })).env.SIMRA_NO_ANALYTICS, "1");
		const container = buildInvocation(request({ env }));
		assert.ok(container.args.includes("SIMRA_NO_ANALYTICS=1"));
		assert.ok(!container.args.includes("SIMRA_NO_ANALYTICS=0"));
		delete process.env[optout];
	}
});

test("a container environment runs podman as container root by default", (t) => {
	fakeEngines(t);
	const inv = buildInvocation(request({}));
	assert.equal(inv.command, "podman");
	assert.deepEqual(inv.args.slice(inv.args.indexOf("-u"), inv.args.indexOf("-u") + 2), ["-u", "0:0"]);
	assert.deepEqual(inv.args.slice(inv.args.indexOf(IMAGE_ID)), [IMAGE_ID, "taskset", "-c", "0-1", ...request({}).adapterCommand]);
	assert.ok(inv.args.includes("/designs/ota:/designs/ota") && inv.args.includes("/adapters/ngspice:/adapters/ngspice:ro"));
	assert.deepEqual(inv.record, { name: "eda", kind: "container", engine: "podman", image: "eda:1", image_id: IMAGE_ID, cpus: "0-1", env: { HOME: "/tmp" }, technology_dirs: [], uses_adapters: {} });
});

test("docker runs as the host user, so files keep the user's ownership", (t) => {
	fakeEngines(t);
	const inv = buildInvocation(request({ engine: "docker" }));
	assert.equal(inv.command, "docker");
	assert.equal(inv.args[inv.args.indexOf("-u") + 1], `${process.getuid?.()}:${process.getgid?.()}`);
	assert.equal(inv.record.engine, "docker");
});

test("a container environment checks the image ID and the engine", (t) => {
	fakeEngines(t);
	assert.throws(() => buildInvocation(request({ image_id: `sha256:${"b".repeat(64)}` })), /expected sha256:b/);
	assert.throws(() => buildInvocation(request({ engine: "nerdctl" })), /unknown engine "nerdctl"/);
	assert.throws(() => buildInvocation(request({ image: undefined })), /needs "image"/);
});

test("each technology directory is mounted read-only and given in SIMRA_TECHNOLOGY_DIR, in order", (t) => {
	fakeEngines(t);
	const technologyDirs = ["/project/technologies", "/simra/technologies"];
	const inv = buildInvocation({ ...request({}), technologyDirs });
	assert.ok(inv.args.includes("/project/technologies:/project/technologies:ro"));
	assert.ok(inv.args.includes("/simra/technologies:/simra/technologies:ro"));
	assert.ok(inv.args.includes("SIMRA_TECHNOLOGY_DIR=/project/technologies:/simra/technologies"));
	assert.ok(!buildInvocation(request({})).args.some((a) => a.includes("SIMRA_TECHNOLOGY_DIR")));
	const local = buildInvocation({ ...request({}), config: { kind: "local" } as never, technologyDirs: ["/simra/technologies"] });
	assert.equal(local.env.SIMRA_TECHNOLOGY_DIR, "/simra/technologies");
});

test("the adapters that an adapter uses are mounted read-only and named in SIMRA_ADAPTER_DIRS", (t) => {
	fakeEngines(t);
	const inv = buildInvocation({ ...request({}), usedAdapterDirs: { ngspice: "/simra/adapters/ngspice" } });
	assert.ok(inv.args.includes("/simra/adapters/ngspice:/simra/adapters/ngspice:ro"));
	assert.ok(inv.args.includes("SIMRA_ADAPTER_DIRS=ngspice=/simra/adapters/ngspice"));
	assert.ok(!buildInvocation(request({})).args.some((a) => a.includes("SIMRA_ADAPTER_DIRS")));
	const local = buildInvocation({ ...request({}), config: { kind: "local" } as never, usedAdapterDirs: { ngspice: "/a/ngspice" } });
	assert.equal(local.env.SIMRA_ADAPTER_DIRS, "ngspice=/a/ngspice");
});

test("the record of the environment has the technology directories and the used adapters that the adapter gets", (t) => {
	fakeEngines(t);
	const technologyDirs = ["/project/technologies", "/simra/technologies"];
	const usedAdapterDirs = { ngspice: "/simra/adapters/ngspice" };
	const local = buildInvocation({ ...request({ kind: "local" }), technologyDirs, usedAdapterDirs });
	const container = buildInvocation({ ...request({ engine: "docker" }), technologyDirs, usedAdapterDirs });
	for (const inv of [local, container]) {
		assert.deepEqual(inv.record.technology_dirs, technologyDirs);
		assert.deepEqual(inv.record.uses_adapters, usedAdapterDirs);
		assert.deepEqual(inv.record.env, { HOME: "/tmp" });
	}
	// The record and the adapter have the same value: the variable of the local process, the -e argument of the container.
	assert.equal(local.env.SIMRA_TECHNOLOGY_DIR, (local.record.technology_dirs as string[]).join(":"));
	assert.ok(container.args.includes(`SIMRA_TECHNOLOGY_DIR=${(container.record.technology_dirs as string[]).join(":")}`));
	assert.equal(container.args.filter((a) => a.startsWith("SIMRA_TECHNOLOGY_DIR=")).length, 1);
});

test("an env of the configuration that sets a variable of the runner is an error, not a record that differs from the run", (t) => {
	fakeEngines(t);
	const technologyDirs = ["/simra/technologies"];
	for (const kind of ["local", "container"]) {
		assert.throws(
			() => buildInvocation({ ...request({ kind, env: { SIMRA_TECHNOLOGY_DIR: "/custom-only" } }), technologyDirs }),
			/environment "eda": env must not set SIMRA_TECHNOLOGY_DIR\. The runner sets it from technology_dirs of the configuration/,
		);
		// Also when the runner has no directory to give: the value would reach a local adapter and no container.
		assert.throws(() => buildInvocation(request({ kind, env: { SIMRA_TECHNOLOGY_DIR: "/custom-only" } })), /env must not set SIMRA_TECHNOLOGY_DIR/);
		assert.throws(() => buildInvocation(request({ kind, env: { SIMRA_ADAPTER_DIRS: "ngspice=/other" } })), /env must not set SIMRA_ADAPTER_DIRS\. The runner sets it from uses_adapters of the adapter manifest/);
		// Negative control: another variable is passed on and recorded.
		const inv = buildInvocation({ ...request({ kind, env: { PDK_ROOT: "/pdk" } }), technologyDirs });
		assert.deepEqual(inv.record.env, { PDK_ROOT: "/pdk" });
		assert.ok(kind === "local" ? inv.env.PDK_ROOT === "/pdk" : inv.args.includes("PDK_ROOT=/pdk"));
	}
});

test("a variable of the runner in the environment of this process does not reach a local adapter", (t) => {
	const before = [process.env.SIMRA_TECHNOLOGY_DIR, process.env.SIMRA_ADAPTER_DIRS];
	process.env.SIMRA_TECHNOLOGY_DIR = "/from-the-shell";
	process.env.SIMRA_ADAPTER_DIRS = "ngspice=/from-the-shell";
	t.after(() => {
		for (const [k, name] of ["SIMRA_TECHNOLOGY_DIR", "SIMRA_ADAPTER_DIRS"].entries()) {
			if (before[k] === undefined) delete process.env[name];
			else process.env[name] = before[k];
		}
	});
	const none = buildInvocation(request({ kind: "local" }));
	assert.deepEqual([none.record.technology_dirs, none.env.SIMRA_TECHNOLOGY_DIR, none.env.SIMRA_ADAPTER_DIRS], [[], undefined, undefined]);
	// Negative control: the directories of the runner are given, and the other variables of the process are passed on.
	const some = buildInvocation({ ...request({ kind: "local" }), technologyDirs: ["/simra/technologies"] });
	assert.equal(some.env.SIMRA_TECHNOLOGY_DIR, "/simra/technologies");
	assert.equal(some.env.PATH, process.env.PATH);
});
