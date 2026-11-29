#!/usr/bin/env python3
"""OpenROAD adapter for Simra Agent (contract simra.adapter/0).

Usage: openroad_adapter.py <request.json>

Operation "parse". Inputs:
  log       a log of OpenROAD (a flow step log, or the output of a script), relative to the design root; .gz is read
  liberty   optional; a list of Liberty files: the report gives the library name and the nominal conditions of each,
            and each library that the log loaded for a corner is compared with the conditions in the corner name
It reads the files and runs no tool. Measurements: errors, warnings (message counts: the lines '[ERROR CODE-n] ...'
of OpenROAD and the lines 'Error: <n> ...', 'Warning <n>: ...' of OpenSTA; the line 'Error: <script>, <line> <code>'
of a Tcl script after an error is the same error); for each repair table n
(repair_timing, repair_design; n counts from 1): repair<n>_rows, repair<n>_wns_ns, repair<n>_tns_ns,
repair<n>_buffers of its last row (a table with a header of two lines is read; the iteration table of another
tool, as the legalizer of detailed_placement, is not a repair and is named in the report); route_usage_pct, route_overflow, route_wirelength_um when the log has a
congestion report of global_route (the usage is over all routing resources of the die); corner_label_check when
the log names the library of a corner (1 when each loaded library agrees with its corner name; failed with the
reason "mismatch"; missing with the reason "not checked" when a name or a header cannot be read or the library is
not an input: never a pass). Diagnostics: one warning for each library that differs or was not checked; one error for
each error message code; one warning for each repair table that did not close and shows a known pattern
(the maximum buffer count, one pass for each end point, a constant worst slack), or that closed with a
margin-only message after it (a message belongs to the table before it, up to the next command of the log). The report has one line for each table, message code and loaded library.

Operation "timing". Inputs:
  log                a log or a report of a timing step (OpenSTA, or OpenROAD with report_checks, report_wns,
                     report_tns, report_worst_slack, report_check_types), relative to the design root; .gz is read.
                     report_checks is read in the formats full, end, summary and slack_only; the lines
                     '<corner>: <value>' below a title 'Worst Slack (Setup)' of a flow script are read too
  clock_period_ns    optional; the clock period. Default: the period of the clock of the worst slack (the clock
                     of the path report that has this slack): its create_clock line of the log, else its row in
                     a table of report_clock_properties. A line, a row or a path report of another clock is not
                     used. The time between the two clock edge rows of a path is never the period (a multicycle
                     path shows a multiple of it); it is an upper limit of the period
  time_unit          optional (fs, ps, ns, us, ms or s). Default: the unit that the log states, else the unit of
                     the input liberty, else ns as an assumption (with a warning)
  liberty            optional; the first Liberty file that the timing script reads (or a list with it first): the
                     tool reports in the time unit of that file
  max_slack_periods  optional (default 10): a worst slack more than this many clock periods negative is not a
                     timing result
  max_violations     optional (default 0): the max slew and max capacitance violations of each kind
                     that can remain after a repair. A remaining max fanout violation gives a warning
It reads the file and runs no tool. The check has three results:
  not run        the log has no slack line, no row of a compact report and no summary line (the timing tool did
                 not read or link the design, and the script that started it did not stop; or the report has a
                 format without a slack, as -format short). Also when repair_design found slew or capacitance
                 violations and the log lacks a follow-up violation check
  invalid check  the worst slack is beyond max_slack_periods (for the clock period, or for the time between the two
                 clock edges of its path when the log does not state the period), or violations remain above
                 max_violations (for example a check before the placement, where repair_design inserted no buffer)
  valid          else
Measurements: timing_check (1 when valid; else failed, with the result and the reason), worst_slack_ns (measured
only when the check is valid), setup_ws_ns and hold_ws_ns (the lowest slack of each check that the log has), paths (the complete path reports), slack_lines (the slack lines of the path reports and the rows of the compact
report formats), worst_path_stages and worst_path_logic_depth (the cells of the
worst path; measured also for an invalid check; missing when the log has no path report for its worst slack, as a
compact report), clock_period_ns, repair_buffers, and max_slew_violations,
max_fanout_violations, max_capacitance_violations when the log reports them (the highest count over the corners that
the log reports; a violator table that the end of the log cuts never lowers a count and makes the check invalid). The response status is "failed" for
"not run" and for "invalid check": such a step is never recorded as a completed timing run.

Operation "spef". Inputs:
  spef               an extracted SPEF file, relative to the design root; .gz is read
  max_zero_fraction  optional (default 0.25): the share of the resistance segments that can be 0 ohm
  max_unconnected_nets  optional (default 0): the nets with two or more terminals and no resistance between two
                     different nodes that the file can have
It reads the file and runs no tool. The check is "invalid" when the file has no net, a net without its *END line
(a file that ends inside a net is not complete), a net without a capacitance value in its *D_NET line (cap_total_pf
is then failed with the net and its line: a sum without that net is not a capacitance of 0), no resistance segment
(a row of a *RES section from a node to the same node is no segment), more nets than max_unconnected_nets with two or
more terminals (*I and *P lines of *CONN) and no resistance between two different nodes, only segments of 0 ohm, or more segments of
0 ohm than max_zero_fraction. Measurements: spef_check (1 when valid; else failed, with the reason), nets,
nets_unclosed, nets_unconnected, res_segments, res_self_loops, res_zero_segments, res_zero_fraction, res_total_ohm,
cap_bad_nets, cap_total_pf.
The response status is "failed" for an invalid file.

An input error has a response: the adapter writes a failed response with the reason and ends with exit code 0 for a
file that is not there or cannot be read (also a .gz file that is damaged or cut), for 'inputs' that are not an
object, and for an input with a wrong type or value. Such a response has the measurements of its operation without a
value and with the reason 'not run: <the error>' (timing: timing_check and worst_slack_ns; spef: spef_check; parse:
errors and warnings), the report line '<operation> check: not run', and input_files with complete false and the
files that were hashed (none for a file that is not there). Exit code 2 is for a request that the adapter cannot answer (no
request file, another contract).

The tool of a response is the tool that wrote the input file, as the file states it: the start line of a log
('OpenSTA 3.2.0 4e6ff54479 Copyright ...', 'OpenROAD <version>'), or the *PROGRAM and *VERSION lines of a SPEF file,
with the line as tool.source. A file that does not state it (a step log of a flow) has the name "openroad", the
version null and the report line 'tool version: not stated in the file'.

Each response is strict JSON. A number of an input that is beyond the range of a 64-bit float ('1e309') is not a
value: a measurement that is not finite is failed with the reason, a check of the same response is not a pass, and
the status is "failed".
"""

