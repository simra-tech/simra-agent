"""Reader for a LibreLane run directory (runs/<tag>): steps, fresh metrics of each step, the evidence level of
each timing number, the libraries that each corner loaded, and the difference between two runs.

Pure file reading. It has no PDK facts: corner names, library paths and variables come from the run itself.
"""

import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.realpath(__file__))


def _openroad_log():
    """The log readers of the openroad adapter: a sibling directory, or a directory of SIMRA_ADAPTER_DIRS."""
    candidates = []
    for entry in (os.environ.get("SIMRA_ADAPTER_DIRS") or "").split(":"):
        name, _, path = entry.partition("=")
        if name == "openroad" and path:
            candidates.append(path)
    candidates.append(os.path.join(os.path.dirname(HERE), "openroad"))
    for directory in candidates:
        if os.path.isfile(os.path.join(directory, "openroad_log.py")):
            if directory not in sys.path:
                sys.path.insert(0, directory)
            import openroad_log
            return openroad_log
    raise ImportError("the librelane adapter needs the openroad adapter (openroad_log.py); searched: " + ", ".join(candidates))


orlog = _openroad_log()
import openroad_spef as orspef  # noqa: E402  (a module of the openroad adapter, on sys.path after _openroad_log)

LEVELS = ("no_wires", "placement_estimate", "global_route", "extracted")
LEVEL_TEXT = {"no_wires": "no wires", "placement_estimate": "wires estimated from the placement",
              "global_route": "wires from the global route", "extracted": "extracted wires"}
VOLATILE = re.compile(r"(^|__)(runtime|memory|cpu|peak)", re.I)
NETLIST_KEYS = ("nl", "pnl")


