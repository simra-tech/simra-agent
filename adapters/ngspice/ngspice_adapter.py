#!/usr/bin/env python3
"""ngspice adapter for Simra Agent (contract simra.adapter/0).

Usage: ngspice_adapter.py <request.json>

Operation "simulate". Inputs:
  deck          path of the testbench, relative to the design root. Start it with a "*" comment line:
                the adapter includes it from a generated top level, so its first line is not a title.
  libs          optional list of {"path", "section"}. Each becomes a ".lib" line before the deck, for example
                a process corner. Environment variables such as $PDK_ROOT are expanded.
                The path is a string; the section is a string or is left out.
  measurements  optional map {name: unit}. Names are read from "name = value" lines in the ngspice output
                (from "meas" or "print"). The unit is declared by the caller; the adapter does not check it.
                A unit is a string or null.
                When the run does not start (the deck or a library is not found, a wrong input, no ngspice),
                each name of the map is in the response with value null, its unit, the status "failed" and the
                reason, and input_files has the files that were found and complete false.
                Without this map, the adapter reports every "name = value" line it finds, and each "meas" that
                failed (as "failed" with value null). The memory report at the end of an ngspice batch run
                ("Stack = 0 bytes.") is not a result.
                The value is a plain number in the declared unit. A line with a text after the number
                ("vout = 2 mV") gives "failed" with value null: the adapter does not read a unit or a scale from
                the text. Accepted after the number: what "meas" prints (at=, targ=, trig=, from=, to=) and the
                declared unit itself ("vout = 0.002 V" with the unit "V").
                The last result of a name counts. When a name has several values, the last value is used, with a
                warning. When the last result is a failed "meas" (for example in a second analysis), the measurement
                is "failed" with value null; the reason names the earlier value, which is not used. Give each
                analysis its own measurement names to keep each result.
  params        optional map {name: number or string}. Each becomes a ".param name=value" line after the deck
                include. A string is written as is ("2p", "{vdd/2}"). ngspice uses the last definition of a
                name, so this value replaces a ".param" of the same name in the deck.
  temp_c        optional number. It becomes a ".temp" line after the deck include, so it replaces a ".temp" line
                of the deck (".option temp=" does not).

Sweep table. A sweep bench prints one line per sweep point from its .control block:
  ROW <sweep>=<value> <name>=<value> ...
for example "echo ROW vcm=$vcm gain_db=$&gain_db" in a foreach loop. The first key is the sweep variable. A value
is a number, optionally with a SPICE scale suffix (1k); a value that is empty or not a number means "no value at this
point". The adapter writes the table to work/sweep.json and
reports <name>.min and <name>.max for each column, with "at" ({<sweep>: value}, where the value occurs). Each is
"measured" only when every sweep point has a value; else it is "failed", so a missing point can never pass.

The adapter hashes every file that the simulation reads (deck, includes, libraries, .spiceinit, OSDI models)
and every file that it writes. It never decides whether a result is good: it reports execution status only.
The status is "failed" when ngspice exits with another code than 0, and when ngspice aborts an analysis
("<analysis> simulation(s) aborted" in the log), also when the control block goes on and the exit code is 0. A
convergence fallback that finds the point (gmin stepping, source stepping) is not a failure.
It gives a warning for each simulator option that changes the circuit (see OPTION_RULES), with its file and line.

An input of the wrong type (inputs that are not an object, libs that is not a list of {path, section}, measurements
that is not a map {name: unit}) is a failed run: the response has one error that names the input, and the exit code
is 0. Each operation of this file, monte_carlo and device_limits check their inputs in this way; assemble_dc,
oscillator, probe_devices and device_budget do not check their own inputs yet. An exception is a fault of the
adapter: main does not catch it, the exit code is not 0, and the runner records the run as an error.

Operation "operating_point". Inputs: deck, libs, params and temp_c, as for simulate, and technology (optional, the name of a
technology pack or a PDK name in its "pdks"; the default is the pack whose "pdks" has $PDK). The adapter writes op.cir in the work directory:
the circuit lines of the deck without its .control blocks, analyses and .meas lines, then the .param and .temp lines
of params and temp_c, then "op" and "show" for the MOS devices. The technology pack gives the device letter and the
parameter names of the MOS model (see technologies/README.md). The operating point uses the DC values of the netlist
sources, at the parameter values and the temperature of the request (else those of the deck). The response has, for
each MOS device, the measurements <device>.vgs, .vth, .vds, .vdsat, .id, .gm, .gds, .vov (|vgs| - |vth|) and
.sat_margin (|vds| - |vdsat|), and a warning for each device that is not in saturation. work/operating_point.json
has the same data with the region of each device.

Operation "lint". Inputs:
  files         list of netlist paths, relative to the design root. The adapter reads each file and the files
                that it includes from the design root, and gives the same option warnings. It runs no simulation.
                input_files lists the files that it read, with their hashes. An include is looked for in the
                directory of the including file and in the design root; a file outside the design root (a PDK
                library) is not read. When a named file or an include is not found (also not in the sourcepath of
                .spiceinit), the status is "failed", input_files.complete is false and an error names the file.

Operation "probe_devices" (device_probe.py). One small DC deck per device class of the technology pack (section
device_probe); a row per class: simulates, parses, fails or not run, with the reason.

Operation "check_design" (design_check.py). It checks a design netlist against a design contract, with the ngspice.*
facts of the technology pack, and runs no simulation.
"""

import hashlib
import json
import math
import os
import re
import subprocess
import sys