import hashlib
import json
import math
import os
import sys
import zlib

import openroad_log as orlog
import openroad_spef as orspef

CONTRACT = "simra.adapter/0"
ADAPTER_VERSION = "0.16.2"


def display(path, root):
    rel = os.path.relpath(os.path.realpath(path), os.path.realpath(root))
    return path if rel.startswith("..") else rel


def measured(value, unit, source):
    return {"value": value, "unit": unit, "status": "measured", "source": source}


# The tool of a response is the tool that wrote the input file, as the file states it. A file that does not state
# it has this entry: the version is not known, and the report says so.
NO_TOOL = {"name": "openroad", "version": None, "source": None}
NO_TOOL_LINE = "tool version: not stated in the file"


def tool_of_log(text, shown):
    """(tool, report line) of a log: the tool and version of its start line (OpenSTA, OpenROAD), with the line as
    the source; else the entry without a version."""
    banner = orlog.tool_banner(text)
    if not banner:
        return dict(NO_TOOL), NO_TOOL_LINE
    return ({"name": banner["name"], "version": banner["version"], "source": "{}:{}".format(shown, banner["line"])},
            "tool: {} {} (line {})".format(banner["name"], banner["version"], banner["line"]))


def tool_of_spef(counts, shown):
    """(tool, report line) of a SPEF file: the values of its *PROGRAM and *VERSION lines."""
    if not counts["program"] or not counts["version"]:
        return (dict(NO_TOOL, name=counts["program"] or NO_TOOL["name"]),
                NO_TOOL_LINE + (" (*PROGRAM {}, no *VERSION line)".format(counts["program"]) if counts["program"] else ""))
    return ({"name": counts["program"], "version": counts["version"], "source": "{}:{}".format(shown, counts["version_line"])},
            "tool: {} {} (*PROGRAM and *VERSION of the file)".format(counts["program"], counts["version"]))


# What a file that cannot be read raises: a file that is not there any more, a .gz file that is not gzip data
# (OSError), a .gz file that ends too early (EOFError), a damaged gzip block (zlib.error).
READ_ERRORS = (OSError, EOFError, zlib.error)


def read_problem(name, error):
    return "the file {} cannot be read ({}: {})".format(name, type(error).__name__, error)


def failure(message, files=None):
    """The response of an operation that did not run: an input is missing, wrong or cannot be read. files: the
    input_files of a file that is there and was hashed. Without it, the list of input files is empty and not
    complete: no file was read. main adds the measurements of the operation as 'not run' (see not_run)."""
    return {"contract": CONTRACT, "status": "failed", "tool": dict(NO_TOOL), "input_files": files or {"complete": False, "files": []},
            "outputs": [], "measurements": {}, "diagnostics": [{"severity": "error", "message": message, "source": "adapter"}]}


# The measurements that tell that an operation did not run: (name, status, unit). The status is the one that the
# operation uses for a file that it could read and that has no result.
NOT_RUN = {"parse": (("errors", "missing", ""), ("warnings", "missing", "")),
           "timing": (("timing_check", "failed", ""), ("worst_slack_ns", "missing", "ns")),
           "spef": (("spef_check", "missing", ""),)}
