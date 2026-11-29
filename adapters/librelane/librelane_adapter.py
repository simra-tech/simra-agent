#!/usr/bin/env python3
"""LibreLane adapter for Simra Agent (contract simra.adapter/0).

Usage: librelane_adapter.py <request.json>

Operation "read". Inputs:
  run       a run directory of LibreLane (runs/<tag>), relative to the design root
  against   optional; a second run directory: the read adds the comparison with it (see "compare"). The value
            "auto" takes the sibling run with the fewest different settings.
  launcher  optional; a list of files that started the run (a flow script, a job list): their hashes go into the record
  max_spef_mb  optional; the largest SPEF file that the read checks, in MB (default 200)
The record (input_files) has the hashes of resolved.json, of the last state, of the design inputs that the run names
(VERILOG_FILES and the SDC files, as they are now) and of the launcher files. It also has the files behind each
result: for each step that gave a slack, a count or the routing usage, its metric file (or_metrics_out.json, or the
two state files when the step wrote none; role "metrics") and its corner logs; the routing log and each repair log
with a finding; each SPEF file that the resistance check read (role "parasitics"); each library that a corner
loaded (role "library"). It does not list every file of every step. A named file that is not there (a design
input, a launcher file, a library, a SPEF file that a timing step loaded) sets "complete" to false, and a warning
names it; for a library the warning says that the check of the corner name did not run.
It reads the files of the run and runs no tool. Measurements: for each corner the worst setup and hold slack
(setup_ws_ns@<corner>, hold_ws_ns@<corner>), each from the last step that computed it, with the evidence level of
that step in "level" (no_wires, placement_estimate, global_route, extracted) and the step in "source"; steps,
steps_not_done (a step without state_out.json, or with a state_out.json that is not a JSON object), instances, utilization, clock_buffers, timing_repair_buffers, route_usage_pct (die-wide),
core_route_usage_pct_estimate, route_overflow; spef_files, spef_files_invalid and spef_files_not_checked (a file
that is too large or cannot be read) when the run has extracted SPEF files.
A slack with the level "extracted" has a value only when the SPEF file that its timing step loaded for the corner
passed the resistance check (the log of the corner names the file; when it names none, the SPEF files of the
earlier steps count). With a file without wire resistance the measurement is "failed"; when the check did not run
(a file that is too large, cannot be read or is not there, or no file) it is "missing". The value is null, the
reason names the file and the number of the tool, and the report keeps the number.
Diagnostics (warnings): an extracted SPEF file without wire resistance (no resistance segment, only segments
of 0 ohm, or too many of them; see the openroad adapter, operation spef); a corner whose newest slack has a lower
level than the newest level of the run; a corner log of a timing step without a metric of its corner (the analysis
of this corner did not run in the step; the log file alone does not make a carried number a new one); a corner
name that does not agree with the header of the library that the
corner loaded; a step that did not end; a repair table with a known pattern; a design input that is newer than
the run; a comparison that shows no effect of a changed setting, or a difference that the setting cannot cause.

Operation "compare". Inputs: run, against (two run directories). Measurements: settings_changed, steps_compared
(the steps with the same number and id that ended in both runs), steps_not_compared, steps_different, effect (1: the
results differ at or after the first step that reads a changed setting; 0: a common step reads a changed setting
and no step differs; failed: the runs differ before that step, so the comparison does not show the effect of the
setting; missing: no step of the two runs reads a changed setting, or no step that reads one ended in both runs,
so the comparison shows no effect and no absence of an effect).

The record (input_files) has the two resolved.json and, for the first common step that reads a changed setting and
for each step with a different result, the config.json, the metric files and the netlists of both runs.

Operation "replay". Inputs:
  run       a run directory
  step      a step of the run: its number (37), its directory name, or its id when the id is used once
  set       optional; an object of flow variables to change for this step (for example {"PNR_CORNERS": [...]})
  state_in  optional; the state_in.json or state_out.json to start from (default: state_in.json of the step). The
            state_out.json of an earlier replay (simra/experiments/<id>/work/out/state_out.json) chains two replays.
It runs this one step again with `python3 -m librelane.steps run`, on the saved input state of the step, in the
work directory. The run directory is not changed. It puts the tool directory of the `librelane` launcher first in
PATH, as the launcher does. Measurements: the metrics that the replay computed and that differ from the metrics of
the step in the run (name, value; the old value is in the report), metrics_changed, views_changed, runtime_s.
A metric of the step in the run that the replay did not compute (an override that takes a corner away) counts in
metrics_changed and in metrics_removed; its measurement is "missing" and the report has the old value. A worst
value over the corners is then a value over fewer corners. A netlist view that only one side wrote counts in
views_changed.
The replay has a result when the step runner ended with exit code 0 and wrote a complete state_out.json. Without
that the response is "failed": metrics_changed and views_changed are "failed" and no metric is given. A work
directory that has a replay already keeps it: the files of the next replay are config-<n>.json, replay-<n>.log
and out-<n> (the report names the state file).
The metrics of a replay of the timing step with extracted wires have a value only when the SPEF files that the
replay loaded passed the resistance check, as for "read": without that each metric is "failed" or "missing".
A replay with "set" that changes no metric and no netlist gives a warning: the setting has no effect at this step.
The outputs are the configuration and the log of the replay and each file that the step wrote, of each kind (also
the database and the DEF, SDF and SPEF files). A file that the output state names has the role "view".
The record (input_files) has the config.json of the step, the input state and each view that the input state names
(role "view"). A view that is not there sets "complete" to false, and a warning names it.
A variable in "set" that the step does not read fails the request before the run, with the steps that read it.

Operation "preflight". Inputs: tools (optional; a list of tool names, default all known; a name that the check does
not know, or a value that is no list of names, fails the request: no tool is checked), pdk_root and pdk (optional;
default $PDK_ROOT and $PDK), min_free_gb (optional, default 5). It starts the version command of each flow tool with
the PATH of the librelane launcher, lists the views of each library of the PDK, and checks the free space of the
design root and a write to the work directory. The view counts are by file name: lib (.lib), lef (.lef, .tlef), gds
(.gds, .gds2, .gdsii) and verilog (.v, .sv), each with or without the ending of a compressed file (.gz, .bz2, .xz,
.zst), in upper or lower case. A file with another name in one of these four view directories is not counted: the
row says "(<n> other files)" and a warning names the files. The row ends with the other view directories of the
library and the number of files in each. Measurements: tools_ok,
tools_failed, pdk_libraries, disk_free_gb, writable. Warnings: a tool that is not found or does not start; two builds
of a tool with different versions (the launcher PATH and the default PATH); a PDK that is not found; a file in a
view directory that is not counted; low free space; a failed write.
"""