CONTRACT = "simra.adapter/0"
ADAPTER_VERSION = "0.1.1"
NUMBER = r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?"
VALUE_LINE = re.compile(r"^\s*([A-Za-z_][\w.\[\]()]*)\s*=\s*(" + NUMBER + r")(\s.*)?$")
# What an ngspice "meas" prints after its value: "at=", "targ=", "trig=", "from=" and "to=", each with a number.
MEAS_TRAILER = re.compile(r"^(?:\s*(?:at|targ|trig|from|to)=\s*" + NUMBER + r")*$", re.IGNORECASE)
# The memory report at the end of an ngspice batch run ("Stack = 0 bytes.", "Library pages = 2.371 MB."): no result.
RESOURCE_LINE = re.compile(r"=\s*" + NUMBER + r"\s+(?:bytes|kB|MB|GB)\.\s*$")
MEAS_FAILED = re.compile(r"^\s*\.?meas(?:ure)?\s+\w+\s+(\S+)\s.*failed!", re.IGNORECASE)
MEAS_ERROR = re.compile(r"^\s*Error:\s*measure\s+(\S+)", re.IGNORECASE)
# ngspice prints this line when an analysis ends with an error (no DC point, time step too small, ...).
ABORTED_LINE = re.compile(r"^\s*\S+ simulation\(s\) aborted\s*$", re.IGNORECASE)
ABORTED_MESSAGE = "ngspice aborted an analysis"
DIAG_LINE = re.compile(r"^\s*(error|warning)\b[:\s]*(.*)$", re.IGNORECASE)
INCLUDE_LINE = re.compile(r"^\s*\.(include|inc|lib)\s+(.*)$", re.IGNORECASE)
OSDI_LINE = re.compile(r"^\s*osdi\s+(.*)$", re.IGNORECASE)
SOURCEPATH_LINE = re.compile(r"^\s*setcs\s+sourcepath\s*=\s*\((.*)\)", re.IGNORECASE)
OPTION_LINE = re.compile(r"^\s*\.?options?\s+(.*)$", re.IGNORECASE)
OPTION_ASSIGN = re.compile(r"([A-Za-z_]\w*)\s*=\s*([^\s,]+)")
ROW_LINE = re.compile(r"^\s*ROW\s+(.*)$")
PLAIN_NUMBER = re.compile(r"^(" + NUMBER + r")(meg|[tgkmunpf])?$", re.IGNORECASE)
PARAM_NAME = re.compile(r"^[A-Za-z_]\w*$")
MAX_DIAGNOSTICS = 50
GMIN_DEFAULT = 1e-12
SCALE = {"t": 1e12, "g": 1e9, "meg": 1e6, "k": 1e3, "m": 1e-3, "u": 1e-6, "n": 1e-9, "p": 1e-12, "f": 1e-15}


def spice_number(text):
    """A SPICE number such as 5e5, 500k or 1meg, or None."""
    m = re.match(r"^(" + NUMBER + r")(meg|[tgkmunpf])?", text.strip().lower())
    if not m:
        return None
    return float(m.group(1)) * SCALE.get(m.group(2), 1)


def si(value, unit):
    """A value with an SI prefix, for example 500 kΩ."""
    for prefix, scale in (("T", 1e12), ("G", 1e9), ("M", 1e6), ("k", 1e3), ("", 1), ("m", 1e-3), ("µ", 1e-6),
                          ("n", 1e-9), ("p", 1e-12), ("f", 1e-15)):
        if abs(value) >= scale:
            return "{:g} {}{}".format(value / scale, prefix, unit)
    return "{:g} {}".format(value, unit)


# Simulator options that add elements to the circuit. Each rule gives the message, or None when the value is safe.
OPTION_RULES = {
    "rshunt": lambda v: "connects a {} resistor from each node to ground".format(si(v, "Ω")),
    "cshunt": lambda v: "connects a {} capacitor from each node to ground".format(si(v, "F")),
    "gmin": lambda v: ("connects a conductance of {} across each pn junction and in parallel with each MOSFET "
                       "channel (the default is {:g} S)").format(si(v, "S"), GMIN_DEFAULT) if v > GMIN_DEFAULT else None,
}


def lint_lines(lines, source):
    """Warnings for the simulator options in netlist or .spiceinit lines. source names the file in the message."""
    diagnostics = []
    for number, line in enumerate(lines, 1):
        m = OPTION_LINE.match(line)
        if not m:
            continue
        for name, text in OPTION_ASSIGN.findall(m.group(1)):
            rule = OPTION_RULES.get(name.lower())
            value = spice_number(text)
            effect = rule(value) if rule and value is not None else None
            if effect:
                diagnostics.append({"severity": "warning", "source": "{}:{}".format(source, number), "message": (
                    "'{}' {}. The circuit does not have these elements. They can change the operating point, the gain "
                    "and the poles. Remove the option, or show that the result does not change without it.").format(
                        line.strip(), effect)})
    return diagnostics


def inside(path, root):
    return not os.path.relpath(os.path.realpath(path), os.path.realpath(root)).startswith("..")