NOT_RUN_LINE = {"parse": "parse check: not run", "timing": "timing check: not run", "spef": "spef check: not run"}


def not_run(response, operation):
    """The failed response of an operation that did not run, with its measurements: each one has no value and the
    reason 'not run: <the error>'. A check that did not run is in the response as not run; it is never left out."""
    if response.get("measurements") or operation not in NOT_RUN:
        return response
    reason = "not run: {}".format(response["diagnostics"][0]["message"])
    response["measurements"] = {name: not_measured(status, unit, reason) for name, status, unit in NOT_RUN[operation]}
    response.setdefault("report", [NOT_RUN_LINE[operation], "tool version: not known (the file was not read)"])
    return response


def parse(request):
    root = request["root"]
    inputs = request.get("inputs") or {}
    name = inputs.get("log")
    if not isinstance(name, str) or not name:
        return failure("input 'log' is required: the path of an OpenROAD log")
    path = name if os.path.isabs(name) else os.path.join(root, name)
    if not os.path.isfile(path):
        return failure("the log {} is not there".format(name))
    liberty = inputs.get("liberty")
    liberty = [liberty] if isinstance(liberty, str) else liberty
    if liberty is not None and (not isinstance(liberty, list) or not all(isinstance(lib, str) and lib for lib in liberty)):
        return failure("input 'liberty' must be a Liberty file or a list of Liberty files")
    try:
        text = orlog.read_text(path)
    except READ_ERRORS as e:
        return failure(read_problem(name, e), hashed(path, display(path, root), "log"))
    shown = display(path, root)
    found = orlog.messages(text)
    measurements = {"errors": measured(sum(m["count"] for m in found if m["severity"] in ("error", "critical")), "", shown),
                    "warnings": measured(sum(m["count"] for m in found if m["severity"] == "warning"), "", shown)}
    diagnostics, report = [], []
    tables = orlog.iteration_tables(text)
    for number, table in enumerate((t for t in tables if t["repair"]), 1):
        final = orlog.last_row(table)
        source = "{}:{}".format(shown, table["line"])
        measurements["repair{}_rows".format(number)] = measured(len(table["rows"]), "", source)
        for key, unit in (("wns", "ns"), ("tns", "ns"), ("buffers", "")):
            if final[key] is not None:
                measurements["repair{}_{}{}".format(number, key, "_ns" if unit else "")] = measured(final[key], unit, source)
        report.append("repair table {} ({}) at line {}: {} rows, end points found {}, last row wns {} tns {} buffers {}".format(
            number, table["kind"], table["line"], len(table["rows"]), table["endpoints_found"] if table["endpoints_found"] is not None else "-",
            *("-" if final[key] is None else final[key] for key in ("wns", "tns", "buffers"))))
        for finding in orlog.diagnose_repair(table, found):
            diagnostics.append({"severity": "warning", "source": source, "message": "{} repair table at line {} ({}): {}".format(
                table["kind"], table["line"], finding["pattern"], finding["message"])})
    for table in tables:
        if not table["repair"]:
            # The iteration table of another tool (the global placement, the legalizer): not a repair.
            report.append("table at line {} is not a repair table (columns: {}): not counted as a repair".format(
                table["line"], ", ".join(name.replace("_", " ") for name in table["columns"][1:])))
    route = orlog.global_route(text)
    if route and route["total"]:
        source = "{}:{}".format(shown, route["line"])
        measurements["route_usage_pct"] = measured(route["total"]["usage_pct"], "%", source + " (all routing resources of the die)")
        measurements["route_overflow"] = measured(route["total"]["overflow"], "", source)
        if route["wirelength_um"] is not None:
            measurements["route_wirelength_um"] = measured(route["wirelength_um"], "um", shown)
        for row in route["congestion"]:
            report.append("route {}: resource {} demand {} usage {:.2f} % overflow {}".format(
                row["layer"], row["resource"], row["demand"], row["usage_pct"], row["overflow"]))
    for message in found:
        if message["severity"] == "info":
            continue
        # A message of OpenSTA without a number has no code.
        report.append("{} {} x{} (line {}): {}".format(message["severity"], message["code"] or "(no code)", message["count"], message["line"],
                                                       message["text"][:120]))
        if message["severity"] in ("error", "critical"):
            diagnostics.append({"severity": "error", "message": "{}{}".format(
                "[{}] ".format(message["code"]) if message["code"] else "", message["text"]), "source": "{}:{}".format(shown, message["line"])})
    loads = orlog.library_loads(text)
    for entry in loads:
        report.append("library of corner {}: {}".format(entry["corner"], entry["path"]))
    files = hashed(path, shown, "log")["files"]
    complete = True
    headers = {}
    for lib in liberty or []:
        lib_path = lib if os.path.isabs(lib) else os.path.join(root, lib)
        if not os.path.isfile(lib_path):
            complete = False
            diagnostics.append({"severity": "warning", "message": "the Liberty file {} is not there".format(lib), "source": "adapter"})
            continue
        try:
            files.append(hashed(lib_path, display(lib_path, root), "liberty")["files"][0])
            header = orlog.liberty_conditions(lib_path)
        except READ_ERRORS as e:
            # A library that cannot be read is not compared: its corner is 'not checked'.
            complete = False
            diagnostics.append({"severity": "warning", "message": "the Liberty " + read_problem(lib, e)[4:], "source": "adapter"})
            continue
        headers[library_file_name(lib_path)] = header
        report.append("liberty {}: library {} voltage {} V temperature {} C process {}".format(
            lib, header["library"], header["voltage"], header["temperature"], header["process"]))
    if loads:
        label = corner_labels(loads, headers)
        measurements["corner_label_check"] = label["measurement"] or measured(1, "", shown)
        report += label["report"]
        diagnostics += [{"severity": "warning", "message": message, "source": shown} for message in label["warnings"]]
    tool, tool_line = tool_of_log(text, shown)
    report.append(tool_line)
    return {"contract": CONTRACT, "status": "completed", "tool": tool,
            "input_files": {"complete": complete, "files": files}, "outputs": [], "measurements": measurements,
            "diagnostics": diagnostics, "report": report}