import json
import math
import os
import re
import shutil
import subprocess
import sys
import time

import librelane_run as run_reader
from librelane_run import orlog

CONTRACT = "simra.adapter/0"
ADAPTER_VERSION = "0.1.1"
MAX_REPORT = 60


def display(path, root):
    rel = os.path.relpath(os.path.realpath(path), os.path.realpath(root))
    return path if rel.startswith("..") else rel


def file_entry(path, root, role=None):
    entry = {"path": display(path, root), "sha256": run_reader.sha256(path), "bytes": os.path.getsize(path)}
    if role:
        entry["role"] = role
    return entry


def tool():
    version = None
    try:
        import importlib.metadata as metadata
        version = metadata.version("librelane")
    except Exception:
        version = None
    return {"name": "librelane", "version": version}


def failure(message, measurements=None):
    return {"contract": CONTRACT, "status": "failed", "tool": tool(), "input_files": None, "outputs": [],
            "measurements": measurements or {}, "diagnostics": [{"severity": "error", "message": message, "source": "adapter"}]}


def warning(message, source):
    return {"severity": "warning", "message": message, "source": source}


def nonfinite(value):
    return isinstance(value, float) and not math.isfinite(value)


def measured(value, unit, source, **more):
    if nonfinite(value):
        return {**missing(unit, "the tool reported a non-finite value"), "source": source, **more}
    out = {"value": value, "unit": unit, "status": "measured", "source": source}
    out.update(more)
    return out


def missing(unit, reason):
    return {"value": None, "unit": unit, "status": "missing", "source": None, "reason": reason}


def not_extracted(check, value, unit, source):
    """The measurement of a number with the level "extracted" whose extraction did not pass the resistance check
    (check: an entry of librelane_run.extraction): no value. "failed" for an extraction without wire resistance,
    "missing" when the check did not run. The reason has the number of the tool."""
    return {"value": None, "unit": unit, "status": "failed" if check["status"] == "invalid" else "missing", "source": source,
            "level": "extracted", "reason": run_reader.not_extracted_reason(check, value, unit)}


def spef_limit(inputs):
    """(the size limit of a SPEF file of this request in bytes or None for the default, error text)."""
    value = inputs.get("max_spef_mb")
    if value is None:
        return None, None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        return None, "input 'max_spef_mb' must be a number above 0"
    return int(value * 1024 * 1024), None


def run_dir(request, key="run"):
    name = (request.get("inputs") or {}).get(key)
    if not isinstance(name, str) or not name:
        return None, "input '{}' is required: a LibreLane run directory (for example runs/<tag>)".format(key)
    path = name if os.path.isabs(name) else os.path.join(request["root"], name)
    if not os.path.isdir(path) or not run_reader.is_run(path):
        return None, "'{}' is not a LibreLane run directory (no resolved.json and numbered step directories)".format(name)
    return path, None


class Inventory:
    """The input files of a response: each file once with its hash, and the files that are named and not there."""

    def __init__(self, root):
        self.root, self.files, self.absent, self._seen = root, [], [], set()

    def add(self, path, role):
        """True when the file is there (its hash is in the record), else False (the record is not complete)."""
        key = os.path.realpath(path)
        if key in self._seen:
            return os.path.isfile(key)
        self._seen.add(key)
        if os.path.isfile(key):
            self.files.append(file_entry(path, self.root, role))
            return True
        self.absent.append(path)
        return False

    def record(self):
        return {"complete": not self.absent, "files": self.files}


def inputs_of(run, steps, root, launchers=None):
    """The inventory of a read, with the files of the run itself, and the warnings about named files that are
    not there: the configuration, the last state, the design inputs that the run names, the launcher files."""
    inventory, diagnostics = Inventory(root), []
    if os.path.isfile(os.path.join(run, "resolved.json")):
        inventory.add(os.path.join(run, "resolved.json"), "config")
    last = [s for s in steps if s["done"]]
    if last:
        inventory.add(os.path.join(last[-1]["dir"], "state_out.json"), "state")
    for role, name, path in run_reader.design_input_names(run):
        if not inventory.add(path or name, role):
            diagnostics.append(warning(
                ("the run names the design input {} ({}), and the file is not there: its hash is not in the record, and "
                 "the check for an input that is newer than the run did not run for it.").format(name, role), display(run, root)))
    for name in launchers or []:
        if not inventory.add(name if os.path.isabs(name) else os.path.join(root, name), "launcher"):
            diagnostics.append(warning("the launcher file {} is not there: its hash is not in the record.".format(name), name))
    return inventory, diagnostics