def design_netlists(path, root, seen=None, missing=None, search=()):
    """The netlist path and, recursively, the files that it includes from the design root (not the PDK).

    An include is looked for as ngspice does: in the directory of the including file, then in the design root. A file
    outside the design root is not read. missing, when given, gets (name, file, line) for each include that is in none
    of these places and in none of the search directories (the sourcepath of .spiceinit)."""
    seen = set() if seen is None else seen
    real = os.path.realpath(path)
    if real in seen or not os.path.isfile(real):
        return []
    seen.add(real)
    files = [real]
    with open(real, errors="replace") as f:
        for number, line in enumerate(f, 1):
            m = INCLUDE_LINE.match(line)
            words = split_args(m.group(2)) if m else []
            if not words or (m.group(1).lower() == "lib" and len(words) < 2):
                continue
            name = os.path.expandvars(words[0])
            places = [name] if os.path.isabs(name) else [os.path.join(os.path.dirname(real), name), os.path.join(root, name)]
            target = next((p for p in places if os.path.isfile(p)), None)
            if target is not None:
                if inside(target, root):
                    files.extend(design_netlists(target, root, seen, missing, search))
            elif missing is not None and (inside(places[0], root) or not os.path.isabs(name)) \
                    and not any(os.path.isfile(os.path.join(d, name)) for d in search):
                missing.append((words[0], real, number))
    return files


def lint_netlist(path, root):
    diagnostics = []
    for f in design_netlists(path, root):
        with open(f, errors="replace") as handle:
            diagnostics.extend(lint_lines(handle.read().splitlines(), display_path(f, root)))
    return diagnostics


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def unquote(text):
    text = text.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "'\"":
        return text[1:-1]
    return text


def split_args(text):
    """Split the rest of a .include/.lib line into words; quoted words keep their spaces."""
    return [unquote(w) for w in re.findall(r"\"[^\"]*\"|'[^']*'|\S+", text)]


def display_path(path, root):
    # Compare real paths: on macOS the temporary directory /var/folders is a link to /private/var/folders.
    rel = os.path.relpath(os.path.realpath(path), os.path.realpath(root))
    return path if rel.startswith("..") else rel


class Closure(object):
    """The set of files that one simulation reads, with their hashes."""

    def __init__(self, root, search=()):
        self.root = root
        self.search = list(search)
        self.files = []
        self.seen = set()
        self.missing = []

    def add(self, path, role):
        path = os.path.realpath(path)
        if path in self.seen:
            return False
        self.seen.add(path)
        self.files.append({"path": display_path(path, self.root), "sha256": sha256(path),
                           "bytes": os.path.getsize(path), "role": role})
        return True

    def add_netlist(self, path, role, child_role):
        """Add a netlist file and, recursively, the files it includes."""
        if not self.add(path, role):
            return
        base = os.path.dirname(os.path.realpath(path))
        with open(path, errors="replace") as f:
            for line in f:
                m = INCLUDE_LINE.match(line)
                if not m:
                    continue
                words = split_args(m.group(2))
                # ".lib name" (one word) opens a section; ".lib file section" and ".include file" read a file.
                if m.group(1).lower() == "lib" and len(words) < 2:
                    continue
                if not words:
                    continue
                target = self.resolve(os.path.expandvars(words[0]), base)
                if target:
                    self.add_netlist(target, child_role, child_role)
                else:
                    self.missing.append("{} (from {})".format(words[0], display_path(path, self.root)))

    def resolve(self, name, base):
        for candidate in ([name] if os.path.isabs(name) else [os.path.join(base, name), os.path.join(self.root, name)]
                                                           + [os.path.join(d, name) for d in self.search]):
            if os.path.isfile(candidate):
                return candidate
        return None


def find_spiceinit(work_dir):
    """The .spiceinit that ngspice reads: the current directory first, then SPICE_USERINIT_DIR or HOME."""
    for d in (work_dir, os.environ.get("SPICE_USERINIT_DIR"), os.environ.get("HOME")):
        if d and os.path.isfile(os.path.join(d, ".spiceinit")):
            return os.path.join(d, ".spiceinit")
    return None


def sourcepath(path):
    """The directories that "setcs sourcepath = ( ... )" lines in a .spiceinit add to the ngspice search path."""
    dirs = []
    with open(path, errors="replace") as f:
        for line in f:
            m = SOURCEPATH_LINE.match(line)
            if m:
                dirs.extend(os.path.expandvars(w) for w in m.group(1).split() if w != "$sourcepath")
    return dirs


def add_spiceinit(closure, path):
    closure.add(path, "init")
    with open(path, errors="replace") as f:
        for line in f:
            m = OSDI_LINE.match(line)
            if m:
                target = os.path.expandvars(unquote(m.group(1)))
                if os.path.isfile(target):
                    closure.add(target, "model")
                else:
                    closure.missing.append("{} (from {})".format(target, path))


def plain_number(text):
    """A plain SPICE number with an optional scale suffix (4u, 0.5, 1meg), or None. No unit letters, no expressions.
    ROW values, and the R and C values and the MOS sizes of check_design, use it."""
    m = PLAIN_NUMBER.match(text)
    if not m:
        return None
    value = float(m.group(1)) * SCALE.get((m.group(2) or "").lower(), 1)
    return value if math.isfinite(value) else None


def parse_rows(lines):
    """(table, sources) from the ROW lines of ngspice output, or (None, []) without ROW lines.

    table is {"sweep", "columns", "rows"} as in work/sweep.json; sources[i] is the log line of rows[i]."""
    sweep, columns, rows, sources = None, [], [], []
    for number, line in enumerate(lines, 1):
        m = ROW_LINE.match(line)
        if not m:
            continue
        row = {}
        for token in m.group(1).split():
            key, sep, text = token.partition("=")
            if not sep or not key:
                continue
            if sweep is None:
                sweep = key
            elif key != sweep and key not in columns:
                columns.append(key)
            row[key] = plain_number(text)
        rows.append(row)
        sources.append("work/ngspice.log:{}".format(number))
    if sweep is None:
        return None, []
    # A key that a line does not have is "no value" at that point.
    rows = [dict([(sweep, r.get(sweep))] + [(c, r.get(c)) for c in columns]) for r in rows]
    return {"sweep": sweep, "columns": columns, "rows": rows}, sources