def load(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def design_dir_of(run):
    """The design directory on this machine: the parent of the runs directory."""
    return os.path.dirname(os.path.dirname(os.path.abspath(run)))


def local_path(path, run):
    """The file of a path that the run recorded, on this machine. A run can be read at another place than the
    place where it was made (a container mount): then the recorded design directory is replaced with the present
    one. None when the file is not there."""
    if os.path.isfile(path):
        return path
    recorded = (load(os.path.join(run, "resolved.json")) or {}).get("DESIGN_DIR")
    if recorded and path.startswith(recorded.rstrip("/") + "/"):
        moved = os.path.join(design_dir_of(run), path[len(recorded.rstrip("/")) + 1:])
        if os.path.isfile(moved):
            return moved
    return None


def state_views(state):
    """The files that a state names: [(key, path)]. A view is a path, or an object of paths (one for each corner);
    "metrics" is no view."""
    out = []
    for key, value in sorted((state or {}).items()) if isinstance(state, dict) else []:
        if key == "metrics":
            continue
        for name, path in sorted(value.items()) if isinstance(value, dict) else [(None, value)]:
            if isinstance(path, str) and path:
                out.append((key if name is None else "{} ({})".format(key, name), path))
    return out


def is_run(path):
    return os.path.isfile(os.path.join(path, "resolved.json")) and any(
        re.match(r"\d+-", n) for n in os.listdir(path))


def state_of(directory):
    """The output state of a step directory: "complete" (state_out.json is a JSON object), "missing" (no file) or
    "damaged" (a file that is not a JSON object, for example a file that is cut)."""
    path = os.path.join(directory, "state_out.json")
    if not os.path.isfile(path):
        return "missing"
    return "complete" if isinstance(load(path), dict) else "damaged"


def steps_of(run):
    """The steps of a run in order: [{index, name, dir, id, done, state, runtime, fresh, log}]. A step is done when
    its output state is complete (state: see state_of). fresh is the dict of the metrics that this step computed
    (not the metrics that it carried over from the steps before it); a step that is not done has none."""
    steps = []
    for name in os.listdir(run):
        m = re.match(r"(\d+)-(.+)$", name)
        directory = os.path.join(run, name)
        if not m or not os.path.isdir(directory):
            continue
        config = load(os.path.join(directory, "config.json")) or {}
        state = state_of(directory)
        step = {"index": int(m.group(1)), "name": name, "dir": directory,
                "id": (config.get("meta") or {}).get("step") or m.group(2),
                "done": state == "complete", "state": state,
                "variables": sorted(k for k in config if k != "meta")}
        try:
            with open(os.path.join(directory, "runtime.txt")) as f:
                step["runtime"] = f.read().strip()
        except OSError:
            step["runtime"] = None
        logs = sorted(n for n in os.listdir(directory) if n.endswith(".log"))
        step["log"] = os.path.join(directory, logs[0]) if logs else None
        step["fresh"] = _fresh(directory) if step["done"] else {}
        steps.append(step)
    return sorted(steps, key=lambda s: s["index"])


METRIC_LINE = re.compile(r"^%OL_METRIC(?:_[A-Z])?[ \t]+(\S+)[ \t]", re.M)
ERROR_LINE = re.compile(r"^\s*\[?error\b", re.I)


def corner_logs(directory):
    """The corner logs of a timing step of all corners: {corner: path of <corner>/sta.log}."""
    return {n: os.path.join(directory, n, "sta.log") for n in sorted(os.listdir(directory))
            if os.path.isfile(os.path.join(directory, n, "sta.log"))}


def _fresh(directory):
    own = load(os.path.join(directory, "or_metrics_out.json"))
    if isinstance(own, dict):
        return own
    state_in = load(os.path.join(directory, "state_in.json"))
    after = (load(os.path.join(directory, "state_out.json")) or {}).get("metrics") or {}
    # Without the input state, no metric can be told from a carried one.
    before = (state_in or {}).get("metrics") or {}
    fresh = {k: v for k, v in after.items() if k not in before or before[k] != v} if isinstance(state_in, dict) else {}
    # A metric that a corner log of the step printed is a metric of this step, also with the value of before. A
    # corner log without the metric line is no evidence: the tool can end with an error and no result.
    for log in corner_logs(directory).values():
        try:
            text = orlog.read_text(log)
        except (OSError, EOFError, ValueError):
            continue
        for key in METRIC_LINE.findall(text):
            if key in after:
                fresh[key] = after[key]
    return fresh


def evidence(step):
    """The files that give the metrics of a step: [(role, path)]. With or_metrics_out.json, this file. Without it,
    the two states (the metrics of the step are their difference); they have the role "metrics" too. The corner
    logs come with both: they have the metric lines, and they name the library and the SPEF file of the corner."""
    own = os.path.join(step["dir"], "or_metrics_out.json")
    if isinstance(load(own), dict):
        files = [("metrics", own)]
    else:
        files = [("metrics", os.path.join(step["dir"], name)) for name in ("state_in.json", "state_out.json")
                 if os.path.isfile(os.path.join(step["dir"], name))]
    return files + [("log", path) for path in corner_logs(step["dir"]).values()]


def corners_not_run(steps):
    """The corner logs of the completed steps that gave no metric of their corner: the timing analysis of this
    corner did not run in the step. [{step, corner, message}]"""
    out = []
    for step in steps:
        if not step["done"]:
            continue
        for corner, log in corner_logs(step["dir"]).items():
            if any(key.endswith("corner:" + corner) for key in step["fresh"]):
                continue
            try:
                lines = orlog.read_text(log).splitlines()
            except (OSError, EOFError, ValueError):
                lines = []
            at = next((k for k, line in enumerate(lines) if ERROR_LINE.match(line)), None)
            error = " (line {}: {})".format(at + 1, lines[at].strip()[:200]) if at is not None else ""
            out.append({"step": step["name"], "corner": corner, "message": (
                "step {} ({}): the log {}/sta.log has no metric of the corner {}{}: the timing analysis of this corner "
                "did not run in this step. A slack of this corner in the record is from an earlier step.").format(
                    step["name"], step["id"], corner, corner, error)})
    return out


def _has(steps, step, word):
    return any(word in s["id"] and s["done"] and s["index"] < step["index"] for s in steps)


def level_of(step, steps):
    """The evidence level of the timing and power numbers of a step, from the kind of the step and its place."""
    if step["id"].endswith("STAPrePNR"):
        return "no_wires"
    if step["id"].endswith("STAPostPNR"):
        return "extracted"
    if _has(steps, step, "GlobalRouting") or step["id"].endswith("GlobalRouting"):
        return "global_route"
    if _has(steps, step, "GlobalPlacement") or "Placement" in step["id"]:
        return "placement_estimate"
    return "no_wires"


def corners_of(run, steps):
    resolved = load(os.path.join(run, "resolved.json")) or {}
    corners = list(resolved.get("STA_CORNERS") or [])
    for step in steps:
        for key in step["fresh"]:
            if "corner:" in key and key.split("corner:")[-1] not in corners:
                corners.append(key.split("corner:")[-1])
    return corners, resolved.get("DEFAULT_CORNER")


def timing(run, steps):
    """One row for each corner and check: the last step that computed the worst slack, its value and its level.
    [{corner, check, value, step, level}]; value is None when no step computed it."""
    corners, _ = corners_of(run, steps)
    rows = []
    for corner in corners:
        for check in ("setup", "hold"):
            key = "timing__{}__ws__corner:{}".format(check, corner)
            last = None
            for step in steps:
                if step["done"] and key in step["fresh"]:
                    last = step
            rows.append({"corner": corner, "check": check, "value": last["fresh"][key] if last else None,
                         "step": last["name"] if last else None, "level": level_of(last, steps) if last else None})
    return rows


def check_extraction(rows, run, steps, findings, max_zero_fraction=None, max_bytes=None):
    """Adds "extraction" (an entry of extraction) to each timing row with the level "extracted"."""
    by_name = {s["name"]: s for s in steps}
    for name in sorted({r["step"] for r in rows if r["level"] == "extracted"}):
        mine = [r for r in rows if r["step"] == name and r["level"] == "extracted"]
        checks = extraction(by_name[name], sorted({r["corner"] for r in mine}), run, findings, max_zero_fraction, max_bytes)
        for row in mine:
            row["extraction"] = checks[row["corner"]]
    return rows


def carried(rows):
    """The findings about timing numbers of a lower level than the best level of the run: a list of texts."""
    known = [r for r in rows if r["level"]]
    if not known:
        return []
    best = max(LEVELS.index(r["level"]) for r in known)
    out = []
    low = {}
    for r in known:
        if LEVELS.index(r["level"]) < best:
            low.setdefault((r["step"], r["level"]), {}).setdefault(r["corner"], []).append(r)
    top = sorted({r["corner"] for r in known if LEVELS.index(r["level"]) == best})
    for (step, level), by_corner in sorted(low.items()):
        values = "; ".join("{}: {}".format(corner, ", ".join("{} {:+.3f} ns".format(r["check"], r["value"]) for r in group))
                           for corner, group in sorted(by_corner.items()))
        out.append(("the newest slack of {} corner(s) is from step {} ({}): {}. The later timing steps analysed only {}; "
                    "the metrics of the last state carry the old values. A number with {} for these corners needs "
                    "its own timing run (for example a replay of the last timing step with PNR_CORNERS set to the "
                    "corner).").format(len(by_corner), step, LEVEL_TEXT[level], values, ", ".join(top), LEVEL_TEXT[LEVELS[best]]))
    return out


def step_logs(step):
    """The logs of a step: its own log, and the sta.log of each corner directory of a timing step."""
    logs = [step["log"]] if step["log"] else []
    return logs + [os.path.join(step["dir"], n, "sta.log") for n in sorted(os.listdir(step["dir"]))
                   if os.path.isfile(os.path.join(step["dir"], n, "sta.log"))]


def libraries(steps):
    """The Liberty files that the timing steps loaded, by corner: {corner: [path]} (from the step logs)."""
    loaded = {}
    for step in steps:
        if "STA" not in step["id"]:
            continue
        for log in step_logs(step):
            try:
                text = orlog.read_text(log)
            except OSError:
                continue
            for entry in orlog.library_loads(text):
                paths = loaded.setdefault(entry["corner"], [])
                if entry["path"] not in paths:
                    paths.append(entry["path"])
    return loaded


def label_findings(loaded, run):
    """The corners whose name does not agree with the header of a library that the corner loaded: texts."""
    out = []
    for corner, paths in sorted(loaded.items()):
        for path in paths:
            real = local_path(path, run)
            if real is None:
                continue
            try:
                header = orlog.liberty_conditions(real)
            except (OSError, EOFError, ValueError):
                continue  # library_files gives the message
            wrong = orlog.label_mismatch(corner, header)
            if wrong:
                out.append(("corner {} loaded {}, and the header of this file (library {}) gives {}. The numbers of "
                            "this corner are numbers at the conditions of the file, not of the corner name.").format(
                                corner, path, header.get("library"), " and ".join(wrong)))
    return out


def library_files(loaded, run):
    """The Liberty files that the corners loaded, each once: [{corner, name, path, fault}]. path is the file on
    this machine, or None. fault is set when the check of the corner name against the header of the file did not
    run: the file is not there, or it cannot be read."""
    out, seen = [], set()
    for corner, paths in sorted(loaded.items()):
        for name in paths:
            if name in seen:
                continue
            seen.add(name)
            real = local_path(name, run)
            fault = None
            if real is None:
                fault = "the file is not there"
            else:
                try:
                    orlog.liberty_conditions(real)
                except (OSError, EOFError, ValueError) as e:
                    fault = "the file cannot be read: {}: {}".format(type(e).__name__, e)
            out.append({"corner": corner, "name": name, "path": real, "fault": fault})
    return out


def repair_findings(steps):
    out = []
    for step in steps:
        if not step["log"] or not re.search(r"Resizer|Repair", step["id"]):
            continue
        try:
            text = orlog.read_text(step["log"])
        except OSError:
            continue
        found = orlog.messages(text)
        for table in orlog.repair_tables(text):
            for finding in orlog.diagnose_repair(table, found):
                out.append({"step": step["name"], "line": table["line"], "pattern": finding["pattern"],
                            "message": "step {} ({} repair table at line {}): {}".format(
                                step["name"], table["kind"], table["line"], finding["message"])})
    return out


MAX_SPEF_BYTES = 200 * 1024 * 1024


def spef_files(steps):
    """The SPEF files that the steps of the run wrote (in the step directory, or one level below): [(step, path)]."""
    out = []
    for step in steps:
        found = []
        for base, dirs, names in os.walk(step["dir"]):
            if os.path.relpath(base, step["dir"]).count(os.sep) >= 1:
                dirs[:] = []
            found += [os.path.join(base, n) for n in names if n.endswith((".spef", ".spef.gz"))]
        out += [(step, path) for path in sorted(found)]
    return out


def check_spef_file(path, name, max_zero_fraction=None, max_bytes=None):
    """The resistance check of one SPEF file: {file, path, status, message}. status is "valid", "invalid" or
    "not run" (a file above max_bytes, default MAX_SPEF_BYTES, is not read; a file that cannot be read)."""
    limit = orspef.MAX_ZERO_FRACTION if max_zero_fraction is None else max_zero_fraction
    max_bytes = MAX_SPEF_BYTES if max_bytes is None else max_bytes
    out = {"file": name, "path": path, "status": "not run", "message": None}
    if os.path.getsize(path) > max_bytes:
        out["message"] = ("the resistance check of {} did not run: the file has {:.0f} MB (the limit of this read is {:.0f} MB). "
                          "Read the run again with a higher limit (input max_spef_mb), or run the openroad adapter, "
                          "operation spef, on it.").format(name, os.path.getsize(path) / 1e6, max_bytes / 1e6)
        return out
    try:
        counts = orspef.read_spef(path)
    except (OSError, EOFError, ValueError) as e:
        # A file that cannot be read stays in the list: its check did not run.
        out["message"] = ("the resistance check of {} did not run: the file cannot be read ({}: {}). A .gz file must be "
                          "gzip data, and complete.").format(name, type(e).__name__, e)
        return out
    out["status"], reason = orspef.check_spef(counts, limit)
    if out["status"] == "invalid":
        out["message"] = ("the extracted file {} is invalid: {} The slack numbers of this run with extracted wires used it. "
                          "Find where the extraction takes the layer resistance from (the rule file of the extractor, or the "
                          "technology LEF), and check that this source has resistance values.").format(name, reason)
    return out


def spef_findings(steps, max_zero_fraction=None, max_bytes=None):
    """The resistance check of each SPEF file of the run: [{step, index, file, path, status, message}] (see
    check_spef_file)."""
    out = []
    for step, path in spef_files(steps):
        name = os.path.join(step["name"], os.path.relpath(path, step["dir"]))
        out.append(dict(check_spef_file(path, name, max_zero_fraction, max_bytes), step=step["name"], index=step["index"]))
    return out


SPEF_LOAD = re.compile(r"Reading top-level design parasitics for the '([^']+)' corner at '([^']+)'")


def spef_loads(step):
    """The SPEF files of the top-level design that a timing step loaded, by corner: {corner: [path]} (from the
    logs of the step)."""
    loaded = {}
    for log in step_logs(step):
        try:
            text = orlog.read_text(log)
        except OSError:
            continue
        for corner, path in SPEF_LOAD.findall(text):
            if path not in loaded.setdefault(corner, []):
                loaded[corner].append(path)
    return loaded


def extraction(step, corners, run, findings, max_zero_fraction=None, max_bytes=None):
    """The extraction behind the numbers of a timing step with the level "extracted", for each corner:
    {corner: {status, file, message, listed, paths, absent}}.

    status is "valid" (each SPEF file that the step loaded for the corner passed the resistance check), "invalid"
    (one of them has no wire resistance) or "not run" (the check of one of them did not run, or no file is known).
    A number of the step is a result with extracted wires only for "valid". The files are those that the log of
    the corner names. When the log names none, they are the SPEF files that the earlier steps of the run wrote.
    findings is the list of spef_findings of the run; listed is true when the message is the message of an entry
    of this list.
    paths are the files of the check on this machine; absent are the files that the log names and that
    are not there.
    """
    by_path = {os.path.realpath(f["path"]): f for f in findings}
    loads = spef_loads(step)
    out = {}
    for corner in corners:
        checks = []
        for recorded in loads.get(corner, []):
            local = local_path(recorded, run)
            if local is None:
                checks.append({"file": recorded, "path": None, "status": "not run", "listed": False, "message": (
                    "the SPEF file {} that step {} loaded for the corner {} is not there: its resistance check did "
                    "not run.").format(recorded, step["name"], corner)})
                continue
            key = os.path.realpath(local)
            if key not in by_path:
                by_path[key] = dict(check_spef_file(local, recorded, max_zero_fraction, max_bytes), listed=False)
            checks.append(by_path[key])
        if not checks:
            checks = [f for f in findings if f["index"] < step["index"]]
        if not checks:
            checks = [{"file": None, "status": "not run", "listed": False, "message": (
                "the logs of step {} name no SPEF file{}, and no earlier step of the run wrote one: the extraction "
                "behind its numbers cannot be checked.").format(step["name"], " for the corner {}".format(corner) if corner else "")}]
        worst = next((c for c in checks if c["status"] == "invalid"), None) or next(
            (c for c in checks if c["status"] != "valid"), None)
        out[corner] = {"status": worst["status"] if worst else "valid", "file": (worst or checks[0])["file"],
                       "message": worst["message"] if worst else None, "listed": (worst or {}).get("listed", True),
                       "paths": [c["path"] for c in checks if c.get("path")],
                       "absent": [c["file"] for c in checks if c["file"] and not c.get("path")]}
    return out


def replay_extraction(out_dir, step, run, steps, max_zero_fraction=None, max_bytes=None):
    """The extraction behind the numbers of a replay of a timing step with the level "extracted": one entry of
    extraction, the worst over the corners of the replay. The files are those that the logs of the replay name;
    without them, the SPEF files that the steps of the run before this step wrote."""
    replayed = {"dir": out_dir, "log": None, "name": step["name"], "index": step["index"]}
    earlier = spef_findings([s for s in steps if s["index"] < step["index"]], max_zero_fraction, max_bytes)
    checks = list(extraction(replayed, sorted(spef_loads(replayed)) or [None], run, earlier, max_zero_fraction, max_bytes).values())
    return next((c for c in checks if c["status"] == "invalid"), None) or next(
        (c for c in checks if c["status"] != "valid"), checks[0])


def not_extracted_reason(check, value, unit=""):
    """The reason of a measurement that is not a result with extracted wires (check: an entry of extraction)."""
    if check["status"] == "invalid":
        why = "not a result with extracted wires: the SPEF file {} of this timing run is invalid (no wire resistance).".format(check["file"])
    elif check["file"] is None:
        why = "not run: no SPEF file of this timing run is known, so its extraction is not checked."
    else:
        why = "not run: the resistance check of the SPEF file {} of this timing run did not run.".format(check["file"])
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        why += " The tool gave {}{}.".format("{:+}".format(round(value, 6)) if isinstance(value, float) else value, " " + unit if unit else "")
    return why


def routing(steps):
    """The global-route usage of the last global routing step, die-wide and scaled to the core area:
    {step, usage_pct, core_area, die_area, core_usage_pct_estimate, overflow, wirelength_um} or None."""
    for step in reversed(steps):
        if not step["id"].endswith("GlobalRouting") or not step["log"]:
            continue
        try:
            table = orlog.global_route(orlog.read_text(step["log"]))
        except OSError:
            table = None
        if not table or not table["total"]:
            continue
        core, die = step["fresh"].get("design__core__area"), step["fresh"].get("design__die__area")
        out = {"step": step["name"], "usage_pct": table["total"]["usage_pct"], "overflow": table["total"]["overflow"],
               "wirelength_um": table["wirelength_um"], "core_area": core, "die_area": die,
               "core_usage_pct_estimate": None, "layers": table["congestion"]}
        if core and die and core > 0:
            out["core_usage_pct_estimate"] = round(table["total"]["usage_pct"] * die / core, 2)
        return out
    return None


def unfinished(run, steps):
    out = []
    for step in steps:
        if not step["done"]:
            what = "has no state_out.json" if step["state"] == "missing" else (
                "has a state_out.json that is not a JSON object (a file that is cut or damaged)")
            out.append("step {} ({}) {}: it did not end, or it failed. The metrics and views of "
                       "the run are those of the step before it.".format(step["name"], step["id"], what))
    return out


def start_time(steps):
    times = [os.path.getmtime(os.path.join(s["dir"], "config.json")) for s in steps
             if os.path.isfile(os.path.join(s["dir"], "config.json"))]
    return min(times) if times else None


def design_input_names(run):
    """The design inputs that the run names (VERILOG_FILES and the SDC files): [(role, name, path)]. path is the
    file on this machine, or None when it is not there."""
    resolved = load(os.path.join(run, "resolved.json")) or {}
    design_dir = resolved.get("DESIGN_DIR") or design_dir_of(run)
    names = [("source", n) for n in (resolved.get("VERILOG_FILES") or [])]
    names += [("constraint", resolved.get(k)) for k in ("PNR_SDC_FILE", "SIGNOFF_SDC_FILE") if resolved.get(k)]
    out = []
    for role, name in names:
        if not isinstance(name, str):
            continue
        entry = (role, name, local_path(name if os.path.isabs(name) else os.path.join(design_dir, name), run))
        if entry not in out:
            out.append(entry)
    return out


def design_inputs(run):
    """The design inputs that the run names (VERILOG_FILES and the SDC files), as files on this machine:
    [(role, path)]. An input that is not there is left out (see design_input_names)."""
    out = []
    for role, _, path in design_input_names(run):
        if path is not None and (role, path) not in out:
            out.append((role, path))
    return out


def changed_sources(run, steps):
    """The design inputs (VERILOG_FILES, the SDC files, the configuration) that are newer than the start of the
    run: texts. A run with a newer input is not a result for the present design."""
    started = start_time(steps)
    if started is None:
        return []
    root = design_dir_of(run)
    return [os.path.relpath(path, root) for _, path in design_inputs(run) if os.path.getmtime(path) > started + 1]


# ------------------------------------------------------------------ comparison of two runs

def _views(step):
    """The netlist views that a step wrote into its directory: {key: path}."""
    state = load(os.path.join(step["dir"], "state_out.json")) or {}
    files = {}
    for key in NETLIST_KEYS:
        path = state.get(key)
        if isinstance(path, str):
            local = os.path.join(step["dir"], os.path.basename(path))
            if os.path.dirname(path).endswith(step["name"]) and os.path.isfile(local):
                files[key] = local
    return files


def _signature(step):
    files = {key: sha256(path) for key, path in _views(step).items()}
    metrics = {k: v for k, v in step["fresh"].items() if not VOLATILE.search(k)}
    return files, metrics


def _step_evidence(step):
    return ([("config", os.path.join(step["dir"], "config.json"))] + evidence(step)
            + [("netlist", path) for path in _views(step).values()])


def settings_diff(a, b):
    ra, rb = load(os.path.join(a, "resolved.json")) or {}, load(os.path.join(b, "resolved.json")) or {}
    return {k: (ra.get(k), rb.get(k)) for k in sorted(set(ra) | set(rb))
            if ra.get(k) != rb.get(k) and k not in ("meta",)}


def compare(run, against):
    """Compare two runs: {settings, first_reader, first_difference, differences, common_steps, unmatched_steps,
    unread, verdict, message, evidence}. evidence is [(role, path)]: the configuration, the metric files and the
    netlists of the first common step that reads a changed setting and of each step with a different result, in
    both runs.

    The common steps are the steps with the same number and id that ended in both runs. verdict: "same_settings";
    "other_input" (the first difference is before the first step that reads a changed setting: something else
    differs, for example the RTL); "not_comparable" (no step of the two runs reads a changed setting, then unread
    is true; or no common step reads one: the comparison shows no effect and no absence of an effect);
    "no_effect" (a common step reads a changed setting, and every common step gives the same netlists and
    metrics); "effect" (the first difference is at or after the first step that reads a changed setting).
    """
    a, b = steps_of(against), steps_of(run)
    settings = settings_diff(against, run)
    by_index = {s["index"]: s for s in a}
    reads = lambda step: any(k in step["variables"] for k in settings)  # noqa: E731
    readers = sorted([s for s in b if reads(s)] + [s for s in a if reads(s)], key=lambda s: s["index"])
    first_reader = readers[0] if readers else None
    differences = []
    files = []  # the files of the steps that decide the verdict
    common = 0
    common_reader = None
    for step in b:
        other = by_index.get(step["index"])
        if other is None or other["id"] != step["id"] or not (step["done"] and other["done"]):
            continue
        common += 1
        if common_reader is None and (reads(step) or reads(other)):
            common_reader = step
            files += _step_evidence(step) + _step_evidence(other)
        files_b, metrics_b = _signature(step)
        files_a, metrics_a = _signature(other)
        keys = [k for k in sorted(set(metrics_a) | set(metrics_b)) if metrics_a.get(k) != metrics_b.get(k)]
        views = [k for k in sorted(set(files_a) | set(files_b)) if files_a.get(k) != files_b.get(k)]
        if keys or views:
            files += _step_evidence(step) + _step_evidence(other)
            differences.append({"step": step["name"], "index": step["index"], "views": views,
                                "metrics": {k: (metrics_a.get(k), metrics_b.get(k)) for k in keys}})
    first = differences[0] if differences else None
    names = ", ".join("{} ({} -> {})".format(k, json.dumps(v[0]), json.dumps(v[1])) for k, v in list(settings.items())[:6])
    if not settings:
        verdict, message = "same_settings", "the two runs have the same resolved settings."
    elif first_reader is None:
        verdict = "not_comparable"
        seen = ("The runs differ from step {} on; this difference is not shown to be an effect of the setting.".format(first["step"])
                if first else "The {} common steps give the same netlists and the same metrics.".format(common))
        message = ("the settings differ ({}), and no step of the two runs reads one of them: the comparison cannot show "
                   "an effect of the change, and it cannot show that there is none. {} Check the name of the variable "
                   "and how the flow uses it (a variable of the flow can decide which steps run).").format(names, seen)
    elif first is not None and first["index"] < first_reader["index"]:
        verdict = "other_input"
        message = ("the settings differ ({}), and the first step that reads one of them is {}. But the runs differ "
                   "from step {} on, before that step: another input differs between the runs (for example the "
                   "RTL or a constraint). The difference of the results is not the effect of the setting. Compare "
                   "with a run of the present inputs without the setting.").format(names, first_reader["name"], first["step"])
    elif common_reader is None:
        verdict = "not_comparable"
        message = ("the settings differ ({}), and the first step that reads one of them is {}. No step that reads one "
                   "of them ended in both runs ({} common steps): the comparison cannot show an effect of the change, "
                   "and it cannot show that there is none. Run both runs to this step.").format(names, first_reader["name"], common)
    elif first is None:
        verdict = "no_effect"
        message = ("the settings differ ({}), but all {} common steps give the same netlists and the same metrics: "
                   "the change had no effect on the result. Do not record it as a change of the design. Check how "
                   "the flow script uses the variable (unit, rounding, a condition), or test the tool option "
                   "directly.").format(names, common)
    else:
        verdict = "effect"
        message = "the settings differ ({}); the results differ from step {} on.".format(names, first["step"])
    return {"settings": settings, "first_reader": first_reader["name"] if first_reader else None,
            "first_difference": first["step"] if first else None, "differences": differences, "common_steps": common,
            "unmatched_steps": len(a) + len(b) - 2 * common, "unread": bool(settings) and first_reader is None,
            "verdict": verdict, "message": message, "evidence": files}


def sibling_runs(run):
    parent = os.path.dirname(os.path.abspath(run))
    out = []
    for name in sorted(os.listdir(parent)):
        path = os.path.join(parent, name)
        if os.path.isdir(path) and os.path.abspath(path) != os.path.abspath(run) and is_run(path):
            out.append(path)
    return out


def nearest_sibling(run, limit=6):
    """The sibling run with the fewest changed settings (at least one, at most limit); the newest wins a tie."""
    best = None
    for other in sibling_runs(run):
        count = len(settings_diff(other, run))
        if 1 <= count <= limit:
            key = (count, -os.path.getmtime(os.path.join(other, "resolved.json")))
            if best is None or key < best[0]:
                best = (key, other)
    return best[1] if best else None