def compare_diagnostic(result, run, against, root, asked=True):
    """The diagnostic of a comparison. asked is false for a run that the adapter chose (against: "auto"): then a
    comparison without a verdict is a warning only when no step reads the changed setting."""
    source = "{} against {}".format(display(run, root), display(against, root))
    if result["verdict"] in ("no_effect", "other_input") or (result["verdict"] == "not_comparable" and (asked or result["unread"])):
        return warning("{}: {}".format(source, result["message"]), source)
    return {"severity": "info", "message": "{}: {}".format(source, result["message"]), "source": source}


def read(request):
    root = request["root"]
    run, error = run_dir(request)
    if error:
        return failure(error)
    max_spef_bytes, error = spef_limit(request.get("inputs") or {})
    if error:
        return failure(error)
    steps = run_reader.steps_of(run)
    rows = run_reader.timing(run, steps)
    # A slack with the level "extracted" is a result only when the SPEF file that its timing step loaded has wire
    # resistance: the check of each SPEF file of the run comes first.
    extracted = run_reader.spef_findings(steps, max_bytes=max_spef_bytes)
    run_reader.check_extraction(rows, run, steps, extracted, max_bytes=max_spef_bytes)
    measurements, diagnostics, report = {}, [], []
    done = [s for s in steps if s["done"]]
    measurements["steps"] = measured(len(steps), "", display(run, root))
    measurements["steps_not_done"] = measured(len(steps) - len(done), "", display(run, root))
    for row in rows:
        name = "{}_ws_ns@{}".format(row["check"], row["corner"])
        source = "{} ({})".format(row["step"], run_reader.LEVEL_TEXT[row["level"]]) if row["level"] else None
        if row["value"] is None:
            measurements[name] = missing("ns", "no step of the run computed it")
        elif row.get("extraction") and row["extraction"]["status"] != "valid":
            measurements[name] = not_extracted(row["extraction"], row["value"], "ns", source)
        else:
            measurements[name] = measured(round(row["value"], 6), "ns", source, level=row["level"])
    last = done[-1] if done else None
    state = ((run_reader.load(os.path.join(last["dir"], "state_out.json")) or {}).get("metrics") or {}) if last else {}
    count_steps = []  # the steps that gave a count
    for name, key, unit in (("instances", "design__instance__count", ""), ("utilization", "design__instance__utilization", ""),
                            ("clock_buffers", "design__instance__count__class:clock_buffer", ""),
                            ("timing_repair_buffers", "design__instance__count__class:timing_repair_buffer", "")):
        source = next((s["name"] for s in reversed(done) if key in s["fresh"]), None)
        measurements[name] = measured(state[key], unit, source) if key in state and source else missing(unit, "not in the metrics of the run")
        if key in state and source:
            count_steps.append(source)
    route = run_reader.routing(steps)
    if route:
        measurements["route_usage_pct"] = measured(route["usage_pct"], "%", route["step"] + " (all routing resources of the die)")
        measurements["route_overflow"] = measured(route["overflow"], "", route["step"])
        if route["core_usage_pct_estimate"] is not None:
            measurements["core_route_usage_pct_estimate"] = measured(
                route["core_usage_pct_estimate"], "%",
                "{}: usage x die area / core area ({:g} / {:g} um2); an upper estimate".format(route["step"], route["die_area"], route["core_area"]))
            if route["die_area"] / route["core_area"] > 1.25:
                diagnostics.append(warning(
                    ("step {}: the usage of the congestion report ({:.2f} %) is over all routing resources of the die. "
                     "The core is {:.0f} % of the die area, so the usage in the core is higher: at most about {:.1f} % (usage x "
                     "die area / core area, with all wires inside the core). State which of the two a number is.").format(
                         route["step"], route["usage_pct"], 100 * route["core_area"] / route["die_area"],
                         route["core_usage_pct_estimate"]), route["step"]))
    for text in run_reader.unfinished(run, steps):
        diagnostics.append(warning(text, display(run, root)))
    for finding in run_reader.corners_not_run(steps):
        diagnostics.append(warning(finding["message"], "{}/{}/sta.log".format(finding["step"], finding["corner"])))
    for text in run_reader.carried(rows):
        diagnostics.append(warning(text, display(run, root)))
    loaded = run_reader.libraries(steps)
    for text in run_reader.label_findings(loaded, run):
        diagnostics.append(warning(text, display(run, root)))
    library_files = run_reader.library_files(loaded, run)
    unread = [e for e in library_files if e["fault"]]
    if unread:
        diagnostics.append(warning(
            ("the check of the corner name against the header of the library did not run for {} of the {} libraries "
             "that the corners loaded: {}. Their hashes are not in the record. Read the run at a place where these "
             "files are (for example in the tool container).").format(
                 len(unread), len(library_files),
                 "; ".join("{} ({}: {})".format(e["name"], e["corner"], e["fault"]) for e in unread)), display(run, root)))
    repairs = run_reader.repair_findings(steps)
    for finding in repairs:
        diagnostics.append(warning(finding["message"], "{}:{}".format(finding["step"], finding["line"])))
    if extracted:
        measurements["spef_files"] = measured(len(extracted), "", display(run, root))
        measurements["spef_files_invalid"] = measured(sum(1 for e in extracted if e["status"] == "invalid"), "", display(run, root))
        measurements["spef_files_not_checked"] = measured(sum(1 for e in extracted if e["status"] == "not run"), "", display(run, root))
        for entry in extracted:
            if entry["message"]:
                diagnostics.append(warning(entry["message"], entry["file"]))
    # An extraction that is not in the list above: a file outside the steps of the run, a file that is not there,
    # or no file at all.
    for message in sorted({r["extraction"]["message"] for r in rows if r.get("extraction") and r["extraction"]["message"]
                           and not r["extraction"]["listed"]}):
        diagnostics.append(warning(message, display(run, root)))
    newer = run_reader.changed_sources(run, steps)
    if newer:
        diagnostics.append(warning(
            "these design inputs are newer than the run {}: {}. The run is not a result for the present inputs.".format(
                display(run, root), ", ".join(newer)), display(run, root)))
    against = (request.get("inputs") or {}).get("against")
    if against == "auto":
        other = run_reader.nearest_sibling(run)
    elif against:
        other, error = run_dir(request, "against")
        if error:
            return failure(error)
    else:
        other = None
    if other:
        result = run_reader.compare(run, other)
        diagnostics.append(compare_diagnostic(result, run, other, root, asked=against != "auto"))
    report.append("step  done  runtime       id")
    for step in steps[-MAX_REPORT:]:
        report.append("{:>4}  {:<4}  {:<12}  {}".format(step["index"], "yes" if step["done"] else "NO", step["runtime"] or "-", step["id"]))
    report.append("corner  check  worst slack (ns)  level  step")
    for row in rows:
        level = row["level"] or "-"
        if row.get("extraction") and row["extraction"]["status"] != "valid":
            # The number of the tool stays in the report; it is not a measurement.
            level += " (SPEF invalid: no result)" if row["extraction"]["status"] == "invalid" else " (SPEF not checked: no result)"
        report.append("{}  {}  {}  {}  {}".format(
            row["corner"], row["check"], "-" if row["value"] is None or nonfinite(row["value"]) else "{:+.4f}".format(row["value"]), level, row["step"] or "-"))
    # The record: the files of the run itself, then the files behind each measurement and each finding.
    inventory, absent = inputs_of(run, steps, root, (request.get("inputs") or {}).get("launcher"))
    diagnostics += absent
    by_name = {s["name"]: s for s in steps}
    used = [r["step"] for r in rows if r["step"]] + count_steps + ([route["step"]] if route else [])
    for name in sorted(set(used), key=lambda n: by_name[n]["index"]):
        for role, path in run_reader.evidence(by_name[name]):
            inventory.add(path, role)
    for name in sorted({route["step"]} if route else set()) + sorted({f["step"] for f in repairs}):
        if by_name[name]["log"]:
            inventory.add(by_name[name]["log"], "log")
    for entry in extracted:
        inventory.add(entry["path"], "parasitics")
    for row in rows:
        for path in (row.get("extraction") or {}).get("paths", []) + (row.get("extraction") or {}).get("absent", []):
            inventory.add(path, "parasitics")  # a file that is not there has its warning from the extraction check
    for entry in library_files:
        inventory.add(entry["path"] or entry["name"], "library")
    return {"contract": CONTRACT, "status": "completed", "tool": tool(), "input_files": inventory.record(),
            "outputs": [], "measurements": measurements, "diagnostics": diagnostics, "report": report}