def sweep_measurements(table, sources, wanted):
    """(measurements, diagnostics): <column>.min and <column>.max for each column of the sweep table that is
    wanted (each column when wanted is empty). A column with a point without value gives "failed", not a value."""
    measurements, diagnostics = {}, []
    sweep, rows = table["sweep"], table["rows"]
    for c in table["columns"]:
        if wanted and c not in wanted:
            continue
        unit = wanted.get(c) if wanted else None
        empty = [i for i, r in enumerate(rows) if r[c] is None]
        if not rows or empty:
            diagnostics.append({"severity": "warning", "source": sources[empty[0]] if empty else "work/ngspice.log",
                                "message": "{}: {} of {} sweep points have no value".format(c, len(empty), len(rows))})
            for side in ("min", "max"):
                measurements["{}.{}".format(c, side)] = {
                    "value": None, "unit": unit, "status": "failed", "source": sources[empty[0]] if empty else None, "at": None,
                    "reason": "{} of {} sweep points have no value".format(len(empty), len(rows)) if rows else "no sweep points"}
            continue
        for side, pick in (("min", min), ("max", max)):
            i = pick(range(len(rows)), key=lambda k: rows[k][c])
            measurements["{}.{}".format(c, side)] = {"value": rows[i][c], "unit": unit, "status": "measured",
                                                     "source": sources[i], "at": {sweep: rows[i][sweep]}}
    return measurements, diagnostics


def parse_log(lines, wanted):
    """Return (measurements, diagnostics) from ngspice output lines, with the sweep measurements of ROW lines.

    The last result of a name in the output counts. A failed "meas" after a value of the same name (for example a
    second analysis) gives "failed": the earlier value is from another analysis. A "name = number" line with a text
    after the number ("2 mV") is not a value: the text can be a unit with a scale, which the adapter does not read.
    Only the trailers of "meas" (at=, targ=, trig=, from=, to=) and the declared unit of the name are accepted."""
    results = {}  # name -> [(value, source, reason)] in log order; a result without a value has the value None
    diagnostics = []
    for number, line in enumerate(lines, 1):
        source = "work/ngspice.log:{}".format(number)
        if RESOURCE_LINE.search(line):
            continue
        m = VALUE_LINE.match(line)
        if m:
            name, text = m.group(1), (m.group(3) or "").strip()
            if MEAS_TRAILER.match(text) or (text and text == wanted.get(name)):
                results.setdefault(name, []).append((float(m.group(2)), source, None))
            else:
                results.setdefault(name, []).append((None, source, (
                    "'{}' has the text '{}' after the number: the adapter does not read a unit or a scale. Print a "
                    "plain number in the unit of the measurement").format(line.strip(), text)))
            continue
        m = MEAS_FAILED.match(line) or MEAS_ERROR.match(line)
        if m:
            results.setdefault(m.group(1), []).append((None, source, None))
        m = DIAG_LINE.match(line)
        if m and len(diagnostics) < MAX_DIAGNOSTICS:
            diagnostics.append({"severity": m.group(1).lower(), "message": line.strip(), "source": source})

    table, sources = parse_rows(lines)
    columns = table["columns"] if table else []
    found = {name: [r for r in rs if r[0] is not None] for name, rs in results.items()}
    # Without the map: each name with a result in the output, also a "meas" that failed.
    names = list(wanted.keys()) if wanted else sorted(results)
    measurements = {}
    for name in names:
        # A wanted ROW column is reported as <name>.min and <name>.max (below), not as a missing scalar.
        if name in columns and name not in results:
            continue
        unit = wanted.get(name) if wanted else None
        if name not in results:
            measurements[name] = {"value": None, "unit": unit, "status": "missing"}
            continue
        value, source, reason = results[name][-1]
        if value is not None:
            measurements[name] = {"value": value, "unit": unit, "status": "measured", "source": source}
            if len(found[name]) > 1:
                diagnostics.append({"severity": "warning", "source": source,
                                    "message": "{} appears {} times in the output; the last value is used".format(
                                        name, len(found[name]))})
            continue
        measurements[name] = {"value": None, "unit": unit, "status": "failed", "source": source}
        if reason is None and found[name]:
            reason = ("the last result of {} in the output is a failure; the value {:g} of {} is from an earlier "
                      "analysis and is not used").format(name, *found[name][-1][:2])
        if reason:
            measurements[name]["reason"] = reason
            diagnostics.append({"severity": "warning", "source": source, "message": reason})
    if table:
        sweep, sweep_diagnostics = sweep_measurements(table, sources, wanted)
        measurements.update(sweep)
        diagnostics.extend(sweep_diagnostics)
    return measurements, diagnostics


def ngspice_version():
    try:
        out = subprocess.check_output(["ngspice", "--version"], stderr=subprocess.STDOUT, universal_newlines=True)
    except (OSError, subprocess.CalledProcessError):
        return None
    m = re.search(r"ngspice-(\S+)", out)
    return m.group(1) if m else None


def pdk_facts():
    pdk_root, pdk = os.environ.get("PDK_ROOT"), os.environ.get("PDK")
    facts = {"PDK_ROOT": pdk_root, "PDK": pdk, "commit": None}
    if pdk_root and pdk:
        commit_file = os.path.join(pdk_root, pdk, "COMMIT")
        if os.path.isfile(commit_file):
            with open(commit_file) as f:
                facts["commit"] = f.read().strip()
    return facts


