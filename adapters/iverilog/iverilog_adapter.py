#!/usr/bin/env python3
"""Icarus Verilog adapter for Simra Agent (contract simra.adapter/0).

Usage: iverilog_adapter.py <request.json>

Operation "vectors": run a Verilog model on vectors and give one row for each vector. Inputs:
  bench      the bench of the block: a JSON file relative to the design root, or the object itself. It says how a
             model of the block is driven (see BENCH below).
  vectors    a directory (each *.json file in it, not the directories in it), a vector file, or a list of both
  sources    optional; the Verilog files of the model, in the place of "sources" of the bench (for example a netlist)
  model      optional (default "reference"): what the sources are, for example "netlist". It is the role of the
             source files in the record.
  libs       optional; Verilog files that the model needs and that are not the model (for example the cell models of
             a standard-cell library). Environment variables such as $PDK_ROOT are expanded.
  timeout_s  optional (default 60): the time limit of the simulation of one vector

BENCH (schema simra.vector_bench/0):
  top        the top module of the model
  clock      the clock input, or null for a block without a clock
  reset      optional: {"name", "active" (0 or 1), "cycles" (default 2)}. The bench holds the reset active for this
             many clock edges before each vector.
  inputs     [{"name", "width", "signed" (default false), "domain" (optional [low, high])}]
  outputs    [{"name", "width", "signed" (default false)}]
  sources    the Verilog files of the reference model, relative to the design root
  max_cycles optional (default 4096): the longest vector

A vector file is JSON: {"id", "clause", "stimulus", "expected"}.
  stimulus   {"cycles": [{"<input>": value, ...}, ...]}, or {"file", "sha256"} for a JSON file with "cycles". One
             entry for each clock cycle. An input that an entry does not name keeps its value (0 before the first
             entry). The reset can be named as an input: it keeps the value that the entry gives.
  expected   {"cycles": [{"<output>": value, ...} or null, ...]}. Entry k holds the outputs of cycle k. An output
             that an entry does not name is not compared.
A value is an integer, or a text "0x..." or "0b...".

Timing of a cycle: the inputs of cycle k change at a falling clock edge, the model takes them at the next rising
edge, and the outputs of cycle k are read at the falling edge after it. For a block without a clock, the outputs are
read 5 time units after the inputs change.

Each vector gets a row: "pass" (each compared output has the expected value), "fail" (a difference; the row has
the first one) or "not_run" (with the reason: the file cannot be read, no expected output, a value outside the
input domain, the simulation did not end). A vector without a result is "not_run"; it is never left out and never a
pass. A value outside the input domain is never cut to the width.

Measurements: vectors, vectors_run, vectors_passed, vectors_not_run, vectors_failed. vectors_failed has no value
when no vector was given or when a vector did not run: a requirement "vectors_failed <= 0" cannot pass then.
Output: work/vectors.json (role "vectors", schema simra.vector_rows/0): the rows, each with the observed outputs.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time

CONTRACT = "simra.adapter/0"
BENCH_SCHEMA = "simra.vector_bench/0"
ROWS_SCHEMA = "simra.vector_rows/0"
MAX_CYCLES = 4096
CYCLE_LIMIT = 1 << 20
RESERVED_ROLES = {"deck", "technology", "model", "vector", "stimulus", "bench", "library"}
NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_$]*$")
MAX_REPORT_LINES = 40


class BenchError(Exception):
    pass


class VectorError(Exception):
    """A vector that cannot run. The message is the reason of its row."""


def display(path, root):
    rel = os.path.relpath(os.path.realpath(path), os.path.realpath(root))
    return path if rel.startswith("..") else rel


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def measured(value, source=None):
    return {"value": value, "unit": "", "status": "measured", "source": source}


def no_value(status, reason):
    return {"value": None, "unit": "", "status": status, "source": None, "reason": reason}


def error(message, source="adapter"):
    return {"severity": "error", "message": message, "source": source}


def failure(message, tool=None):
    return {"contract": CONTRACT, "status": "failed", "tool": tool or {"name": "iverilog", "version": None}, "input_files": None,
            "outputs": [], "measurements": {"vectors_failed": no_value("failed", "the vectors did not run: " + message)},
            "diagnostics": [error(message)]}


# The bench.

def port(entry, what):
    if not isinstance(entry, dict) or not isinstance(entry.get("name"), str) or not NAME.match(entry["name"]):
        raise BenchError("each entry of {} needs a name (a Verilog identifier)".format(what))
    width = entry.get("width", 1)
    if isinstance(width, bool) or not isinstance(width, int) or not 1 <= width <= 4096:
        raise BenchError("{} {}: width must be an integer from 1 to 4096".format(what, entry["name"]))
    signed = entry.get("signed", False)
    if not isinstance(signed, bool):
        raise BenchError("{} {}: signed must be true or false".format(what, entry["name"]))
    low, high = (-(1 << (width - 1)), (1 << (width - 1)) - 1) if signed else (0, (1 << width) - 1)
    domain = entry.get("domain")
    if domain is not None:
        if (not isinstance(domain, list) or len(domain) != 2 or any(isinstance(d, bool) or not isinstance(d, int) for d in domain)
                or domain[0] > domain[1] or domain[0] < low or domain[1] > high):
            raise BenchError("{} {}: domain must be [low, high] inside the range of the port ({} to {})".format(what, entry["name"], low, high))
        low, high = domain
    return {"name": entry["name"], "width": width, "signed": signed, "low": low, "high": high}


def read_bench(bench):
    """The checked bench: top, clock, reset, inputs, outputs, sources, max_cycles. It raises BenchError."""
    if not isinstance(bench, dict):
        raise BenchError("the bench must be a JSON object")
    if bench.get("schema") not in (None, BENCH_SCHEMA):
        raise BenchError("the bench has the schema {}, expected {}".format(bench.get("schema"), BENCH_SCHEMA))
    top = bench.get("top")
    if not isinstance(top, str) or not NAME.match(top):
        raise BenchError("the bench needs top: the top module of the model")
    clock = bench.get("clock")
    if clock is not None and (not isinstance(clock, str) or not NAME.match(clock)):
        raise BenchError("clock must be the name of the clock input, or null")
    if not isinstance(bench.get("inputs"), list) or not bench["inputs"]:
        raise BenchError("the bench needs inputs: [{name, width, signed, domain}]")
    if not isinstance(bench.get("outputs"), list) or not bench["outputs"]:
        raise BenchError("the bench needs outputs: [{name, width, signed}]")
    inputs = [port(p, "input") for p in bench["inputs"]]
    outputs = [port(p, "output") for p in bench["outputs"]]
    reset = bench.get("reset")
    if reset is not None:
        if not isinstance(reset, dict) or not isinstance(reset.get("name"), str) or not NAME.match(reset["name"]) or reset.get("active") not in (0, 1):
            raise BenchError("reset must be {name, active (0 or 1), cycles}")
        cycles = reset.get("cycles", 2)
        if isinstance(cycles, bool) or not isinstance(cycles, int) or not 1 <= cycles <= 1000:
            raise BenchError("reset.cycles must be an integer from 1 to 1000")
        if clock is None:
            raise BenchError("a reset needs a clock: a block without a clock has no reset in the bench")
        reset = {"name": reset["name"], "active": reset["active"], "cycles": cycles}
    names = [p["name"] for p in inputs + outputs] + ([clock] if clock else []) + ([reset["name"]] if reset else [])
    if len(set(names)) != len(names):
        raise BenchError("a port name is used more than once in the bench (the clock and the reset are not listed in inputs)")
    sources = bench.get("sources", [])
    if not isinstance(sources, list) or any(not isinstance(s, str) or not s for s in sources):
        raise BenchError("sources must be a list of Verilog files")
    limit = bench.get("max_cycles", MAX_CYCLES)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= CYCLE_LIMIT:
        raise BenchError("max_cycles must be an integer from 1 to {}".format(CYCLE_LIMIT))
    return {"top": top, "clock": clock, "reset": reset, "inputs": inputs, "outputs": outputs, "sources": sources, "max_cycles": limit}


def input_ports(bench):
    """The ports that the stimulus drives, most significant first in the stimulus word: the reset, then the inputs."""
    reset = bench["reset"]
    first = [{"name": reset["name"], "width": 1, "signed": False, "low": 0, "high": 1}] if reset else []
    return first + bench["inputs"]


def testbench(bench):
    """The Verilog test bench of a bench: it applies one stimulus word for each cycle and writes one output word."""
    ins = input_ports(bench)
    outs = bench["outputs"]
    iw = sum(p["width"] for p in ins)
    ow = sum(p["width"] for p in outs)
    conns, at = [], iw
    for p in ins:
        at -= p["width"]
        conns.append("        .{}(in_word[{}:{}])".format(p["name"], at + p["width"] - 1, at))
    at = ow
    for p in outs:
        at -= p["width"]
        conns.append("        .{}(out_word[{}:{}])".format(p["name"], at + p["width"] - 1, at))
    if bench["clock"]:
        conns.insert(0, "        .{}(clk)".format(bench["clock"]))
    reset = bench["reset"]
    # The word during the reset: the reset is active and every input is 0.
    start = "{}'d0".format(iw)
    if reset and reset["active"] == 1:
        start = "{{1'b1, {}'d0}}".format(iw - 1) if iw > 1 else "1'b1"
    lines = [
        "// Test bench of the Simra iverilog adapter (operation vectors). It is made from the bench of the block.",
        "`timescale 1ns/1ps",
        "module simra_vector_tb;",
        "    reg clk = 0;",
        "    reg [{}:0] in_word;".format(iw - 1),
        "    wire [{}:0] out_word;".format(ow - 1),
        "    reg [{}:0] stim [0:{}];".format(iw - 1, bench["max_cycles"] - 1),
        "    reg [8*1024-1:0] stim_file, out_file;",
        "    integer n, k, f;",
        "    {} dut (".format(bench["top"]),
        ",\n".join(conns),
        "    );",
        "    always #5 clk = ~clk;",
        "    initial begin",
        "        if (!$value$plusargs(\"stim=%s\", stim_file) || !$value$plusargs(\"out=%s\", out_file) || !$value$plusargs(\"cycles=%d\", n)) begin",
        "            $display(\"SIMRA_BENCH_ERROR: give +stim, +out and +cycles\");",
        "            $finish;",
        "        end",
        "        $readmemh(stim_file, stim, 0, n - 1);",
        "        f = $fopen(out_file, \"w\");",
        "        in_word = {};".format(start),
    ]
    if bench["clock"]:
        if reset:
            lines.append("        repeat ({}) @(posedge clk);".format(reset["cycles"]))
        lines += [
            "        @(negedge clk);",
            "        for (k = 0; k < n; k = k + 1) begin",
            "            in_word = stim[k];",
            "            @(posedge clk);",
            "            @(negedge clk);",
            "            $fdisplay(f, \"%b\", out_word);",
            "        end",
        ]
    else:
        lines += [
            "        for (k = 0; k < n; k = k + 1) begin",
            "            in_word = stim[k];",
            "            #5 $fdisplay(f, \"%b\", out_word);",
            "            #5;",
            "        end",
        ]
    lines += ["        $fclose(f);", "        $display(\"SIMRA_BENCH_DONE %0d\", n);", "        $finish;", "    end", "endmodule", ""]
    return "\n".join(lines)


# The vectors.

def integer(value, what):
    """An integer from a JSON value: an integer, or a text "0x..." or "0b..."."""
    if isinstance(value, bool):
        raise VectorError("{}: {} is not a number".format(what, json.dumps(value)))
    if isinstance(value, int):
        return value
    if isinstance(value, str) and re.match(r"^-?0[xX][0-9a-fA-F_]+$|^-?0[bB][01_]+$|^-?[0-9]+$", value.strip()):
        return int(value.strip().replace("_", ""), 0)
    raise VectorError("{}: {} is not an integer (give an integer, or a text 0x... or 0b...)".format(what, json.dumps(value)))


def cycles_of(value, what):
    if not isinstance(value, dict) or not isinstance(value.get("cycles"), list):
        raise VectorError("{} must be {{\"cycles\": [...]}}".format(what))
    return value["cycles"]


def stimulus_words(bench, cycles):
    """One stimulus word (an integer) for each cycle. It raises VectorError for a value outside the input domain."""
    ports = input_ports(bench)
    by_name = {p["name"]: p for p in ports}
    reset = bench["reset"]
    state = {p["name"]: 0 for p in ports}
    if reset:
        state[reset["name"]] = 1 - reset["active"]
    if not cycles:
        raise VectorError("the stimulus has no cycle")
    if len(cycles) > bench["max_cycles"]:
        raise VectorError("the stimulus has {} cycles; the bench allows {} (max_cycles)".format(len(cycles), bench["max_cycles"]))
    words = []
    for k, entry in enumerate(cycles):
        if entry is None:
            entry = {}
        if not isinstance(entry, dict):
            raise VectorError("stimulus cycle {}: an entry is an object {{input: value}}".format(k))
        for name, raw in entry.items():
            p = by_name.get(name)
            if p is None:
                raise VectorError("stimulus cycle {}: {} is not an input of the bench (the inputs are {})".format(k, name, ", ".join(by_name)))
            value = integer(raw, "stimulus cycle {} {}".format(k, name))
            if not p["low"] <= value <= p["high"]:
                raise VectorError("outside the input domain: stimulus cycle {} gives {} = {}; the domain of the bench is {} to {}. "
                                  "A vector outside the specified input domain is not a proof.".format(k, name, value, p["low"], p["high"]))
            state[name] = value
        word = 0
        for p in ports:
            word = (word << p["width"]) | (state[p["name"]] & ((1 << p["width"]) - 1))
        words.append(word)
    return words


def expected_values(bench, cycles, count):
    """For each cycle, {output: integer} of the values to compare. It raises VectorError for an expectation that compares nothing."""
    by_name = {p["name"]: p for p in bench["outputs"]}
    if len(cycles) > count:
        raise VectorError("the expected output has {} cycles; the stimulus has {}".format(len(cycles), count))
    out, compared = [], 0
    for k, entry in enumerate(cycles):
        values = {}
        if entry is not None and not isinstance(entry, dict):
            raise VectorError("expected cycle {}: an entry is an object {{output: value}} or null".format(k))
        for name, raw in (entry or {}).items():
            p = by_name.get(name)
            if p is None:
                raise VectorError("expected cycle {}: {} is not an output of the bench (the outputs are {})".format(k, name, ", ".join(by_name)))
            if raw is None:
                continue
            value = integer(raw, "expected cycle {} {}".format(k, name))
            if not p["low"] <= value <= p["high"]:
                raise VectorError("expected cycle {} gives {} = {}; the output has the range {} to {}".format(k, name, value, p["low"], p["high"]))
            values[name] = value
            compared += 1
        out.append(values)
    if compared == 0:
        raise VectorError("the expected output names no value: a vector without an expected output proves nothing")
    return out


def read_record(path):
    """The JSON object of a vector file. It raises VectorError."""
    try:
        with open(path) as f:
            record = json.load(f)
    except ValueError as e:
        raise VectorError("the vector file is not valid JSON: {}".format(e))
    if not isinstance(record, dict):
        raise VectorError("the vector file is not a JSON object")
    return record


def load_vector(record, root):
    """(stimulus cycles, expected cycles, files): the cycles of a vector record, and the stimulus file when it has one."""
    files = []
    stimulus = record.get("stimulus")
    if isinstance(stimulus, dict) and "file" in stimulus:
        name = stimulus["file"]
        target = name if isinstance(name, str) and os.path.isabs(name) else os.path.join(root, str(name))
        if not isinstance(name, str) or not os.path.isfile(target):
            raise VectorError("the stimulus file {} is not there".format(name))
        digest = sha256(target)
        files.append({"path": display(target, root), "sha256": digest, "bytes": os.path.getsize(target), "role": "stimulus"})
        if stimulus.get("sha256") != digest:
            raise VectorError("the stimulus file {} does not have the sha256 of the vector record".format(name))
        try:
            with open(target) as f:
                stimulus = json.load(f)
        except ValueError as e:
            raise VectorError("the stimulus file {} is not valid JSON: {}".format(name, e))
    cycles = cycles_of(stimulus, "stimulus")
    if record.get("expected") is None:
        raise VectorError("no expected output: a vector without an expected output proves nothing")
    return cycles, cycles_of(record["expected"], "expected"), files


def decode(bench, line):
    """{output: integer, or "x" for a value with unknown bits} of one output word (a text of 0, 1, x and z)."""
    values, at = {}, 0
    for p in bench["outputs"]:
        bits = line[at:at + p["width"]]
        at += p["width"]
        if len(bits) != p["width"] or re.search(r"[^01]", bits):
            values[p["name"]] = "x"
            continue
        value = int(bits, 2)
        if p["signed"] and value >= 1 << (p["width"] - 1):
            value -= 1 << p["width"]
        values[p["name"]] = value
    return values


def compare(bench, expected, lines):
    """(status, got, compared, differences, first): the comparison of the output words with the expected values."""
    got = [decode(bench, line.strip()) for line in lines]
    compared, differences, first = 0, 0, None
    for k, values in enumerate(expected):
        for name, value in values.items():
            compared += 1
            seen = got[k][name] if k < len(got) else None
            if seen != value:
                differences += 1
                if first is None:
                    first = {"cycle": k, "output": name, "expected": value, "got": seen}
    return ("fail" if differences else "pass"), got, compared, differences, first


def vector_files(root, value):
    """The vector files of the input "vectors": each *.json file of a directory (sorted), or a file. (paths, missing)."""
    entries = value if isinstance(value, list) else [value]
    paths, missing = [], []
    for entry in entries:
        if not isinstance(entry, str) or not entry:
            missing.append(json.dumps(entry))
            continue
        path = entry if os.path.isabs(entry) else os.path.join(root, entry)
        if os.path.isdir(path):
            paths += [os.path.join(path, n) for n in sorted(os.listdir(path)) if n.endswith(".json") and os.path.isfile(os.path.join(path, n))]
        elif os.path.isfile(path):
            paths.append(path)
        else:
            missing.append(entry)
    return paths, missing


def tool_environment(vvp):
    """The environment of vvp: the lib directory next to its bin directory is added to the library path."""
    env = dict(os.environ)
    real = shutil.which(vvp)
    lib = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(real))), "lib") if real else None
    if lib and os.path.isdir(lib):
        env["LD_LIBRARY_PATH"] = lib + (":" + env["LD_LIBRARY_PATH"] if env.get("LD_LIBRARY_PATH") else "")
    return env


def run(argv, cwd, log, env, timeout):
    """(exit code or None, runtime, timed out) of a command; its output goes to the log file."""
    start = time.time()
    try:
        with open(log, "w") as out:
            done = subprocess.run(argv, cwd=cwd, stdout=out, stderr=subprocess.STDOUT, env=env, timeout=timeout)
        return done.returncode, round(time.time() - start, 3), False
    except subprocess.TimeoutExpired:
        return None, round(time.time() - start, 3), True
    except OSError as e:
        with open(log, "a") as out:
            out.write("could not start {}: {}\n".format(argv[0], e))
        return None, round(time.time() - start, 3), False


def tool_version(iverilog, env):
    try:
        text = subprocess.run([iverilog, "-V"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, timeout=30).stdout.decode("utf8", "replace")
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"Icarus Verilog version (\S+(?: \([^)]*\))*)", text)
    return m.group(1) if m else None


def measurements_of(rows, shown):
    count = lambda status: sum(1 for r in rows if r["status"] == status)  # noqa: E731
    not_run = [r["id"] for r in rows if r["status"] == "not_run"]
    m = {
        "vectors": measured(len(rows), shown),
        "vectors_run": measured(len(rows) - len(not_run), shown),
        "vectors_passed": measured(count("pass"), shown),
        "vectors_not_run": measured(len(not_run), shown),
    }
    if not rows:
        m["vectors_failed"] = no_value("missing", "no vector was given: a run of zero vectors shows nothing")
    elif not_run:
        m["vectors_failed"] = no_value("failed", "{} of {} vectors did not run ({}); {} of the others failed".format(
            len(not_run), len(rows), ", ".join(not_run[:8]) + (" ..." if len(not_run) > 8 else ""), count("fail")))
    else:
        m["vectors_failed"] = measured(count("fail"), shown)
    return m


def report_line(row):
    head = "{} {}{}".format(row["status"].replace("_", " "), row["id"], " clause {}".format(row["clause"]) if row.get("clause") else "")
    if row["status"] == "fail":
        d = row["first_difference"]
        return "{}: cycle {} {} expected {} got {} ({} of {} values differ)".format(head, d["cycle"], d["output"], d["expected"], d["got"], row["differences"], row["compared"])
    if row["status"] == "not_run":
        return "{}: {}".format(head, row["reason"])
    return "{}: {} values over {} cycles".format(head, row["compared"], row["cycles"])


def vectors(request):
    root, work = request["root"], request["work_dir"]
    inputs = request.get("inputs") or {}
    iverilog = os.environ.get("SIMRA_IVERILOG", "iverilog")
    vvp = os.environ.get("SIMRA_VVP", "vvp")
    env = tool_environment(vvp)
    tool = {"name": "iverilog", "version": tool_version(iverilog, env)}
    files, complete, diagnostics, commands = [], True, [], []

    def add(path, role):
        entry = {"path": display(path, root), "sha256": sha256(path), "bytes": os.path.getsize(path), "role": role}
        files.append(entry)
        return entry

    model = inputs.get("model", "reference")
    outputs, compile_files = [], []

    paths, missing = vector_files(root, inputs.get("vectors", []))
    rows = []
    for name in missing:
        complete = False
        rows.append({"id": os.path.splitext(os.path.basename(name))[0], "file": name, "sha256": None, "clause": None, "status": "not_run",
                     "reason": "the vector file {} is not there".format(name)})
    records = []
    for path in paths:
        shown = display(path, root)
        row = {"id": os.path.splitext(os.path.basename(path))[0], "file": shown, "sha256": None, "clause": None, "status": "not_run", "reason": None}
        rows.append(row)
        try:
            row["sha256"] = add(path, "vector")["sha256"]
            record = read_record(path)
            if isinstance(record.get("id"), str) and record["id"]:
                row["id"] = record["id"]
            if isinstance(record.get("clause"), str):
                row["clause"] = record["clause"]
            records.append((row, record))
        except OSError as e:
            complete = False
            row["reason"] = str(e)
        except VectorError as e:
            row["reason"] = str(e)

    def finish(compiled, top, inputs_complete):
        os.makedirs(work, exist_ok=True)
        table = os.path.join(work, "vectors.json")
        with open(table, "w") as f:
            json.dump({"schema": ROWS_SCHEMA, "model": model, "top": top,
                       "sources": [f for f in files if f["role"] == model], "rows": rows}, f, indent=1)
        shown = display(table, root)
        for row in rows:
            if row["status"] == "not_run":
                diagnostics.append({"severity": "warning", "message": "vector {} did not run: {}".format(row["id"], row["reason"]), "source": row["file"]})
        report = [report_line(r) for r in sorted(rows, key=lambda r: {"fail": 0, "not_run": 1, "pass": 2}[r["status"]])]
        if len(report) > MAX_REPORT_LINES:
            report = report[:MAX_REPORT_LINES] + ["... {} more rows: see {}".format(len(rows) - MAX_REPORT_LINES, shown)]
        report.insert(0, "model {} ({}), top {}: {} vectors, {} pass, {} fail, {} not run".format(
            model, ", ".join(display(p, root) for p in compile_files if p), top or "unknown", len(rows),
            sum(1 for r in rows if r["status"] == "pass"), sum(1 for r in rows if r["status"] == "fail"), sum(1 for r in rows if r["status"] == "not_run")))
        out_entries = [{"path": display(table, root), "sha256": sha256(table), "bytes": os.path.getsize(table), "role": "vectors"}]
        out_entries += [{"path": display(p, root), "sha256": sha256(p), "bytes": os.path.getsize(p)} for p in outputs]
        return {"contract": CONTRACT, "status": "completed" if compiled else "failed", "tool": tool, "commands": commands,
                "input_files": {"complete": inputs_complete, "files": files}, "outputs": out_entries,
                "measurements": measurements_of(rows, shown), "diagnostics": diagnostics, "report": report}

    def cannot_run(message):
        diagnostics.append(error(message))
        for row in rows:
            if not row["reason"]:
                row["reason"] = message
        return finish(False, None, False)

    bench_in = inputs.get("bench")
    if isinstance(bench_in, str) and bench_in:
        bench_path = bench_in if os.path.isabs(bench_in) else os.path.join(root, bench_in)
        if not os.path.isfile(bench_path):
            return cannot_run("the bench {} is not there".format(bench_in))
        try:
            add(bench_path, "bench")
            with open(bench_path) as f:
                bench_in = json.load(f)
        except OSError as e:
            return cannot_run("the bench {} cannot be read: {}".format(bench_in, e))
        except ValueError as e:
            return cannot_run("the bench {} is not valid JSON: {}".format(inputs["bench"], e))
    elif not isinstance(bench_in, dict):
        return cannot_run("input 'bench' is required: the bench file of the block, or the bench object")
    try:
        bench = read_bench(bench_in)
    except BenchError as e:
        return cannot_run("bench: {}".format(e))
    if not isinstance(model, str) or not re.match(r"^[a-z][a-z0-9_]*$", model) or model in RESERVED_ROLES:
        return cannot_run("input 'model' must be a short name in lower case, for example reference or netlist (not {})".format(", ".join(sorted(RESERVED_ROLES))))
    sources = inputs.get("sources", bench["sources"])
    if not isinstance(sources, list) or not sources or any(not isinstance(s, str) or not s for s in sources):
        return cannot_run("no model: give the Verilog files in 'sources' of the bench or of the inputs")
    libs = inputs.get("libs", [])
    if not isinstance(libs, list) or any(not isinstance(s, str) or not s for s in libs):
        return cannot_run("input 'libs' must be a list of Verilog files")
    timeout = inputs.get("timeout_s", 60)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or timeout <= 0:
        return cannot_run("input 'timeout_s' must be a positive number")
    if "vectors" not in inputs:
        return cannot_run("input 'vectors' is required: a directory of vector files, a vector file, or a list")

    for name, role in [(s, model) for s in sources] + [(os.path.expandvars(s), "library") for s in libs]:
        path = name if os.path.isabs(name) else os.path.join(root, name)
        if not os.path.isfile(path):
            complete = False
            diagnostics.append(error("the {} file {} is not there".format("library" if role == "library" else model, name)))
            continue
        add(path, role)
        compile_files.append(path)

    loaded = []
    for row, record in records:
        try:
            cycles, expected_cycles, read = load_vector(record, root)
            files.extend(read)
            words = stimulus_words(bench, cycles)
            expected = expected_values(bench, expected_cycles, len(words))
            loaded.append((row, words, expected))
        except VectorError as e:
            row["reason"] = str(e)
    ids = [r["id"] for r in rows]
    for row in rows:
        if ids.count(row["id"]) > 1 and row["status"] == "not_run" and row["reason"] is None:
            row["reason"] = "the id {} is used by more than one vector file".format(row["id"])
    loaded = [item for item in loaded if item[0]["reason"] is None]

    os.makedirs(work, exist_ok=True)
    tb = os.path.join(work, "simra_vector_tb.v")
    with open(tb, "w") as f:
        f.write(testbench(bench))
    outputs.append(tb)
    compiled = False
    compile_log = os.path.join(work, "compile.log")
    missing_model = len(compile_files) != len(sources) + len(libs)
    if not missing_model:
        argv = [iverilog, "-g2012", "-s", "simra_vector_tb", "-o", os.path.join(work, "sim.vvp"), tb] + compile_files
        code, runtime, _ = run(argv, root, compile_log, env, 600)
        commands.append({"argv": argv, "exit_code": code, "runtime_s": runtime})
        outputs.append(compile_log)
        compiled = code == 0
        if not compiled:
            with open(compile_log, errors="replace") as f:
                text = [line.rstrip() for line in f if line.strip()]
            diagnostics.append(error("the model did not compile (iverilog exit code {})".format(code), display(compile_log, root)))
            diagnostics.extend(error(line[:300], display(compile_log, root)) for line in text[:8])
    reason = None if compiled else "a file of the model is not there: the vector did not run" if missing_model else "the model did not compile: the vector did not run"
    for n, (row, words, expected) in enumerate(loaded, 1):
        row["cycles"] = len(words)
        if not compiled:
            row["reason"] = reason
            continue
        stem = "v{:04d}".format(n)
        digits = (sum(p["width"] for p in input_ports(bench)) + 3) // 4
        with open(os.path.join(work, stem + ".stim"), "w") as f:
            f.write("".join("{:0{}x}\n".format(w, digits) for w in words))
        out_file = os.path.join(work, stem + ".out")
        if os.path.exists(out_file):
            os.remove(out_file)
        argv = [vvp, "-n", "sim.vvp", "+stim={}.stim".format(stem), "+out={}.out".format(stem), "+cycles={}".format(len(words))]
        log = os.path.join(work, stem + ".log")
        code, runtime, timed_out = run(argv, work, log, env, timeout)
        if n <= 3:
            commands.append({"argv": argv, "exit_code": code, "runtime_s": runtime})
        with open(log, errors="replace") as f:
            log_text = f.read()
        lines = []
        if os.path.isfile(out_file):
            with open(out_file) as f:
                lines = [line for line in f.read().split("\n") if line.strip()]
        if timed_out:
            row["reason"] = "the simulation did not end in {} s".format(timeout)
        elif code != 0:
            row["reason"] = "vvp ended with exit code {} (see {})".format(code, display(log, root))
        elif "SIMRA_BENCH_DONE {}".format(len(words)) not in log_text or len(lines) != len(words):
            row["reason"] = "the simulation wrote {} output words for {} cycles (see {})".format(len(lines), len(words), display(log, root))
        else:
            status, got, compared, differences, first = compare(bench, expected, lines)
            row.update({"status": status, "compared": compared, "differences": differences, "first_difference": first, "got": {"cycles": got}})
            row.pop("reason")
    for row in rows:
        if row["status"] == "not_run" and row.get("reason") is None:
            row["reason"] = "the vector did not run"

    return finish(compiled, bench["top"], complete)


OPERATIONS = {"vectors": vectors}


def main(argv):
    if len(argv) != 2:
        sys.stderr.write("usage: iverilog_adapter.py <request.json>\n")
        return 2
    with open(argv[1]) as f:
        request = json.load(f)
    if request.get("contract") != CONTRACT:
        sys.stderr.write("unsupported contract: {}\n".format(request.get("contract")))
        return 2
    operation = OPERATIONS.get(request.get("operation"))
    response = operation(request) if operation else failure("unknown operation: {}".format(request.get("operation")))
    tmp = request["response_path"] + ".tmp"
    with open(tmp, "w") as f:
        json.dump(response, f, indent=1)
    os.replace(tmp, request["response_path"])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