def compare(request):
    root = request["root"]
    run, error = run_dir(request)
    if error:
        return failure(error)
    against, error = run_dir(request, "against")
    if error:
        return failure(error)
    result = run_reader.compare(run, against)
    source = "{} against {}".format(display(run, root), display(against, root))
    measurements = {"settings_changed": measured(len(result["settings"]), "", source),
                    "steps_compared": measured(result["common_steps"], "", source),
                    "steps_not_compared": measured(result["unmatched_steps"], "", source),
                    "steps_different": measured(len(result["differences"]), "", source)}
    if result["verdict"] == "other_input":
        measurements["effect"] = {"value": None, "unit": "", "status": "failed", "source": source,
                                  "reason": "the runs differ before the first step that reads a changed setting"}
    elif result["verdict"] == "not_comparable":
        measurements["effect"] = missing("", "not run: no step of the two runs reads a changed setting" if result["unread"] else (
            "not run: no step that reads a changed setting ended in both runs (the first one is {})".format(result["first_reader"])))
    elif result["verdict"] == "same_settings":
        measurements["effect"] = missing("", "the runs have the same settings")
    else:
        measurements["effect"] = measured(1 if result["verdict"] == "effect" else 0, "", source)
    report = ["setting: old -> new"]
    for key, (old, new) in list(result["settings"].items())[:20]:
        report.append("{}: {} -> {}".format(key, json.dumps(old), json.dumps(new)))
    report.append("first step that reads a changed setting: {}".format(result["first_reader"] or "-"))
    report.append("first step with a different result: {}".format(result["first_difference"] or "none"))
    for difference in result["differences"][:8]:
        for key, (old, new) in list(difference["metrics"].items())[:6]:
            report.append("{}  {}: {} -> {}".format(difference["step"], key, old, new))
        if difference["views"]:
            report.append("{}  different netlist views: {}".format(difference["step"], ", ".join(difference["views"])))
    # The record: the two configurations, then the files of the steps that decide the verdict.
    inventory = Inventory(root)
    for role, path in [("config", os.path.join(d, "resolved.json")) for d in (run, against)] + result["evidence"]:
        inventory.add(path, role)
    return {"contract": CONTRACT, "status": "completed", "tool": tool(), "input_files": inventory.record(),
            "outputs": [], "measurements": measurements, "diagnostics": [compare_diagnostic(result, run, against, root)],
            "report": report}