def library_file_name(path):
    """The file name of a Liberty file without .gz: a log can name a .lib file that the kit has as .lib.gz."""
    name = os.path.basename(path)
    return name[:-3] if name.endswith(".gz") else name


def corner_labels(loads, headers):
    """The check of each library that the log loaded for a corner against the conditions in the corner name:
    {measurement, report, warnings}. headers: the header of each input Liberty file, by file name. measurement:
    None when each library agrees with its corner name; failed with the reason 'mismatch' when one differs; else
    missing with the reason 'not checked' (a name that the reader cannot read, a header without the conditions,
    a library that is not an input). A check that was not made is never a pass."""
    report, warnings, wrong, unchecked = [], [], [], []
    for entry in loads:
        name = library_file_name(entry["path"])
        if name not in headers:
            why = "the Liberty file {} is not an input (give it in liberty)".format(name)
            unchecked.append("corner {}: {}".format(entry["corner"], why))
            report.append("corner label {} with {}: not checked ({})".format(entry["corner"], name, why))
            continue
        check = orlog.label_check(entry["corner"], headers[name])
        if check["status"] == "mismatch":
            wrong.append("corner {} with {}: {}".format(entry["corner"], name, "; ".join(check["differences"])))
            warnings.append(("corner {} loaded {}, and the header of this file (library {}) gives {}. The numbers of this "
                             "corner are numbers at the conditions of the file, not of the corner name.").format(
                                 entry["corner"], entry["path"], headers[name].get("library"), " and ".join(check["differences"])))
        elif check["status"] == "not checked":
            why = "; ".join(check["not_checked"])
            unchecked.append("corner {}: {}".format(entry["corner"], why))
            warnings.append(("the conditions of corner {} were not checked against the library {}: {}. This is not a "
                             "pass: compare the header of the file with the conditions of the corner.").format(
                                 entry["corner"], name, why))
        report.append("corner label {} with {}: {}".format(entry["corner"], name, check["status"] + (
            " ({})".format("; ".join(check["differences"] or check["not_checked"])) if check["status"] != "match" else "")))
    measurement = None
    if wrong:
        measurement = not_measured("failed", "", "mismatch: " + "; ".join(wrong) + (
            ". Not checked: " + "; ".join(unchecked) if unchecked else ""))
    elif unchecked:
        measurement = not_measured("missing", "", "not checked: " + "; ".join(unchecked))
    return {"measurement": measurement, "report": report, "warnings": warnings}


def input_file(request, key, what):
    """(path, shown, None) of an input file, or (None, None, a failure response)."""
    name = (request.get("inputs") or {}).get(key)
    if not isinstance(name, str) or not name:
        return None, None, failure("input '{}' is required: {}".format(key, what))
    path = name if os.path.isabs(name) else os.path.join(request["root"], name)
    if not os.path.isfile(path):
        return None, None, failure("the file {} is not there".format(name))
    return path, display(path, request["root"]), None