def deck_and_libs(root, inputs):
    """(deck path, [(lib path, section)], None), or (None, None, error message)."""
    deck = inputs.get("deck")
    if not isinstance(deck, str):
        return None, None, "input 'deck' is required (path of the testbench, relative to the design root)"
    deck_path = os.path.join(root, deck)
    if not os.path.isfile(deck_path):
        return None, None, "deck not found: {}".format(deck)
    given = inputs.get("libs")
    if given is not None and not isinstance(given, list):
        return None, None, "input 'libs' must be a list of {path, section (optional)}"
    libs = []
    for k, lib in enumerate(given or []):
        if not isinstance(lib, dict) or not isinstance(lib.get("path"), str) or not lib["path"] \
                or not isinstance(lib.get("section"), (str, type(None))):
            return None, None, "input 'libs': entry {} must be {{path (a string), section (a string, optional)}}".format(k + 1)
        path = os.path.expandvars(lib["path"])
        if not os.path.isabs(path):
            path = os.path.join(root, path)
        if not os.path.isfile(path):
            return None, None, "library not found: {} (expanded: {})".format(lib.get("path"), path)
        libs.append((path, lib.get("section")))
    return deck_path, libs, None


def measurement_map(inputs):
    """(the input measurements {name: unit}, None), or (None, error message). A unit is a string or null."""
    wanted = inputs.get("measurements")
    if wanted is not None and (not isinstance(wanted, dict) or not all(isinstance(u, (str, type(None))) for u in wanted.values())):
        return None, "input 'measurements' must be an object {name: unit}, each unit a string or null"
    return wanted, None


def spice_value(value):
    return repr(value) if isinstance(value, float) else str(value)


def condition_lines(inputs):
    """(the .param and .temp lines of the inputs params and temp_c, None), or (None, error message)."""
    params, temp_c = inputs.get("params"), inputs.get("temp_c")
    lines = []
    if params is not None:
        if not isinstance(params, dict):
            return None, "input 'params' must be an object {name: number or string}"
        for name in sorted(params):
            value = params[name]
            number = isinstance(value, (int, float)) and not isinstance(value, bool)
            if not PARAM_NAME.match(name):
                return None, "input 'params': '{}' is not a parameter name".format(name)
            if not (number and math.isfinite(value)) and not (isinstance(value, str) and value.strip()
                                                               and "\n" not in value and "\r" not in value):
                return None, "input 'params': the value of '{}' must be a finite number or a one-line string".format(name)
            lines.append(".param {}={}".format(name, spice_value(value)))
    if temp_c is not None:
        if isinstance(temp_c, bool) or not isinstance(temp_c, (int, float)) or not math.isfinite(temp_c):
            return None, "input 'temp_c' must be a finite number (degrees Celsius)"
        lines.append(".temp {}".format(spice_value(temp_c)))
    return lines, None


def simulate(request):
    root = request["root"]
    inputs = request.get("inputs") or {}
    tool = {"name": "ngspice", "version": ngspice_version(), "pdk": pdk_facts()}
    wanted, error = measurement_map(inputs)
    if error:
        return failure(tool, error, not_started(inputs.get("measurements"), error))
    deck_path, libs, error = deck_and_libs(root, inputs)
    if error:
        return failure(tool, error, not_started(wanted, error), found_inputs(root, inputs))
    settings, error = condition_lines(inputs)
    if error:
        return failure(tool, error, not_started(wanted, error))
    top = os.path.join(request["work_dir"], "top.cir")
    with open(top, "w") as f:
        f.write("* simra ngspice adapter: top level for experiment {}\n".format(request.get("experiment")))
        for path, section in libs:
            f.write('.lib "{}"{}\n'.format(path, " " + section if section else ""))
        f.write('.include "{}"\n'.format(os.path.realpath(deck_path)))
        # After the include: ngspice uses the last .param and .temp line, so these replace the deck's values.
        for line in settings:
            f.write(line + "\n")
        f.write(".end\n")
    return run(request, tool, "top.cir", deck_path, libs, wanted or {})


