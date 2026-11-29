// The registry entry opensta-verilog-signed (workarounds/openroad/any.json) against the timing tool itself.
// 1. Without a tool: the entry does not give one fixed exit code for the failure. It names an observed exit code 1
//    and an observed exit code 0, and its symptom says that the exit code does not show the failure.
// 2. In the container: each build of `sta` in the image reads a small gate-level netlist with the keyword 'signed'
//    (two buffers; the Liberty file and the netlist are made here, no PDK file). A build that stops at the
//    declaration gives no slack line, with each of two calls: `sta -exit <script>`, and `source <script>` on
//    standard input. The exit code of each observed call must be in the evidence of the entry, as
//    "OpenSTA <version> ... '<call>' ... exit code <n>". Negative control: the same netlist without the keyword
//    gives a slack line and the exit code 0 in each build.
// Case 2 runs only with SIMRA_TEST_IMAGE, an image with OpenSTA (optional: SIMRA_TEST_ENGINE podman or docker,
// default podman). A skipped case is reported by the test runner as skipped: that check did not run.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const skip = !process.env.SIMRA_TEST_IMAGE && "SIMRA_TEST_IMAGE is not set";
const engine = process.env.SIMRA_TEST_ENGINE ?? "podman";
const registry = JSON.parse(readFileSync(new URL("../workarounds/openroad/any.json", import.meta.url), "utf8"));
const entry = registry.entries.find((e) => e.id === "opensta-verilog-signed");

const LIBERTY = `library (tiny) {
  delay_model : table_lookup;
  time_unit : "1ns";
  voltage_unit : "1V";
  current_unit : "1mA";
  capacitive_load_unit (1, pf);
  pulling_resistance_unit : "1kohm";
  leakage_power_unit : "1nW";
  cell (BUF) {
    area : 1;
    pin (A) { direction : input; capacitance : 0.001; }
    pin (Y) {
      direction : output;
      function : "A";
      timing () {
        related_pin : "A";
        timing_sense : positive_unate;
        cell_rise (scalar) { values ("0.1"); }
        cell_fall (scalar) { values ("0.1"); }
        rise_transition (scalar) { values ("0.05"); }
        fall_transition (scalar) { values ("0.05"); }
      }
    }
  }
}
`;
const netlist = (signed) => `module top (x, y);
  input ${signed}[1:0] x;
  output ${signed}[1:0] y;
  BUF u0 (.A(x[0]), .Y(y[0]));
  BUF u1 (.A(x[1]), .Y(y[1]));
endmodule
`;
const script = (name) => `read_liberty tiny.lib
read_verilog ${name}.v
link_design top
create_clock -name clk -period 1
set_input_delay 0 -clock clk [get_ports x*]
set_output_delay 0 -clock clk [get_ports y*]
report_wns -digits 3
`;
// For each build of sta (the one on PATH, and the one in the directory that the librelane launcher puts first in
// PATH; each one once, by its real path) and each netlist: the version, and for each call the exit code, the number
// of syntax error lines and the number of slack lines, as one line of JSON for each call.
const PROBE = `
launcher=$(command -v librelane || true)
first=$( [ -n "$launcher" ] && sed -n 's/^export PATH=\\([^:]*\\):.*/\\1/p' "$launcher" | head -1 )
first=$(eval echo "$first")
seen=""
for sta in $(command -v sta) "$first/sta"; do
  [ -x "$sta" ] || continue
  real=$(readlink -f "$sta")
  case " $seen " in *" $real "*) continue;; esac
  seen="$seen $real"
  version=$("$sta" -version)
  for name in signed plain; do
    "$sta" -no_splash -exit $name.tcl > log 2>&1; code=$?
    echo "{\\"version\\": \\"$version\\", \\"netlist\\": \\"$name\\", \\"call\\": \\"sta -exit <script>\\", \\"exit\\": $code, \\"errors\\": $(grep -c 'syntax error' log), \\"slack\\": $(grep -c '^wns\\|^worst slack' log)}"
    echo "source $name.tcl" | "$sta" -no_splash > log 2>&1; code=$?
    echo "{\\"version\\": \\"$version\\", \\"netlist\\": \\"$name\\", \\"call\\": \\"source <script> on standard input\\", \\"exit\\": $code, \\"errors\\": $(grep -c 'syntax error' log), \\"slack\\": $(grep -c '^wns\\|^worst slack' log)}"
  done
done
`;

test("registry entry opensta-verilog-signed: the exit code is not given as one fixed value", () => {
	assert.ok(entry, "workarounds/openroad/any.json has no entry opensta-verilog-signed");
	assert.doesNotMatch(entry.symptom, /the exit code is 0\./, "the symptom gives one fixed exit code");
	assert.match(entry.symptom, /exit code does not show/);
	assert.match(entry.evidence, /exit code 1/);
	assert.match(entry.evidence, /exit code 0/);
	// The rule of the entry stays: a timing step without slack lines is not run.
	assert.match(entry.symptom, /no slack line/);
	assert.match(entry.workaround, /not run, not passed/);
});

test("OpenSTA in the image: a netlist with 'signed' gives no slack line, and each observed exit code is in the registry", { skip }, (t) => {
	// The real path: on macOS, tmpdir() is under the /var link, which a container engine VM may not have.
	const root = mkdtempSync(join(realpathSync(tmpdir()), "simra-opensta-signed-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, "tiny.lib"), LIBERTY);
	for (const [name, word] of [["signed", "signed "], ["plain", ""]]) {
		writeFileSync(join(root, `${name}.v`), netlist(word));
		writeFileSync(join(root, `${name}.tcl`), script(name));
	}
	const out = execFileSync(engine, ["run", "--rm", "--network", "none", "--cpus", "2", "-v", `${root}:/work`, "-w", "/work",
		"--entrypoint", "", process.env.SIMRA_TEST_IMAGE, "bash", "-lc", PROBE], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	const calls = out.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
	assert.ok(calls.length >= 4, `no build of sta ran in the image: ${out}`);
	let stopped = 0;
	for (const c of calls) {
		const what = `OpenSTA ${c.version}, ${c.call}, ${c.netlist} netlist`;
		if (c.netlist === "plain") {
			// Negative control: without the keyword, each build gives a slack line and the exit code 0.
			assert.deepEqual([c.errors, c.slack, c.exit], [0, 1, 0], what);
			continue;
		}
		if (c.errors === 0) {
			// A build that accepts the keyword.
			assert.deepEqual([c.slack, c.exit], [1, 0], what);
			continue;
		}
		stopped += 1;
		assert.equal(c.slack, 0, `${what}: a slack line after the syntax error`);
		const version = c.version.replaceAll(".", "\\.");
		const observed = new RegExp(`OpenSTA ${version}[^;]*'${c.call}'[^;]*exit code ${c.exit}\\b`);
		assert.match(entry.evidence, observed, `${what}: the exit code ${c.exit} of this call is not in the evidence of the registry entry`);
		t.diagnostic(`${what}: exit code ${c.exit}, no slack line`);
	}
	if (stopped === 0) t.diagnostic("no build of sta in this image stops at the keyword 'signed': the failure case did not run");
});