def launcher_path():
    """The directories that the `librelane` launcher on PATH puts first in PATH (a shell launcher with a line
    `export PATH=<dir>:${PATH}`), or an empty list."""
    launcher = shutil.which("librelane")
    if not launcher:
        return []
    try:
        with open(launcher, errors="replace") as f:
            text = f.read(4000)
    except OSError:
        return []
    if not text.startswith("#!") or "\0" in text:
        return []
    out = []
    for m in re.finditer(r"^\s*(?:export\s+)?PATH=([^\n]*)$", text, re.M):
        for part in m.group(1).strip().strip('"').split(":"):
            part = os.path.expandvars(part.strip())
            if part and "PATH" not in part and os.path.isdir(part):
                out.append(part)
    return out


def find_step(steps, wanted):
    wanted = str(wanted)
    exact = [s for s in steps if s["name"] == wanted or str(s["index"]) == wanted.lstrip("0")]
    if exact:
        return exact[0], None
    by_id = [s for s in steps if s["id"].lower() == wanted.lower()]
    if len(by_id) == 1:
        return by_id[0], None
    if len(by_id) > 1:
        return None, "the step id {} is used {} times in the run ({}): give the step number".format(
            wanted, len(by_id), ", ".join(s["name"] for s in by_id))
    return None, "the run has no step '{}'. Steps: {}".format(wanted, ", ".join(s["name"] for s in steps))


def attempt_names(work):
    """The names of the files of one replay in the work directory: (configuration, log, output directory). The
    first replay of a work directory has config.json, replay.log and out. A work directory that has a replay
    already keeps it: the next replay has config-2.json, replay-2.log and out-2."""
    number = 1
    while True:
        suffix = "" if number == 1 else "-{}".format(number)
        names = ("config{}.json".format(suffix), "replay{}.log".format(suffix), "out" + suffix)
        if not any(os.path.lexists(os.path.join(work, name)) for name in names):
            return names
        number += 1


def written(state, key, directory):
    """The file of the view `key` of a state when the step wrote it into its own directory, else None."""
    name = os.path.basename(str((state or {}).get(key) or "")) if isinstance(state, dict) else ""
    path = os.path.join(directory, name)
    return path if name and os.path.isfile(path) else None