def run(request, tool, top_name, deck_path, libs, wanted, extra_inputs=()):
    """Hash the inputs, run ngspice on work_dir/top_name, and parse its output. Returns the response.

    wanted is the map of measurements as for simulate, or None for no "name = value" measurements."""
    root = request["root"]
    work_dir = request["work_dir"]
    diagnostics = []
    spiceinit = find_spiceinit(work_dir)
    closure = Closure(root, sourcepath(spiceinit) if spiceinit else ())
    closure.add_netlist(deck_path, "deck", "include")
    for path, role in extra_inputs:
        closure.add(path, role)
    for path, _ in libs:
        closure.add_netlist(path, "model", "model")
    if spiceinit:
        add_spiceinit(closure, spiceinit)
    for item in closure.missing:
        diagnostics.append({"severity": "warning", "message": "not hashed, file not found: " + item, "source": "adapter"})
    diagnostics.extend(lint_netlist(deck_path, root))
    if spiceinit:
        with open(spiceinit, errors="replace") as f:
            diagnostics.extend(lint_lines(f.read().splitlines(), display_path(spiceinit, root)))

    log_path = os.path.join(work_dir, "ngspice.log")
    with open(log_path, "w") as log:
        try:
            # ngspice looks for an include file in the directory of the including file and in the current
            # directory (work_dir). NGSPICE_INPUT_DIR adds the design root, as in Closure.resolve.
            env = dict(os.environ, NGSPICE_INPUT_DIR=os.path.realpath(root))
            code = subprocess.call(["ngspice", "-b", top_name], cwd=work_dir, env=env, stdout=log,
                                   stderr=subprocess.STDOUT)
        except OSError as e:
            message = "could not start ngspice: {}".format(e)
            return failure(tool, message, not_started(wanted, message), {"files": closure.files, "complete": not closure.missing})
    with open(log_path, errors="replace") as f:
        log_lines = f.read().splitlines()
    measurements, log_diagnostics = parse_log(log_lines, wanted or {})
    if wanted is None:
        measurements = {}
    table, _ = parse_rows(log_lines)
    if table:
        with open(os.path.join(work_dir, "sweep.json"), "w") as f:
            json.dump(table, f, indent=2)
            f.write("\n")
    diagnostics.extend(log_diagnostics)
    # An aborted analysis is a failed run, also when the control block goes on and ngspice exits with code 0. The log
    # has the error output before the standard output, so the adapter cannot tell which values come after the abort.
    aborted = [(number, line.strip()) for number, line in enumerate(log_lines, 1) if ABORTED_LINE.match(line)]
    if aborted:
        diagnostics.insert(0, {"severity": "error", "source": "work/ngspice.log:{}".format(aborted[0][0]), "message": (
            "{} ('{}'{}). The run is failed: a value in the output can be of an earlier "
            "analysis. Other lines of the log give the cause").format(
                ABORTED_MESSAGE, aborted[0][1], "" if len(aborted) == 1 else ", {} times".format(len(aborted)))})
    if code != 0:
        diagnostics.insert(0, {"severity": "error", "message": "ngspice exited with code {}".format(code), "source": "adapter"})

    outputs = []
    for name in sorted(os.listdir(work_dir)):
        path = os.path.join(work_dir, name)
        if os.path.isfile(path):
            entry = {"path": display_path(path, root), "sha256": sha256(path), "bytes": os.path.getsize(path)}
            if name == "sweep.json" and table:
                entry["role"] = "sweep"
            outputs.append(entry)

    return {
        "contract": CONTRACT,
        "status": "completed" if code == 0 and not aborted else "failed",
        "tool": tool,
        "input_files": {"files": closure.files, "complete": not closure.missing},
        "outputs": outputs,
        "measurements": measurements,
        "diagnostics": diagnostics,
    }


# Lines of a deck that operating_point removes: analyses, measurements, output requests and the end line.
ANALYSIS_LINE = re.compile(r"^\s*\.(ac|dc|tran|op|noise|tf|pz|sens|disto|sp|pss|meas|measure|print|plot|probe|save|four|end)\b",
                           re.IGNORECASE)
CONTROL_START = re.compile(r"^\s*\.control\b", re.IGNORECASE)
CONTROL_END = re.compile(r"^\s*\.endc\b", re.IGNORECASE)
OP_QUANTITIES = ("vgs", "vth", "vds", "vdsat", "id", "gm", "gds")


def technology_dirs():
    """The directories of the technology packs, in search order: the entries of SIMRA_TECHNOLOGY_DIR (separated by
    ":"), or else the technologies directory of the repository."""
    entries = [d for d in (os.environ.get("SIMRA_TECHNOLOGY_DIR") or "").split(":") if d]
    return entries or [os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__)))), "technologies")]


def read_packs(dirs):
    """[(path, pack)] of each <dir>/<name>/technology.json, the directories in order, the names sorted in each."""
    packs = []
    for base in dirs:
        for entry in sorted(os.listdir(base)) if os.path.isdir(base) else []:
            path = os.path.join(base, entry, "technology.json")
            if os.path.isfile(path):
                with open(path) as f:
                    packs.append((path, json.load(f)))
    return packs


def find_technology(name, pdk, section="operating_point"):
    """(path, pack, None) for the pack with this name, or else the pack whose "pdks" has this name; without name, the
    pack for this PDK. Or (None, None, message). The pack must have ngspice.<section>."""
    dirs = technology_dirs()
    packs = read_packs(dirs)
    if name:
        chosen = [p for p in packs if p[1].get("name") == name] or [p for p in packs if name in (p[1].get("pdks") or [])]
    else:
        chosen = [p for p in packs if pdk in (p[1].get("pdks") or [])]
    for path, pack in chosen[:1]:
        if section not in (pack.get("ngspice") or {}):
            return None, None, "technology pack {} has no ngspice.{}".format(pack.get("name"), section)
        return path, pack, None
    known = ", ".join("{} ({})".format(p.get("name"), ", ".join(p.get("pdks") or [])) for _, p in packs) or "none"
    wanted = "technology pack '{}'".format(name) if name else "technology pack for PDK '{}'".format(pdk)
    return None, None, "no {} in {}; known packs: {}. Give input 'technology', or add a pack (see technologies/README.md)".format(
        wanted, ":".join(dirs), known)


def circuit_lines(deck_path):
    """The deck lines without .control blocks and analyses. Relative include paths become absolute."""
    base = os.path.dirname(os.path.realpath(deck_path))
    lines, in_control = [], False
    with open(deck_path, errors="replace") as f:
        for line in f.read().splitlines():
            if in_control:
                in_control = not CONTROL_END.match(line)
                continue
            if CONTROL_START.match(line):
                in_control = True
                continue
            if ANALYSIS_LINE.match(line):
                continue
            m = INCLUDE_LINE.match(line)
            words = split_args(m.group(2)) if m else []
            if words and not (m.group(1).lower() == "lib" and len(words) < 2):
                name = os.path.expandvars(words[0])
                if not os.path.isabs(name) and os.path.isfile(os.path.join(base, name)):
                    rest = " ".join(words[1:])
                    line = '.{} "{}"{}'.format(m.group(1), os.path.join(base, name), " " + rest if rest else "")
            lines.append(line)
    return lines