def hashed(path, shown, role):
    with open(path, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    return {"complete": True, "files": [{"path": shown, "sha256": digest, "bytes": os.path.getsize(path), "role": role}]}


def number(inputs, key, default):
    value = inputs.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
        raise ValueError("input '{}' must be a number that is not negative".format(key))
    return value


def not_measured(status, unit, reason):
    return {"value": None, "unit": unit, "status": status, "source": None, "reason": reason}


def timing(request):
    inputs = request.get("inputs") or {}
    path, shown, error = input_file(request, "log", "the path of a timing log or report")
    if error:
        return error
    try:
        limit = number(inputs, "max_slack_periods", orlog.MAX_SLACK_PERIODS)
        allowed = number(inputs, "max_violations", orlog.MAX_VIOLATIONS)
        period_in = number(inputs, "clock_period_ns", 0) or None
    except ValueError as e:
        return failure(str(e))
    unit_in = inputs.get("time_unit")
    if unit_in is not None and unit_in not in orlog.TIME_SCALE_NS:
        return failure("input 'time_unit' must be one of: {}".format(", ".join(orlog.TIME_SCALE_NS)))
    # The unit of the first Liberty file of the run: a timing tool takes the unit of its reports from it.
    liberty = inputs.get("liberty")
    liberty = [liberty] if isinstance(liberty, str) else liberty
    if liberty is not None and (not isinstance(liberty, list) or not all(isinstance(name, str) and name for name in liberty)):
        return failure("input 'liberty' must be a Liberty file or a list of Liberty files")
    library_unit, library_shown, library_problem = None, None, None
    if liberty:
        first = liberty[0] if os.path.isabs(liberty[0]) else os.path.join(request["root"], liberty[0])
        if not os.path.isfile(first):
            library_problem = "the Liberty file {} is not there".format(liberty[0])
        else:
            library_shown = display(first, request["root"])
            try:
                library_unit = orlog.liberty_time_unit(first)
            except READ_ERRORS + (ValueError,) as e:
                library_problem = "the Liberty file {} cannot be read ({})".format(liberty[0], type(e).__name__)
            else:
                if library_unit is None:
                    library_problem = "the header of the Liberty file {} has no time_unit line with a factor of 1".format(liberty[0])
    try:
        text = orlog.read_text(path)
    except READ_ERRORS as e:
        return failure(read_problem(shown, e), hashed(path, shown, "log"))
    report = orlog.timing_report(text, unit_in, library_unit)
    assumed = report["time_unit_source"] == "assumed"
    # A slack in ns from a log with an assumed unit: the source of the measurement says so.
    slack_source = "{} (time unit assumed: ns)".format(shown) if assumed else shown
    violations = orlog.design_violations(text)
    status, reasons = orlog.check_timing(report, violations, period_in, limit, allowed)
    has_timing = orlog.no_timing_verdict(report) is None
    slack_limit = orlog.slack_limit(report, period_in, limit)
    measurements, diagnostics, lines = {}, [], []
    reason = "{}: {}".format(status, "; ".join(reasons))
    measurements["timing_check"] = measured(1, "", shown) if status == "valid" else not_measured("failed", "", reason)
    worst = report["worst_slack"]
    if status == "valid" and worst is not None:
        check = report["worst_check"]
        measurements["worst_slack_ns"] = measured(round(worst, 9), "ns", "{}{}".format(
            slack_source, ", the {} check".format(check) if check else ""))
    else:
        measurements["worst_slack_ns"] = not_measured("missing" if status == "not run" else "failed", "ns",
                                                      reason if status != "valid" else (
                                                          "the log has a wns of 0 and no slack value: the slack is not negative, its value is not in the log"
                                                          if report["wns"] is not None else "the log has no slack value and no wns line (a tns line only): the worst slack is not in the log"))
    if status == "valid":
        # The slack of each check that the log names (Path Type: max is the setup check, min is the hold check).
        for check in ("setup", "hold"):
            if report[check + "_slack"] is not None:
                measurements[check + "_ws_ns"] = measured(round(report[check + "_slack"], 9), "ns", slack_source)
    if status == "valid" and report["wns"] is not None:
        measurements["wns_ns"] = measured(round(report["wns"], 9), "ns", slack_source)
    measurements["paths"] = measured(report["paths"], "", shown)
    measurements["slack_lines"] = measured(len(report["slack_lines"]), "", shown)
    if slack_limit["period"]:
        measurements["clock_period_ns"] = measured(round(slack_limit["period"], 9), "ns", "input" if period_in else "{} ({})".format(shown, report["period_source"]))
    # The check against the multiple of the clock period: 1 when it ran, "not run" with the reason when it could not.
    if has_timing:
        measurements["slack_limit_check"] = measured(1, "", shown) if slack_limit["evaluated"] else not_measured(
            "missing", "", "not run: " + slack_limit["why"])
    path_report = report["worst_path"] if has_timing else None
    # The path report that the log shows is the worst path only when no other line of the log has a lower slack.
    worst_shown = bool(path_report and path_report["stages"] is not None and path_report["is_worst"])
    if path_report and path_report["stages"] is not None:
        source = "{}:{}".format(shown, path_report["line"])
        which = "setup " if path_report.get("check") == "setup" else ""
        # The slack of an invalid check is not a result: the report does not have it.
        described = "{} -> {}, {}{} stages, logic depth {}".format(
            path_report["startpoint"], path_report["endpoint"],
            "slack {:+.3f} ns, ".format(path_report["slack"]) if status == "valid" else "",
            path_report["stages"], path_report["logic_depth"])
        if worst_shown:
            measurements["worst_path_stages"] = measured(path_report["stages"], "", source)
            measurements["worst_path_logic_depth"] = measured(path_report["logic_depth"], "", source)
            lines.append("worst {}path at line {}: {}".format(which, path_report["line"], described))
            lines.append("cells of the worst path: {}".format(" ".join(path_report["cells"][:60])))
        else:
            why = ("the log has no path report for its worst {}slack (line {}); the path report at line {} is another path "
                   "({} stages, logic depth {})").format(which, report["worst_slack_line"], path_report["line"],
                                                         path_report["stages"], path_report["logic_depth"])
            measurements["worst_path_stages"] = not_measured("missing", "", why)
            measurements["worst_path_logic_depth"] = not_measured("missing", "", why)
            lines.append("path report at line {} (not the path of the worst slack, which is in line {}): {}".format(
                path_report["line"], report["worst_slack_line"], described))
    elif has_timing:
        # A log with slack values and no path report (a compact report format, or summary lines only).
        why = "the log has no path report: its slack values are rows of a compact report format or summary lines, which have no path rows"
        measurements["worst_path_stages"] = not_measured("missing", "", why)
        measurements["worst_path_logic_depth"] = not_measured("missing", "", why)
    if violations["buffers"] is not None:
        measurements["repair_buffers"] = measured(violations["buffers"], "", shown)
    cut = {table["kind"]: table for table in violations["incomplete"]}
    for kind, count in sorted(violations["remaining"].items()):
        measurements["max_{}_violations".format(kind)] = measured(count, "", shown + (
            " (a table that the end of the log cuts: this count or more)" if kind in cut else ""))
        if len(violations["by_corner"].get(kind, {})) > 1:
            lines.append("max {} violations by corner: {}".format(kind, ", ".join(
                "{} {}".format(name, value) for name, value in violations["by_corner"][kind].items())))
    for kind, table in sorted(cut.items()):
        if kind not in violations["remaining"]:
            # A table that was cut before its first row: the count is not known. It is not 0.
            measurements["max_{}_violations".format(kind)] = not_measured("missing", "", (
                "the max {} table at line {} is cut off: the log ends inside it, before a row").format(kind, table["line"]))
    for kind in violations["unchecked"]:
        measurements.setdefault("max_{}_violations".format(kind), not_measured(
            "missing", "", "not run: the log has no max {} check after repair_design found violations".format(kind)))
    for kind in sorted(orlog.ELECTRICAL_RULES):
        name = "max_{}_violations".format(kind)
        if name not in measurements:
            measurements[name] = not_measured("missing", "", "not run: the log has no count for max {}".format(kind))
    for kind, count in sorted(violations["found"].items()):
        lines.append("repair_design found {} {} violations".format(count, kind))
    for kind, count in sorted(violations["before_repair"].items()):
        lines.append("before the repair the report had {} max {} violations".format(count, kind))
    if status == "valid":
        for entry in report["summaries"]:
            lines.append("{}{} {:+.3f} ns (line {})".format(entry["kind"], " " + entry["check"] if entry["check"] else "", entry["value"], entry["line"]))
    if has_timing and slack_limit["window"]:
        # The time between the two clock edges of the path is not reported as the clock period: a multicycle path
        # shows a multiple of the period there.
        lines.append("launch edge to capture edge of the path of the worst slack: {:g} ns (clock {})".format(
            round(slack_limit["window"], 9), report["limit_clock"]))
        cycles = slack_limit["window"] / slack_limit["period"] if slack_limit["period"] else 1
        if cycles > 1.5 and abs(cycles - round(cycles)) < 0.01:
            lines.append("the path of the worst slack has {} clock periods between its launch edge and its capture edge "
                         "(a multicycle path)".format(int(round(cycles))))
    if has_timing:
        lines.append("time unit of the log: {} ({})".format(", then ".join(report["time_units"]), {
            "input": "input time_unit", "log": "stated in the log", "liberty": "from the Liberty file {}".format(library_shown),
            "assumed": "assumed: the log does not state it"}[report["time_unit_source"]]))
        if not slack_limit["evaluated"]:
            lines.append("slack limit check: not run. {}".format(slack_limit["why"]))
        if report["incomplete_paths"]:
            lines.append("{} path headers without a slack line (not counted as paths)".format(report["incomplete_paths"]))
    lines.insert(0, "timing check: {}".format(status))
    if status != "valid":
        diagnostics.append({"severity": "error", "source": shown, "message": reason})
    limit_needs_unit = not slack_limit["evaluated"] and slack_limit["why_unit"]
    if assumed and (status == "valid" or (has_timing and limit_needs_unit)):
        # One warning for the assumed unit, when the response has a slack value in ns or when the slack limit check
        # did not run for it.
        diagnostics.append({"severity": "warning", "source": shown, "message": (
            "the time unit of this log is an assumption (ns): the log has no report_units output and no set_cmd_units "
            "line{}. A timing tool reports in the unit of the first Liberty file that it reads, and some libraries "
            "have 1 ps: then each value here is 1000 times too high. Give liberty (the first Liberty file of the "
            "run) or time_unit.{}").format(
                ", and {}".format(library_problem) if library_problem else "",
                " The check of the worst slack against {:g} clock periods did not run, for the same reason. The verdict "
                "does not include this check.".format(limit) if limit_needs_unit else "")})
    if has_timing and not slack_limit["evaluated"] and not limit_needs_unit:
        diagnostics.append({"severity": "warning", "source": shown, "message": (
            "the check of the worst slack against {:g} clock periods did not run: {} The verdict does not include this "
            "check.").format(limit, slack_limit["why"])})
    if status == "invalid check" and worst_shown:
        diagnostics.append({"severity": "warning", "source": "{}:{}".format(shown, path_report["line"]), "message": (
            "do not report the slack of this check. What it shows is the logic of the worst path: {} stages, logic depth "
            "{}. Use that as a gate before the placement (compare it with the depth that the clock period allows), and "
            "take the slack from a run with placement and buffers.").format(path_report["stages"], path_report["logic_depth"])})
    fanout = violations["remaining"].get("fanout", 0)
    if fanout:
        diagnostics.append({"severity": "warning", "source": shown, "message": (
            "{}{} max fanout violations remain. Fanout is a design rule.").format(
                "at least " if "fanout" in cut else "", fanout)})
    tool, tool_line = tool_of_log(text, shown)
    lines.append(tool_line)
    return {"contract": CONTRACT, "status": "completed" if status == "valid" else "failed", "tool": tool,
            "input_files": hashed(path, shown, "log"), "outputs": [], "measurements": measurements,
            "diagnostics": diagnostics, "report": lines}


def spef(request):
    inputs = request.get("inputs") or {}
    path, shown, error = input_file(request, "spef", "the path of an extracted SPEF file")
    if error:
        return error
    try:
        limit = number(inputs, "max_zero_fraction", orspef.MAX_ZERO_FRACTION)
        unconnected = number(inputs, "max_unconnected_nets", orspef.MAX_UNCONNECTED_NETS)
    except ValueError as e:
        return failure(str(e))
    try:
        counts = orspef.read_spef(path)
    except (OSError, EOFError, ValueError) as e:
        # A file that cannot be read (for example a .gz file that is not gzip data): the check did not run.
        message = "not run: the file {} cannot be read ({}: {})".format(shown, type(e).__name__, e)
        return {"contract": CONTRACT, "status": "failed", "tool": dict(NO_TOOL),
                "input_files": hashed(path, shown, "spef"), "outputs": [],
                "measurements": {"spef_check": not_measured("missing", "", message)},
                "diagnostics": [{"severity": "error", "source": shown, "message": message}], "report": ["spef check: not run", "tool version: not known (the file cannot be read)"]}
    status, reason = orspef.check_spef(counts, limit, unconnected)
    measurements = {"spef_check": measured(1, "", shown) if status == "valid" else not_measured("failed", "", "invalid: " + reason)}
    scaled = not counts["unit_errors"]
    for name, key, unit in (("nets", "nets", ""), ("nets_unclosed", "nets_unclosed", ""), ("nets_unconnected", "nets_unconnected", ""),
                            ("res_segments", "res_segments", ""), ("res_self_loops", "res_self_loops", ""), ("res_zero_segments", "res_zero_segments", ""),
                            ("res_negative_segments", "res_negative_segments", ""), ("res_bad_rows", "res_bad_rows", ""),
                            ("cap_bad_nets", "cap_bad_nets", ""),
                            ("res_total_ohm", "res_total_ohm", "ohm"), ("cap_total_pf", "cap_total_pf", "pF")):
        if unit and not scaled:
            measurements[name] = not_measured("failed", unit, "the unit of the file is not supported: " + "; ".join(counts["unit_errors"]))
        elif counts[key] is None:
            measurements[name] = not_measured("failed", unit, "the sum is beyond the range of a number")
        elif name == "res_total_ohm" and counts["res_bad_rows"]:
            # A sum without the rows that could not be read is not the resistance of the file.
            measurements[name] = not_measured("failed", unit, (
                "{} rows of the *RES sections are not a resistance (first: {}): the sum of the other rows is not the "
                "resistance of the file").format(counts["res_bad_rows"], "; ".join(counts["bad_rows"][:2])))
        elif name == "cap_total_pf" and counts["cap_bad_nets"]:
            # A sum without these nets is not the capacitance of the file: no value, and never 0.
            measurements[name] = not_measured("failed", unit, (
                "{} of {} nets have no capacitance value in their *D_NET line (first: {}): the sum of the other nets is not "
                "the capacitance of the file").format(counts["cap_bad_nets"], counts["nets"], "; ".join(counts["bad_cap_nets"][:2])))
        else:
            measurements[name] = measured(round(counts[key], 6), unit, shown)
    fraction = counts["res_zero_fraction"]
    measurements["res_zero_fraction"] = measured(round(fraction, 6), "", shown) if fraction is not None else not_measured(
        "missing", "", "the file has no resistance segment")
    lines = ["spef check: {}".format(status),
             "design {}, R unit {}, C unit {}".format(counts["design"], counts["r_unit"], counts["c_unit"]),
             "nets {} (with resistance segments {}, all segments 0 ohm {})".format(counts["nets"], counts["nets_with_res"], counts["nets_all_zero"])]
    if counts["res_self_loops"]:
        lines.append("{} rows of the *RES sections go from a node to the same node: not counted as resistance segments".format(counts["res_self_loops"]))
    if counts["nets_unconnected"]:
        lines.append("{} nets with two or more terminals and no resistance between two different nodes (first: {})".format(
            counts["nets_unconnected"], "; ".join(counts["unconnected_nets"][:3])))
    diagnostics = []
    if status != "valid":
        # A file with a net that has no end is a problem of the file, not of the layer resistance.
        damaged = counts["nets_unclosed"] or counts["cap_bad_nets"] or counts["res_bad_rows"] or counts["range_errors"] or counts["res_self_loops"]
        advice = (" Run the extraction again, or copy the file again, and check the new file." if damaged else
                  " Find where the extraction takes the layer resistance from (a rule file of the extractor, or the technology "
                  "LEF with extract_parasitics -lef_res), and check that this source has resistance values.")
        diagnostics.append({"severity": "error", "source": shown, "message": "invalid: " + reason + advice + (
            " Do not report timing with this file as timing with extracted wires.")})
    tool, tool_line = tool_of_spef(counts, shown)
    lines.append(tool_line)
    return {"contract": CONTRACT, "status": "completed" if status == "valid" else "failed", "tool": tool,
            "input_files": hashed(path, shown, "spef"), "outputs": [], "measurements": measurements,
            "diagnostics": diagnostics, "report": lines}


def strict(response):
    """The response with finite numbers only, so that strict JSON can hold it. A measurement whose value is not
    finite (inf or nan: the input has a number beyond the range of a 64-bit float, as '1e999') is failed with the
    reason. A check of the same response that passed is then failed too: a check that used such a number is not a
    pass. The status of the response is failed."""
    measurements = response.get("measurements") or {}
    bad = sorted(name for name, m in measurements.items() if isinstance(m.get("value"), float) and not math.isfinite(m["value"]))
    if not bad:
        return response
    why = "the value is not a finite number: the input has a number beyond the range of a 64-bit float"
    for name in bad:
        measurements[name] = not_measured("failed", measurements[name].get("unit", ""), why)
    for name, m in measurements.items():
        if name.endswith("_check") and m["status"] == "measured":
            measurements[name] = not_measured("failed", "", "not checked: {} {} not a finite number".format(
                ", ".join(bad), "is" if len(bad) == 1 else "are"))
    response["status"] = "failed"
    response.setdefault("diagnostics", []).append({"severity": "error", "source": "adapter", "message": (
        "{} {} not a finite number: the input has a number beyond the range of a 64-bit float (for example 1e999). "
        "Such a file is not the output of a tool run.").format(", ".join(bad), "is" if len(bad) == 1 else "are")})
    return response


OPERATIONS = {"parse": parse, "timing": timing, "spef": spef}


def main(argv):
    if len(argv) != 2:
        sys.stderr.write("usage: openroad_adapter.py <request.json>\n")
        return 2
    with open(argv[1]) as f:
        request = json.load(f)
    if request.get("contract") != CONTRACT:
        sys.stderr.write("unsupported contract: {}\n".format(request.get("contract")))
        return 2
    operation = OPERATIONS.get(request.get("operation"))
    if not operation:
        response = failure("unknown operation: {}".format(request.get("operation")))
    elif not isinstance(request.get("root"), str) or not request["root"]:
        response = failure("the request has no 'root' (the directory of the design, a string)")
    elif request.get("inputs") is not None and not isinstance(request["inputs"], dict):
        # A request with a wrong form is an input error with a response, not a failure of the adapter.
        response = failure("the 'inputs' of the request must be an object with the inputs of the operation; it is {}".format(
            "a list" if isinstance(request["inputs"], list) else "a {}".format(type(request["inputs"]).__name__)))
    else:
        try:
            response = operation(request)
        except READ_ERRORS as e:
            response = failure("an input file cannot be read ({}: {})".format(type(e).__name__, e))
    response = strict(not_run(response, request.get("operation")))
    response["adapter_version"] = ADAPTER_VERSION
    try:
        text = json.dumps(response, indent=1, allow_nan=False)
    except ValueError:
        # A number that is not finite outside the measurements: the response is never written with a token that is
        # not JSON (Infinity, NaN).
        response = failure("the response has a number that is not finite: the input has a number beyond the "
                                  "range of a 64-bit float")
        response["adapter_version"] = ADAPTER_VERSION
        text = json.dumps(response, indent=1, allow_nan=False)
    tmp = request["response_path"] + ".tmp"
    with open(tmp, "w") as f:
        f.write(text)
    os.replace(tmp, request["response_path"])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