def replay(request):
    root, work = request["root"], request["work_dir"]
    inputs = request.get("inputs") or {}
    run, error = run_dir(request)
    if error:
        return failure(error)
    steps = run_reader.steps_of(run)
    step, error = find_step(steps, inputs.get("step", ""))
    if error:
        return failure(error)
    config_path = os.path.join(step["dir"], "config.json")
    config = run_reader.load(config_path)
    if not isinstance(config, dict):
        return failure("step {} has no config.json: it cannot be replayed".format(step["name"]))
    overrides = inputs.get("set") or {}
    if not isinstance(overrides, dict):
        return failure("input 'set' must be an object of flow variables")
    unknown = [k for k in overrides if k not in config]
    if unknown:
        readers = {k: [s["name"] for s in steps if k in s["variables"]] for k in unknown}
        return failure("step {} ({}) does not read {}: a change of it has no effect on this step. {}".format(
            step["name"], step["id"], ", ".join(unknown),
            " ".join("{} is read by: {}.".format(k, ", ".join(v) if v else "no step of this run") for k, v in readers.items())))
    state_in = inputs.get("state_in")
    state_path = os.path.join(step["dir"], "state_in.json") if not state_in else (
        state_in if os.path.isabs(state_in) else os.path.join(root, state_in))
    if not os.path.isfile(state_path):
        return failure("the input state {} is not there".format(display(state_path, root)))
    config.update(overrides)
    # The files of this replay have their own names: a result of an earlier replay in the same work directory
    # (the command line with the same --out) is not a result of this one.
    config_name, log_name, out_name = attempt_names(work)
    replay_config, replay_log, out_dir = (os.path.join(work, name) for name in (config_name, log_name, out_name))
    with open(replay_config, "w") as f:
        json.dump(config, f, indent=1)
    env = dict(os.environ)
    first = launcher_path()
    if first:
        env["PATH"] = ":".join(first + [env.get("PATH", "")])
    argv = [sys.executable, "-m", "librelane.steps", "run", "-c", replay_config, "-i", state_path, "-o", out_dir,
            "--hide-progress-bar", "--log-level", "ERROR"]
    started = time.time()
    exit_code = None
    with open(replay_log, "w") as log:
        try:
            exit_code = subprocess.call(argv, cwd=root, env=env, stdout=log, stderr=subprocess.STDOUT)
        except OSError as e:
            log.write("could not start: {}\n".format(e))
    runtime = round(time.time() - started, 2)
    commands = [{"argv": argv, "exit_code": exit_code, "runtime_s": runtime}]
    source = display(out_dir, root)
    # The replay has a result when the step runner ended with exit code 0 and wrote a complete output state.
    state_file = os.path.join(out_dir, "state_out.json")
    new_state = run_reader.load(state_file)
    if exit_code != 0:
        fault = "the step runner did not start" if exit_code is None else "the step runner ended with exit code {}".format(exit_code)
    elif not os.path.isfile(state_file):
        fault = "it wrote no state_out.json"
    elif not isinstance(new_state, dict):
        fault = "its state_out.json is not a JSON object (a file that is cut or damaged)"
    else:
        fault = None
    new_metrics = run_reader._fresh(out_dir) if fault is None else None
    measurements = {"runtime_s": measured(runtime, "s", "adapter")}
    diagnostics, report = [], []
    logs = sorted(n for n in os.listdir(out_dir) if n.endswith(".log")) if os.path.isdir(out_dir) else []
    log_path = os.path.join(out_dir, logs[0]) if logs else replay_log
    text = orlog.read_text(log_path) if os.path.isfile(log_path) else ""
    found = orlog.messages(text)
    for table in orlog.repair_tables(text):
        for finding in orlog.diagnose_repair(table, found):
            diagnostics.append(warning("{} repair table at line {}: {}".format(table["kind"], table["line"], finding["message"]),
                                       "{}:{}".format(display(log_path, root), table["line"])))
    for message in found:
        if message["severity"] in ("error", "critical"):
            diagnostics.append({"severity": "error", "message": "[{}] {}".format(message["code"], message["text"]),
                                "source": "{}:{}".format(display(log_path, root), message["line"])})
    # The outputs: each file that the step wrote, whatever its kind (a database, a layout and a SPEF file are results
    # of the step as the reports are). A file that the output state names is a view.
    outputs = [file_entry(path, root) for path in (replay_config, replay_log)]
    views = {os.path.realpath(path) for _, path in run_reader.state_views(new_state)}
    for base, dirs, names in os.walk(out_dir):
        dirs.sort()
        for name in sorted(names):
            path = os.path.join(base, name)
            if os.path.isfile(path):
                outputs.append(file_entry(path, root, "view" if os.path.realpath(path) in views else None))
    # The record: the configuration and the input state of the step, and the views that the input state names (the
    # step reads them).
    inventory = Inventory(root)
    inventory.add(config_path, "config")
    inventory.add(state_path, "state")
    for key, name in run_reader.state_views(run_reader.load(state_path)):
        if not inventory.add(run_reader.local_path(name, run) or name, "view"):
            diagnostics.append(warning(
                "the input state names the view {} at {}, and the file is not there: its hash is not in the record.".format(key, name),
                display(state_path, root)))
    files = inventory.record()
    if new_metrics is None:
        tail = [l for l in text.splitlines() if l.strip()][-4:]
        diagnostics.insert(0, {"severity": "error", "source": display(log_path, root), "message":
                               "not run: the replay of step {} has no result: {}. Last lines: {}".format(
                                   step["name"], fault, " | ".join(tail) or "(empty log)")})
        for name in ("metrics_changed", "views_changed"):
            measurements[name] = {"value": None, "unit": "", "status": "failed", "source": display(log_path, root),
                                  "reason": "the replay has no result: " + fault}
        return {"contract": CONTRACT, "status": "failed", "tool": tool(), "commands": commands, "input_files": files,
                "outputs": outputs, "measurements": measurements, "diagnostics": diagnostics}
    old_metrics = step["fresh"]
    changed = [k for k in sorted(new_metrics) if not run_reader.VOLATILE.search(k) and old_metrics.get(k) != new_metrics[k]]
    changed.sort(key=lambda k: (not k.startswith("timing__"), k))
    # A metric of the step in the run that the replay did not compute is a difference too (an override that takes
    # a corner away, a step that ends earlier). The replay has no number for it.
    removed = [k for k in sorted(old_metrics) if not run_reader.VOLATILE.search(k) and k not in new_metrics]
    removed.sort(key=lambda k: (not k.startswith("timing__"), k))
    # A netlist view differs when both sides wrote it with another content, and when only one side wrote it.
    old_state = run_reader.load(os.path.join(step["dir"], "state_out.json"))
    views = []
    for key in run_reader.NETLIST_KEYS:
        new_file, old_file = (written(state, key, directory) for state, directory in ((new_state, out_dir), (old_state, step["dir"])))
        if new_file and old_file:
            if run_reader.sha256(new_file) != run_reader.sha256(old_file):
                views.append(key)
        elif old_file:
            views.append(key + " (not written by the replay)")
        elif new_file:
            views.append(key + " (not written by the step in the run)")
    measurements["metrics_changed"] = measured(len(changed) + len(removed), "", source)
    measurements["metrics_removed"] = measured(len(removed), "", source)
    measurements["views_changed"] = measured(len(views), "", source)
    level = run_reader.level_of(step, steps)
    # A number with the level "extracted" is a result only when the SPEF files of the replay have wire resistance.
    check = run_reader.replay_extraction(out_dir, step, run, steps) if level == "extracted" else None
    if check and check["status"] != "valid":
        diagnostics.append(warning(check["message"], source))
    report.append("metric: value in the run -> value of the replay (step {}, {}{})".format(
        step["name"], run_reader.LEVEL_TEXT[level], "" if not check or check["status"] == "valid" else (
            "; SPEF invalid: no result" if check["status"] == "invalid" else "; SPEF not checked: no result")))
    for key in changed[:MAX_REPORT]:
        old, new = old_metrics.get(key, "-"), new_metrics[key]
        report.append("{}: {} -> {}".format(key, "missing (non-finite)" if nonfinite(old) else old,
                                            "missing (non-finite)" if nonfinite(new) else new))
        if isinstance(new_metrics[key], (int, float)) and len(measurements) < 40:
            if check and check["status"] != "valid":
                measurements[key] = not_extracted(check, new_metrics[key], "", source)
            else:
                measurements[key] = measured(new_metrics[key], "", source, level=level)
    if len(changed) > MAX_REPORT:
        report.append("... {} more in {}".format(len(changed) - MAX_REPORT, display(os.path.join(out_dir, "or_metrics_out.json"), root)))
    for key in removed[:MAX_REPORT]:
        report.append("{}: {} -> not computed by the replay".format(key, old_metrics[key]))
        if isinstance(old_metrics[key], (int, float)) and not isinstance(old_metrics[key], bool) and len(measurements) < 40:
            measurements[key] = dict(missing("", "not run: the replay did not compute this metric; the step in the run gave {}".format(
                old_metrics[key])), source=source)
    if len(removed) > MAX_REPORT:
        report.append("... {} more metrics of the step in the run that the replay did not compute".format(len(removed) - MAX_REPORT))
    if views:
        report.append("different netlist views: {}".format(", ".join(views)))
    if overrides and not changed and not removed and not views:
        diagnostics.append(warning(
            ("the replay with {} gives the same metrics and the same netlists as the step in the run: the setting has "
             "no effect at this step. Do not record it as a change of the design. Check how the flow script uses the "
             "variable (unit, rounding, a condition).").format(", ".join("{}={}".format(k, json.dumps(v)) for k, v in overrides.items())), source))
    elif removed:
        diagnostics.append(warning(
            ("the replay did not compute {} of the {} metrics of step {} in the run ({}{}). They have no value in this "
             "record: do not read a missing metric as a metric that passes.").format(
                 len(removed), len([k for k in old_metrics if not run_reader.VOLATILE.search(k)]), step["name"],
                 ", ".join(removed[:3]), ", ..." if len(removed) > 3 else ""), source))
    report.append("state of the replay: {}".format(display(os.path.join(out_dir, "state_out.json"), root)))
    return {"contract": CONTRACT, "status": "completed", "tool": tool(), "commands": commands, "input_files": files,
            "outputs": outputs, "measurements": measurements, "diagnostics": diagnostics, "report": report}