def parse_show(lines, letter, params):
    """The devices of an ngspice "show" table: [{"device", "instance", "values": {quantity: value}}], warnings.

    The "device" row has the instance names and the "model" row has "<path>:<model>" for each column. ngspice
    shortens the names to about 21 characters, so the path comes from the model row when it has a ":".
    """
    by_name = {v: k for k, v in params.items()}
    devices, warnings = [], []
    columns = []
    for line in lines:
        words = line.split()
        if not words:
            continue
        if words[0] == "device" and all(w.lower().startswith(letter + ".") for w in words[1:]) and len(words) > 1:
            columns = [{"instance": w, "values": {}} for w in words[1:]]
            devices.extend(columns)
        elif words[0] == "model" and columns and len(words) == len(columns) + 1:
            for c, w in zip(columns, words[1:]):
                c["path"] = w.split(":")[0] if ":" in w else None
        elif columns and words[0] in by_name and len(words) == len(columns) + 1:
            for c, w in zip(columns, words[1:]):
                try:
                    c["values"][by_name[words[0]]] = float(w)
                except ValueError:
                    c["values"][by_name[words[0]]] = None
    for c in devices:
        c["device"] = c.pop("path", None) or c["instance"]
        if c["device"] == c["instance"]:
            warnings.append("{}: the device name may be shortened by ngspice".format(c["instance"]))
    return devices, warnings


def classify(values):
    """vov, sat_margin and the region of one device from its operating point. PMOS values may be negative."""
    vgs, vth, vds, vdsat = (values.get(k) for k in ("vgs", "vth", "vds", "vdsat"))
    if None in (vgs, vth, vds, vdsat):
        return None, None, None
    vov = abs(vgs) - abs(vth)
    margin = abs(vds) - abs(vdsat)
    region = "subthreshold" if vov < 0 else "triode" if margin < 0 else "saturation"
    return vov, margin, region


def operating_point(request):
    root = request["root"]
    work_dir = request["work_dir"]
    inputs = request.get("inputs") or {}
    tool = {"name": "ngspice", "version": ngspice_version(), "pdk": pdk_facts()}
    deck_path, libs, error = deck_and_libs(root, inputs)
    if error:
        return failure(tool, error, None, found_inputs(root, inputs))
    settings, error = condition_lines(inputs)
    if error:
        return failure(tool, error)
    pack_path, pack, error = find_technology(inputs.get("technology"), os.environ.get("PDK"))
    if error:
        return failure(tool, error)
    op = pack["ngspice"]["operating_point"]
    letter, params = op["device_letter"].lower(), op["params"]
    missing = [q for q in OP_QUANTITIES if q not in params]
    if missing:
        return failure(tool, "technology pack {}: no parameter name for {}".format(pack["name"], ", ".join(missing)))
    tool["technology"] = pack["name"]

    with open(os.path.join(work_dir, "op.cir"), "w") as f:
        f.write("* simra ngspice adapter: operating point for experiment {}\n".format(request.get("experiment")))
        for path, section in libs:
            f.write('.lib "{}"{}\n'.format(path, " " + section if section else ""))
        # The .param and .temp lines of the request come after the circuit, as in simulate: the last line counts.
        f.write("\n".join(circuit_lines(deck_path) + settings))
        f.write("\n.control\nop\nset width=10000\nshow {} : {}\n.endc\n.end\n".format(
            letter, " ".join(params[q] for q in OP_QUANTITIES)))
    response = run(request, tool, "op.cir", deck_path, libs, None, [(pack_path, "technology")])
    with open(os.path.join(work_dir, "ngspice.log"), errors="replace") as f:
        devices, warnings = parse_show(f.read().splitlines(), letter, params)
    if response["status"] == "completed" and not devices:
        response["status"] = "failed"
        response["diagnostics"].insert(0, {"severity": "error", "source": "work/ngspice.log", "message": (
            "no MOS devices in the 'show {}' output. Make sure the deck has the circuit and the testbench "
            "(not only a subcircuit), and that technology pack {} is correct for the models").format(letter, pack["name"])})
    for w in warnings:
        response["diagnostics"].append({"severity": "warning", "message": w, "source": "work/ngspice.log"})
    units = {"vgs": "V", "vth": "V", "vds": "V", "vdsat": "V", "id": "A", "gm": "S", "gds": "S", "vov": "V", "sat_margin": "V"}
    table = []
    for d in devices:
        v = d["values"]
        v["vov"], v["sat_margin"], region = classify(v)
        table.append({"device": d["device"], "region": region, "values": v})
        for q, value in v.items():
            response["measurements"]["{}.{}".format(d["device"], q)] = {
                "value": value, "unit": units[q], "status": "measured" if value is not None else "missing",
                "source": "work/ngspice.log"}
        if region and region != "saturation":
            response["diagnostics"].append({"severity": "warning", "source": "work/ngspice.log", "message": (
                "{} is in {}: vov = {:.3f} V, vds = {:.3f} V, vdsat = {:.3f} V, margin = {:.3f} V").format(
                    d["device"], region, v["vov"], abs(v["vds"]), abs(v["vdsat"]), v["sat_margin"])})
    path = os.path.join(work_dir, "operating_point.json")
    with open(path, "w") as f:
        json.dump({"technology": pack["name"], "devices": table}, f, indent=2)
        f.write("\n")
    response["outputs"].append({"path": display_path(path, root), "sha256": sha256(path), "bytes": os.path.getsize(path)})
    return response