TOOLS = (("librelane", ["--version"]), ("openroad", ["-version"]), ("sta", ["-version"]), ("yosys", ["-V"]),
         ("klayout", ["-v"]), ("magic", ["--version"]), ("netgen", ["-batch", "quit"]), ("verilator", ["--version"]),
         ("iverilog", ["-V"]), ("vvp", ["-V"]))
# The views that the report counts for each library, with the file name endings of each format. A name can have
# the ending of a compressed file after it. The endings are those of the formats, not of one PDK.
VIEWS = (("lib", (".lib",)), ("lef", (".lef", ".tlef")), ("gds", (".gds", ".gds2", ".gdsii")), ("verilog", (".v", ".sv")))
COMPRESSED = (".gz", ".bz2", ".xz", ".zst")


def view_files(directory, endings):
    """The files of a view directory: (the number with one of the endings, the names of the other files). Upper
    and lower case are the same; a compressed file counts by the name before the ending of the compression."""
    count, other = 0, []
    for name in sorted(os.listdir(directory)) if os.path.isdir(directory) else []:
        if not os.path.isfile(os.path.join(directory, name)):
            continue
        low = name.lower()
        for ending in COMPRESSED:
            if low.endswith(ending):
                low = low[:-len(ending)]
                break
        if low.endswith(endings):
            count += 1
        else:
            other.append(name)
    return count, other