def lint(request):
    """Option warnings of the named netlists and of the files that they include from the design root.

    The status is "failed" when a named file or an include of the design is not found: lint did not read each file,
    so it cannot say that the netlists have no warning. input_files lists the files that it read."""
    root = request["root"]
    files = (request.get("inputs") or {}).get("files")
    if not isinstance(files, list) or not all(isinstance(f, str) for f in files):
        return failure(None, "input 'files' is required (list of netlist paths, relative to the design root)")
    spiceinit = find_spiceinit(request.get("work_dir"))
    search = sourcepath(spiceinit) if spiceinit else ()
    diagnostics, entries, seen, missing, not_found = [], [], set(), [], False
    for name in files:
        path = os.path.join(root, name)
        if not os.path.isfile(path):
            diagnostics.append({"severity": "error", "message": "file not found: " + name, "source": "adapter"})
            not_found = True
            continue
        for f in design_netlists(path, root, seen, missing, search):
            entries.append({"path": display_path(f, root), "sha256": sha256(f), "bytes": os.path.getsize(f),
                            "role": "deck" if f == os.path.realpath(path) else "include"})
            with open(f, errors="replace") as handle:
                diagnostics.extend(lint_lines(handle.read().splitlines(), display_path(f, root)))
    for name, source, number in missing:
        diagnostics.append({"severity": "error", "source": "{}:{}".format(display_path(source, root), number), "message": (
            "include not found: {}. lint looked in the directory of the file, in the design root and in the sourcepath "
            "of .spiceinit, and did not read it").format(name)})
    complete = not (not_found or missing)
    return {"contract": CONTRACT, "status": "completed" if complete else "failed", "tool": None,
            "input_files": {"files": entries, "complete": complete}, "outputs": [], "measurements": {},
            "diagnostics": diagnostics}


def failure(tool, message, measurements=None, input_files=None):
    """The response of a run that failed before the tool gave a result. measurements: the requested measurements,
    each without a value (see not_started); input_files: the files that were found, when one was not (found_inputs)."""
    return {"contract": CONTRACT, "status": "failed", "tool": tool, "input_files": input_files, "outputs": [],
            "measurements": measurements or {}, "diagnostics": [{"severity": "error", "message": message, "source": "adapter"}]}


def not_started(wanted, message):
    """The requested measurements ({name: unit}) of a run that did not start: each name with value null, its unit, the
    status "failed" and the reason. A requested measurement is never left out: a list of names in the place of the map,
    or a unit that is not a string, is a wrong input, and its names are in the response with the unit null."""
    if isinstance(wanted, list):
        wanted = {name: None for name in wanted if isinstance(name, str)}
    if not isinstance(wanted, dict):
        return {}
    return {name: {"value": None, "unit": unit if isinstance(unit, str) else None, "status": "failed",
                   "reason": "the run did not start: " + message} for name, unit in wanted.items()}


def found_inputs(root, inputs):
    """input_files of a request whose deck or library was not found: the files that are there, with their hashes, and
    complete false."""
    wanted = [(inputs.get("deck"), "deck")]
    libs = inputs.get("libs")
    wanted += [(lib.get("path"), "model") for lib in (libs if isinstance(libs, list) else []) if isinstance(lib, dict)]
    closure = Closure(root)
    for name, role in wanted:
        path = os.path.expandvars(name) if isinstance(name, str) else ""
        path = path if os.path.isabs(path) else os.path.join(root, path)
        if os.path.isfile(path):
            closure.add(path, role)
    return {"files": closure.files, "complete": False}


def main(argv):
    if len(argv) != 2:
        sys.stderr.write("usage: ngspice_adapter.py <request.json>\n")
        return 2
    with open(argv[1]) as f:
        request = json.load(f)
    if request.get("contract") != CONTRACT:
        sys.stderr.write("unsupported contract: {}\n".format(request.get("contract")))
        return 2
    import design_check  # here, not at the top: design_check imports the helpers of this module
    import device_probe
    import assemble_dc
    import oscillator
    import monte_carlo
    import device_limits
    import stability_diagnosis
    import device_budget
    operation = {"simulate": simulate, "operating_point": operating_point, "lint": lint,
                 "check_design": design_check.check_design, "probe_devices": device_probe.probe_devices,
                 "assemble_dc": assemble_dc.assemble_dc,
                 "oscillator": oscillator.oscillator, "monte_carlo": monte_carlo.monte_carlo,
                 "device_limits": device_limits.device_limits,
                 "stability_diagnosis": stability_diagnosis.stability_diagnosis,
                 "device_budget": device_budget.device_budget}.get(request.get("operation"))
    if operation is None:
        response = failure(None, "unknown operation: {}".format(request.get("operation")))
    elif not isinstance(request.get("inputs"), (dict, type(None))):
        # A wrong input is a failed run with a response. An exception is a fault of the adapter: it is not caught here.
        response = failure(None, "the inputs of the request must be an object {name: value}")
    else:
        response = operation(request)
    response["adapter_version"] = ADAPTER_VERSION
    tmp = request["response_path"] + ".tmp"
    with open(tmp, "w") as f:
        json.dump(response, f, indent=2)
        f.write("\n")
    os.rename(tmp, request["response_path"])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