def start(argv, env):
    """(exit code or None, the first line of the output) of a version command."""
    try:
        done = subprocess.run(argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60,
                              stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        return None, str(e)
    lines = [l.strip() for l in done.stdout.decode(errors="replace").splitlines() if l.strip()]
    return done.returncode, (lines[0] if lines else "")[:160]


def preflight(request):
    root = request["root"]
    inputs = request.get("inputs") or {}
    known = [name for name, _ in TOOLS]
    wanted = inputs.get("tools")
    if wanted is None or wanted == []:
        wanted = known
    # A name that the check does not know has no version command: no tool is checked under it. The request fails
    # with the name, so that a wrong spelling is not a check with zero failures.
    if not isinstance(wanted, list) or not all(isinstance(name, str) for name in wanted):
        return failure("input 'tools' must be a list of tool names (known: {}); it is {}".format(", ".join(known), json.dumps(wanted)))
    unknown = [name for name in wanted if name not in known]
    if unknown:
        return failure("input 'tools' has {} that this check does not know: {}. No tool was checked. The known tools are: {}.".format(
            "a name" if len(unknown) == 1 else "names", ", ".join(repr(name) for name in unknown), ", ".join(known)))
    flow_env = dict(os.environ)
    first = launcher_path()
    if first:
        flow_env["PATH"] = ":".join(first + [flow_env.get("PATH", "")])
    measurements, diagnostics, report = {}, [], ["tool  state  path  version"]
    found = failed = 0
    for name, arguments in TOOLS:
        if name not in wanted:
            continue
        path = shutil.which(name, path=flow_env["PATH"])
        if not path:
            report.append("{}  not found".format(name))
            diagnostics.append(warning("the tool {} is not on PATH".format(name), "preflight"))
            failed += 1
            continue
        code, line = start([path] + arguments, flow_env)
        if code != 0:
            failed += 1
            report.append("{}  DOES NOT START  {}  {}".format(name, path, line))
            diagnostics.append(warning("the tool {} ({}) does not start (exit code {}): {}".format(name, path, code, line), "preflight"))
            continue
        found += 1
        report.append("{}  ok  {}  {}".format(name, path, line))
        other = shutil.which(name)
        if other and os.path.realpath(other) != os.path.realpath(path):
            _, other_line = start([other] + arguments, dict(os.environ))
            if other_line != line:
                diagnostics.append(warning(
                    ("two builds of {}: the librelane launcher uses {} ({}); the default PATH has {} ({}). Record the "
                     "version of the build that the flow uses, and run single steps with the PATH of the launcher.").format(
                         name, path, line, other, other_line), "preflight"))
    measurements["tools_ok"] = measured(found, "", "preflight")
    measurements["tools_failed"] = measured(failed, "", "preflight")
    pdk_root, pdk = inputs.get("pdk_root") or os.environ.get("PDK_ROOT"), inputs.get("pdk") or os.environ.get("PDK")
    libraries = 0
    if pdk_root and pdk and os.path.isdir(os.path.join(pdk_root, pdk, "libs.ref")):
        base = os.path.join(pdk_root, pdk, "libs.ref")
        for library in sorted(os.listdir(base)):
            if not os.path.isdir(os.path.join(base, library)):
                continue
            counts = []
            for view, endings in VIEWS:
                count, other = view_files(os.path.join(base, library, view), endings)
                counts.append("{} {}{}".format(view, count, " ({} other file{})".format(len(other), "" if len(other) == 1 else "s") if other else ""))
                if other:
                    # A file with another name is not counted: a count of 0 alone would say that the view is empty.
                    diagnostics.append(warning(
                        ("pdk {} library {}: the view directory {} has {} file{} with another name than {} (with or without "
                         "{}): {}{}. They are not counted. Check that the flow can read them.").format(
                             pdk, library, view, len(other), "" if len(other) == 1 else "s", ", ".join("*" + e for e in endings),
                             ", ".join(COMPRESSED), ", ".join(other[:5]), ", ..." if len(other) > 5 else ""),
                        os.path.join(pdk_root, pdk, "libs.ref", library, view)))
            # The other view directories of the library: the number of files in each.
            known = [view for view, _ in VIEWS]
            more = []
            for view in sorted(os.listdir(os.path.join(base, library))):
                directory = os.path.join(base, library, view)
                if view not in known and os.path.isdir(directory):
                    more.append("{} {}".format(view, sum(1 for n in os.listdir(directory) if os.path.isfile(os.path.join(directory, n)))))
            report.append("pdk {} library {}: {}{}".format(pdk, library, ", ".join(counts), "; other views: " + ", ".join(more) if more else ""))
            libraries += 1
        measurements["pdk_libraries"] = measured(libraries, "", os.path.join(pdk_root, pdk, "libs.ref"))
    else:
        measurements["pdk_libraries"] = missing("", "no libs.ref directory for PDK_ROOT={} PDK={}".format(pdk_root, pdk))
        diagnostics.append(warning("the PDK was not found: PDK_ROOT={} PDK={} has no libs.ref directory".format(pdk_root, pdk), "preflight"))
    usage = shutil.disk_usage(root)
    free_gb = round(usage.free / 1e9, 1)
    measurements["disk_free_gb"] = measured(free_gb, "GB", display(root, root))
    need = float(inputs.get("min_free_gb", 5))
    if free_gb < need:
        diagnostics.append(warning("the design root has {} GB free; the request needs {} GB (min_free_gb)".format(free_gb, need), "preflight"))
    try:
        probe = os.path.join(request["work_dir"], "write.probe")
        with open(probe, "w") as f:
            f.write("x" * 4096)
        os.remove(probe)
        measurements["writable"] = measured(1, "", "work directory")
    except OSError as e:
        measurements["writable"] = measured(0, "", "work directory")
        diagnostics.append(warning("a write to the work directory failed ({}): a full disk or a user quota".format(e), "preflight"))
    return {"contract": CONTRACT, "status": "completed", "tool": tool(), "input_files": {"complete": True, "files": []},
            "outputs": [], "measurements": measurements, "diagnostics": diagnostics, "report": report}


def main(argv):
    if len(argv) != 2:
        sys.stderr.write("usage: librelane_adapter.py <request.json>\n")
        return 2
    with open(argv[1]) as f:
        request = json.load(f)
    if request.get("contract") != CONTRACT:
        sys.stderr.write("unsupported contract: {}\n".format(request.get("contract")))
        return 2
    operation = {"read": read, "compare": compare, "replay": replay, "preflight": preflight}.get(request.get("operation"))
    response = failure("unknown operation: {}".format(request.get("operation"))) if operation is None else operation(request)
    response["adapter_version"] = ADAPTER_VERSION
    tmp = request["response_path"] + ".tmp"
    with open(tmp, "w") as f:
        json.dump(response, f, indent=1, allow_nan=False)
    os.replace(tmp, request["response_path"])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
