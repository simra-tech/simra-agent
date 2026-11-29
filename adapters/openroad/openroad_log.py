"""Readers for OpenROAD logs and Liberty headers. Pure text parsing: no tool run, no PDK facts.

The functions return plain data (dict and list). The openroad adapter and the librelane adapter use them.
"""

import gzip
import re

MESSAGE = re.compile(r"^\[(INFO|WARNING|ERROR|CRITICAL)\s+([A-Z]+-\d+)\]\s*(.*)$")
NUMBER = r"[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?"
LIB_LOAD = re.compile(r"Reading (?:timing|cell) library for the '([^']+)' corner at '([^']+)'")
ENDPOINTS = re.compile(r"Found (\d+) endpoints with (hold|setup) violations")
INSERTED = re.compile(r"Inserted (\d+) (hold )?buffers")
# The words of a corner name (between '_' signs) that state a condition. The reader knows the forms of the words,
# not the names of a PDK. A voltage: digits, a decimal mark (p, v or a point) and digits, with or without V at the
# end (1p08V, 1v60, 1P8), or a number with V (5V). A temperature: digits with C at the end, with m, n or a minus
# sign in front for a value below zero (125C, 025C, m40C, n40C). Capital and small letters are the same.
VOLTAGE_WORD = re.compile(r"^(\d+)(?:[pv.](\d+)v?|v)$", re.I)
TEMPERATURE_WORD = re.compile(r"^([mn-]?)(\d+)(?:[p.](\d+))?c$", re.I)


def read_text(path):
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", errors="replace") as f:
        return f.read()


# A message line of OpenSTA: 'Error: 171 x.v line 8, syntax error', 'Warning 1212: x.lib line 5, ...', or a line
# without a number ('Error: ...'). OpenROAD prints the same messages as '[ERROR STA-0171] ...'.
STA_MESSAGE = re.compile(r"^(Error|Warning|Critical)(?::\s+(\d+)\s+|\s+(\d+):\s+|:\s+)(\S.*)$")
# The line that a Tcl script prints when a command ends with an error: 'Error: flow.tcl, 58 RSZ-0060'. The message
# itself is the line with this code before it.
TCL_ERROR_ECHO = re.compile(r"^\S+, \d+ ([A-Z]+-\d+)$")


def messages(text):
    """The tool messages, in order of the first use: [{code, severity, count, line, text}].

    A message is a line '[SEVERITY CODE-number] text' of OpenROAD, or a line of OpenSTA: 'Error: <number> text',
    'Warning <number>: text' (the code is then STA-<number>, with four digits, as OpenROAD prints it), or 'Error:
    text' without a number (code None; such messages are counted for each text). The line 'Error: <script>, <line>
    <code>' that a Tcl script prints after an error message is the same error: it is not counted a second time."""
    found = {}
    for number, line in enumerate(text.splitlines(), 1):
        m = MESSAGE.match(line.strip())
        if m:
            severity, code, body = m.groups()
            key = code
        else:
            m = STA_MESSAGE.match(line.strip())
            if not m:
                continue
            severity, body = m.group(1), m.group(4)
            digits = m.group(2) or m.group(3)
            code = "STA-{:04d}".format(int(digits)) if digits else None
            echo = TCL_ERROR_ECHO.match(body) if code is None else None
            if echo and echo.group(1) in found:
                continue
            if echo:
                code = echo.group(1)
            key = code or ("", body[:120])
        entry = found.setdefault(key, {"code": code, "severity": severity.lower(), "count": 0, "line": number, "text": body})
        entry["count"] += 1
    return list(found.values())


# The first line that a tool prints when it starts: 'OpenSTA 3.2.0 4e6ff54479 Copyright (c) ...' and
# 'OpenROAD v2.0-17598-ga008522d8' or 'OpenROAD 26Q4' (the version alone after the name).
STA_BANNER = re.compile(r"^OpenSTA (\d\S*)(?: ([0-9a-f]{7,40}))? Copyright\b")
OPENROAD_BANNER = re.compile(r"^OpenROAD (v?\d\S*)\s*$")


def tool_banner(text):
    """The tool that wrote a log, as its start line states it: {name, version, line}, or None when the log has no
    such line (a step log of a flow has none). The version of OpenSTA has the commit after the number, as the line
    prints it. A log with more than one start line (a log that a script appends to) gives the last one."""
    found = None
    for number, line in enumerate(text.splitlines(), 1):
        m = STA_BANNER.match(line)
        if m:
            found = {"name": "OpenSTA", "version": " ".join(g for g in m.groups() if g), "line": number}
            continue
        m = OPENROAD_BANNER.match(line)
        if m:
            found = {"name": "OpenROAD", "version": m.group(1), "line": number}
    return found


def _cells(line):
    return [c.strip() for c in line.split("|")]


def _number(cell):
    m = re.search(NUMBER, cell.replace("%", ""))
    return float(m.group(0)) if m else None


# The columns that make a table with an iteration column a table of the resizer (repair_timing, repair_design): a
# buffer count, a worst slack or a count of repaired nets. Other tools print iteration tables too (the global
# placement, the legalizer of the detailed placement).
REPAIR_COLUMN = re.compile(r"buffers|^wns$|^nets_repaired$")
TABLE_RULE = re.compile(r"\s*-{10,}\s*$")
COMMAND_ECHO = re.compile(r"^\s*\+ (\S+)")


def _table_columns(lines, at):
    """The column names of the table whose header has the iteration cell in line index at, and the index of the
    line after the header. A header can have two lines, in each order: the line with 'Iter' or 'Iteration' and a
    line with an empty first cell above it or below it. The labels of one column are joined ('Inserted' above
    'Buffers' is inserted_buffers)."""
    first, last = at, at
    while first > 0 and "|" in lines[first - 1] and not _cells(lines[first - 1])[0] and not TABLE_RULE.match(lines[first - 1]):
        first -= 1
    while last + 1 < len(lines) and "|" in lines[last + 1] and not _cells(lines[last + 1])[0] and not TABLE_RULE.match(lines[last + 1]):
        last += 1
    parts = [_cells(line) for line in lines[first:last + 1]]
    width = max(len(cells) for cells in parts)
    labels = [" ".join(cells[n] for cells in parts if n < len(cells) and cells[n]) for n in range(width)]
    return [re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_") for label in labels], last + 1


def iteration_tables(text):
    """The tables of the log that have an iteration column, in order.

    Each table: {kind, repair, line, columns, rows, final, endpoints_found, inserted_buffers, codes}. repair: True
    for a table of the resizer (see REPAIR_COLUMN); False for the table of another tool, with the kind "other". A
    row is a dict with the iteration (an integer, or "final"; a mark after the number, as in '10*' and '1140+', is
    not part of it) and one number for each column that the table has (wns, tns, buffers, ...). codes: the codes
    of the messages that belong to the table: those from its header to the next command of the log (a command
    echo line '+ <command>', a line 'Found <n> endpoints with ... violations', the move sequence line of a new
    repair) or to the next table. A repair prints its messages (RSZ-0060, RSZ-0062, RSZ-0064) after its table.
    """
    lines = text.splitlines()
    tables = []
    kind = None
    endpoints = None
    i = 0
    while i < len(lines):
        line = lines[i]
        m = COMMAND_ECHO.match(line)
        if m and m.group(1) == "repair_timing":
            kind = "hold" if re.search(r"\s-hold\b", line) else "setup" if re.search(r"\s-setup\b", line) else "timing"
            endpoints = None
        elif m and m.group(1) == "repair_design":
            kind, endpoints = "design", None
        elif m:
            # Another command: a table after it is not a table of the repair before it.
            kind, endpoints = None, None
        m = ENDPOINTS.search(line)
        if m:
            endpoints, kind = int(m.group(1)), m.group(2)
        if re.match(r"\s*Iter(ation)?\s*\|", line):
            columns, after_header = _table_columns(lines, i)
            repair = any(REPAIR_COLUMN.search(name) for name in columns)
            table = {"kind": (kind or "timing") if repair else "other", "repair": repair, "line": i + 1, "columns": columns, "rows": [],
                     "final": None, "endpoints_found": endpoints if repair else None, "inserted_buffers": None, "codes": []}
            i = after_header
            while i < len(lines):
                row = lines[i]
                if TABLE_RULE.match(row):
                    if table["rows"] or table["final"]:
                        break
                    i += 1
                    continue
                if "|" not in row:
                    break
                cells = _cells(row)
                first = cells[0].rstrip("*+").strip()
                entry = {"iteration": "final" if first == "final" else int(first) if first.isdigit() else first}
                for name, cell in zip(columns[1:], cells[1:]):
                    entry[name] = cell if name in ("endpoint", "worst_endpoint", "worst_endpt") else _number(cell)
                if entry["iteration"] == "final":
                    table["final"] = entry
                else:
                    table["rows"].append(entry)
                i += 1
            table["end"] = i
            if repair:
                for after in lines[i:i + 8]:
                    m = INSERTED.search(after)
                    if m:
                        table["inserted_buffers"] = int(m.group(1))
                        break
            tables.append(table)
            endpoints = None
        i += 1
    for number, table in enumerate(tables):
        # The messages of this table: from its header to the next command or the next table.
        stop = tables[number + 1]["line"] - 1 if number + 1 < len(tables) else len(lines)
        for at in range(table["end"], stop):
            if COMMAND_ECHO.match(lines[at]) or ENDPOINTS.search(lines[at]) or "RSZ-0100" in lines[at]:
                stop = at
                break
        for at in range(table["line"], stop):
            m = MESSAGE.match(lines[at].strip())
            if m and m.group(2) not in table["codes"]:
                table["codes"].append(m.group(2))
        del table["end"]
    return tables


def repair_tables(text):
    """The progress tables of repair_timing and repair_design (see iteration_tables). The iteration table of
    another tool is not a repair table: it is not in the list."""
    return [table for table in iteration_tables(text) if table["repair"]]


def last_row(table):
    """The values of the last row of a repair table (its final row, else its last row): {wns, tns, buffers}, each
    None when the table has no such column. buffers: the column Buffers or Inserted Buffers, else the count of the
    line 'Inserted <n> buffers' after the table."""
    final = table["final"] or (table["rows"][-1] if table["rows"] else {})
    buffers_column = _column(table, "buffers", "inserted_buffers")
    return {"wns": final.get("wns"), "tns": final.get("tns"),
            "buffers": final.get(buffers_column) if buffers_column else table["inserted_buffers"]}


def _column(table, *names):
    for name in names:
        if name in table["columns"]:
            return name
    return None


def diagnose_repair(table, found_messages=()):
    """Name the pattern of a repair table that did not close: [{pattern, message}]. An empty list means that the
    table shows no known pattern, or that the repair closed. The messages that count are those of this table
    (table["codes"], see iteration_tables): a message of another repair of the same log is not a message about this
    table. found_messages is used only for a table without codes (a table that the caller made)."""
    codes = set(table["codes"]) if "codes" in table else {m["code"] for m in found_messages}
    if table["final"] is None and not table["rows"]:
        return []
    final = last_row(table)
    wns, buffers = final["wns"], final["buffers"]
    out = []
    closed = wns is not None and wns >= 0
    if closed:
        if "RSZ-0064" in codes or "RSZ-0062" in codes:
            out.append({"pattern": "margin_only", "message": (
                "the last row has worst slack {:+.3f} ns and no negative slack: all {} checks are met. The message "
                "'unable to repair ... within margin' is about the repair margin only.").format(wns, table["kind"])})
        return out
    if "RSZ-0060" in codes:
        out.append({"pattern": "buffer_limit", "message": (
            "the repair stopped at the maximum buffer count ({} buffers, message RSZ-0060). The limit is a per cent "
            "of the instance count (-max_buffer_percent). The worst slack was still {} ns: the table ends at the "
            "limit, not at a circuit limit.").format(_int(buffers), _fmt(wns))})
    found = table["endpoints_found"]
    if table["kind"] == "hold" and found and buffers is not None and abs(buffers - found) <= max(1, 0.001 * found):
        out.append({"pattern": "one_pass_per_endpoint", "message": (
            "the hold repair made one pass for each violating end point ({} end points, {} buffers) and then "
            "stopped with worst slack {} ns. One sweep is not a circuit limit: a second repair of the output of "
            "this step, or fewer violating end points at the start, continues the repair.").format(
                found, _int(buffers), _fmt(wns))})
    rows = [r for r in table["rows"] if isinstance(r.get("wns"), float)]
    if len(rows) >= 6:
        last = rows[-1]["wns"]
        flat_from = None
        for r in rows:
            if abs(r["wns"] - last) < 5e-4:
                flat_from = r["iteration"] if flat_from is None else flat_from
            else:
                flat_from = None
        flat_rows = [r for r in rows if flat_from is not None and isinstance(r["iteration"], int)
                     and isinstance(flat_from, int) and r["iteration"] >= flat_from]
        if flat_from is not None and len(flat_rows) >= max(4, len(rows) // 3):
            out.append({"pattern": "worst_slack_constant", "message": (
                "the worst slack stays at {} ns from iteration {} to the end ({} rows of {}): the passes after that "
                "do not move the worst path.").format(_fmt(last), flat_from, len(flat_rows), len(rows))})
    return out


def _int(value):
    return "?" if value is None else str(int(value))


def _fmt(value):
    return "?" if value is None else "{:+.3f}".format(value)


def global_route(text):
    """The resource and congestion tables of global_route: {resources, congestion, total, wirelength_um,
    adjustment_pct, line}. None when the log has no congestion report."""
    lines = text.splitlines()
    out = {"resources": [], "congestion": [], "total": None, "wirelength_um": None, "adjustment_pct": None, "line": None}
    mode = None
    for number, line in enumerate(lines, 1):
        if "Routing resources analysis" in line:
            mode = "resources"
            continue
        if "Final congestion report" in line:
            mode, out["line"] = "congestion", number
            out["congestion"], out["total"] = [], None
            continue
        m = re.search(r"Global adjustment:\s*(" + NUMBER + r")%", line)
        if m:
            out["adjustment_pct"] = float(m.group(1))
        m = re.search(r"Total wirelength:\s*(" + NUMBER + r")\s*um", line)
        if m:
            out["wirelength_um"] = float(m.group(1))
        if mode is None or not line.strip() or set(line.strip()) == {"-"}:
            continue
        if line.startswith("["):
            mode = None
            continue
        words = line.split()
        if mode == "resources" and len(words) == 5 and words[2].isdigit():
            out["resources"].append({"layer": words[0], "direction": words[1], "original": int(words[2]),
                                     "derated": int(words[3]), "reduction_pct": float(words[4].rstrip("%"))})
        elif mode == "congestion" and len(words) >= 9 and words[1].isdigit():
            row = {"layer": words[0], "resource": int(words[1]), "demand": int(words[2]),
                   "usage_pct": float(words[3].rstrip("%")), "overflow": int(words[-1])}
            if words[0] == "Total":
                out["total"] = row
            else:
                out["congestion"].append(row)
    return out if out["line"] else None


def library_loads(text):
    """The Liberty files that the log says it read: [{corner, path}], in order, without repeats."""
    seen = []
    for m in LIB_LOAD.finditer(text):
        entry = {"corner": m.group(1), "path": m.group(2)}
        if entry not in seen:
            seen.append(entry)
    return seen


OPERATING_CONDITIONS = re.compile(r"\s*operating_conditions\s*\(\s*\"?([^\")]*?)\"?\s*\)\s*\{(.*)$")


def liberty_conditions(path, limit=400):
    """The header of a Liberty file: {library, process, voltage, temperature, operating_conditions, conditions}.
    process, voltage and temperature are the nom_process, nom_voltage and nom_temperature lines.
    operating_conditions is the name in the default_operating_conditions line; conditions is the group of that
    name, {name, process, voltage, temperature}, or None when the header has no such group. A header can state its
    conditions in both places. It reads the first lines only (the header is before the first cell)."""
    out = {"library": None, "process": None, "voltage": None, "temperature": None, "operating_conditions": None, "conditions": None}
    groups, group = {}, None
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", errors="replace") as f:
        for number, line in enumerate(f):
            if number >= limit or re.match(r"\s*cell\s*\(", line):
                break
            m = OPERATING_CONDITIONS.match(line)
            if m:
                group, line = groups.setdefault(m.group(1), {"name": m.group(1), "process": None, "voltage": None, "temperature": None}), m.group(2)
            if group is not None:
                for name in ("process", "voltage", "temperature"):
                    m = re.search(r"(?:^|[\s;{])" + name + r"\s*:\s*(" + NUMBER + r")", line)
                    if m:
                        group[name] = float(m.group(1))
                if "}" in line:
                    group = None
                continue
            m = re.match(r"\s*library\s*\(\s*\"?([^\")\s]+)", line)
            if m and out["library"] is None:
                out["library"] = m.group(1)
            for key, name in (("nom_process", "process"), ("nom_voltage", "voltage"), ("nom_temperature", "temperature")):
                m = re.match(r"\s*" + key + r"\s*:\s*(" + NUMBER + r")", line)
                if m:
                    out[name] = float(m.group(1))
            m = re.match(r"\s*default_operating_conditions\s*:\s*\"?([^\";]*[^\";\s])", line)
            if m:
                out["operating_conditions"] = m.group(1)
    out["conditions"] = groups.get(out["operating_conditions"])
    return out


LIBERTY_TIME_UNIT = re.compile(r"\s*time_unit\s*:\s*\"?\s*(\d+)\s*(fs|ps|ns|us|ms|s)\b")


def liberty_time_unit(path, limit=400):
    """The time unit of a Liberty file (fs, ps, ns, us, ms or s) from the time_unit line of its header, or None when
    the header has no such line or the unit has a factor other than 1 (for example 10ps). A timing tool takes the
    unit of its reports from the first Liberty file that it reads."""
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", errors="replace") as f:
        for number, line in enumerate(f):
            if number >= limit or re.match(r"\s*cell\s*\(", line):
                break
            m = LIBERTY_TIME_UNIT.match(line)
            if m:
                return m.group(2) if int(m.group(1)) == 1 else None
    return None


def _corner_words(corner):
    """The voltage words and the temperature words of a corner name, and the other words:
    ([(word, volts)], [(word, degrees)], [word])."""
    voltages, temperatures, others = [], [], []
    for word in str(corner).split("_"):
        v, t = VOLTAGE_WORD.match(word), TEMPERATURE_WORD.match(word)
        if v:
            voltages.append((word, float("{}.{}".format(v.group(1), v.group(2) or "0"))))
        elif t:
            temperatures.append((word, float("{}.{}".format(t.group(2), t.group(3) or "0")) * (-1 if t.group(1) else 1)))
        elif word:
            others.append(word)
    return voltages, temperatures, others


def corner_conditions(corner):
    """The conditions that a corner name states: {process, voltage, temperature}, or None when the name states
    neither a voltage nor a temperature in a form that the reader knows. The forms are those of VOLTAGE_WORD and
    TEMPERATURE_WORD, in any order: nom_slow_1p08V_125C, nom_ss_100C_1v60, min_ff_n40C_1v95. A value is None when
    the name has no word for it, or more than one (the reader does not choose). process: the last other word of the
    name (slow, ss), as it is written."""
    voltages, temperatures, others = _corner_words(corner)
    voltage = voltages[0][1] if len(voltages) == 1 else None
    temperature = temperatures[0][1] if len(temperatures) == 1 else None
    if voltage is None and temperature is None:
        return None
    return {"process": others[-1] if others else None, "voltage": voltage, "temperature": temperature}


def label_check(corner, header, v_tol=0.011, t_tol=0.6):
    """The conditions in a corner name against the header of the library that the corner loads:
    {status, differences, not_checked}. header: the result of liberty_conditions. A header can state a condition in
    two places: the nom_voltage (nom_temperature) line, and the group of its default operating conditions.
    status: "mismatch" when a condition of the header differs from the name in each place that states it
    (differences: one text for each condition), else "not checked" when the voltage or the temperature was not
    compared (not_checked: one text for each, with the reason: the name does not state it in a known form, the
    header does not have it, or the two places of the header do not agree with each other), else "match".
    A name that the reader cannot read is never a match."""
    voltages, temperatures, _ = _corner_words(corner)
    group = header.get("conditions") or {}
    differences, not_checked = [], []
    for what, unit, words, tolerance in (("voltage", "V", voltages, v_tol), ("temperature", "C", temperatures, t_tol)):
        stated = [(place, value) for place, value in (("nom_" + what, header.get(what)), (
            "operating_conditions {}".format(group.get("name")), group.get(what))) if value is not None]
        if len(words) != 1:
            not_checked.append("the corner name {} {} (the reader knows forms such as {})".format(
                corner, "states no {}".format(what) if not words else "has {} {} words ({})".format(
                    len(words), what, ", ".join(word for word, _ in words)),
                "1p08V, 1v60 and 1P8" if what == "voltage" else "125C, 025C, m40C and n40C"))
            continue
        named = words[0][1]
        differ = [(place, value) for place, value in stated if abs(value - named) > tolerance]
        if not stated:
            not_checked.append("the header of the library has no nom_{} line and no group of default operating conditions "
                               "before its first cell".format(what))
        elif not differ:
            continue
        elif len(differ) < len(stated):
            not_checked.append("the header of the library states two {}s: {} (the corner name says {:g} {})".format(
                what, " and ".join("{:g} {} ({})".format(value, unit, place) for place, value in stated), named, unit))
        elif len({value for _, value in differ}) == 1:
            differences.append("{} {:g} {} (the corner name says {:g} {})".format(what, differ[0][1], unit, named, unit))
        else:
            differences.append("{} {} (the corner name says {:g} {})".format(
                what, " and ".join("{:g} {} ({})".format(value, unit, place) for place, value in differ), named, unit))
    status = "mismatch" if differences else ("not checked" if not_checked else "match")
    return {"status": status, "differences": differences, "not_checked": not_checked}


def label_mismatch(corner, header, v_tol=0.011, t_tol=0.6):
    """The differences between the conditions in a corner name and the header of the library that the corner loads:
    a list of texts (the differences of label_check). An empty list is not a pass: it is also the result for a
    name or a header without conditions. Use label_check to tell 'match' from 'not checked'."""
    return label_check(corner, header, v_tol, t_tol)["differences"]


# ------------------------------------------------------------------ timing reports

SLACK_LINE = re.compile(r"^\s*(" + NUMBER + r")\s+slack \((MET|VIOLATED)\)\s*$")
SUMMARY_LINE = re.compile(r"^\s*(wns|tns|worst slack)\s+(?:(max|min)\s+)?(" + NUMBER + r")\s*$")
# A report of a design without a constrained path: 'No paths found.' (report_checks) and a worst slack of INF.
NO_PATHS_LINE = re.compile(r"^\s*No paths found\.?\s*$")
INFINITE_SLACK = re.compile(r"^\s*worst slack\s+(?:(max|min)\s+)?[-+]?INF\s*$", re.I)
# A clock edge row of a path report. The time is the last number before the word clock: a report with more fields
# has more numbers before it (slew, delay, time).
CLOCK_EDGE = re.compile(r"^\s*(?:" + NUMBER + r"\s+)*(" + NUMBER + r")\s+clock (\S+) \((rise|fall) edge\)")
PATH_ROW = re.compile(r"^\s*(?:" + NUMBER + r"\s+)*(" + NUMBER + r")\s+(" + NUMBER + r")\s+[v^]\s+(\S+)\s+\(([^)]+)\)\s*$")
PATH_TYPE = re.compile(r"^\s*Path Type:\s*(max|min)\b")
# The compact formats of report_checks. -format end: a line 'max_delay/setup group <group>' (or 'min_delay/hold'),
# then a table 'Endpoint  Delay  Delay  Slack' with one row for each end point. -format summary: a table
# 'Startpoint  Endpoint  Slack'. -format slack_only: a table 'Group  Slack'. A name is never cut and never wrapped.
END_GROUP = re.compile(r"^\s*(max_delay/setup|min_delay/hold) group (\S.*?)\s*$")
COMPACT_HEAD = (("end", re.compile(r"^\s*Endpoint\s+Delay\s+Delay\s+Slack\s*$")),
                ("summary", re.compile(r"^\s*Startpoint\s+Endpoint\s+Slack\s*$")),
                ("slack_only", re.compile(r"^\s*Group\s+Slack\s*$")))
COMPACT_ROW = {
    "end": re.compile(r"^\s*(?P<endpoint>\S+) \([^)]*\)\s+" + NUMBER + r"\s+" + NUMBER + r"\s+(?P<slack>" + NUMBER + r") \((?P<met>MET|VIOLATED)\)\s*$"),
    "summary": re.compile(r"^\s*\S+ \([^)]*\)\s+(?P<endpoint>\S+) \([^)]*\)\s+(?P<slack>" + NUMBER + r")\s*$"),
    "slack_only": re.compile(r"^\s*(?P<group>\S.*?)\s+(?P<slack>" + NUMBER + r")\s*$"),
}
END_CHECK = {"max_delay/setup": "setup", "min_delay/hold": "hold"}
# The summary of a flow script (LibreLane): a title line 'Worst Slack (Setup)', a rule, then a line
# '<corner>: <value>' for each corner. The script can print a 'Writing metric' line before each value.
FLOW_TITLE = re.compile(r"^\s*(Worst Slack|Worst Negative Slack|Total Negative Slack) \((Setup|Hold)\)\s*$")
FLOW_VALUE = re.compile(r"^\s*(\S+):\s+(" + NUMBER + r")\s*$")
FLOW_KIND = {"Worst Slack": "worst_slack", "Worst Negative Slack": "wns", "Total Negative Slack": "tns"}
FLOW_CHECK = {"Setup": "max", "Hold": "min"}
# The worst slack of a design without a constrained path, as a number: the timing tool returns its 'infinite' value
# (1e+39 in OpenSTA) where a report prints INF.
NO_PATH_VALUE = 1e30
CHECK_NAME = {"max": "setup", "min": "hold"}
CREATE_CLOCK = re.compile(r"create_clock\b([^\n]*)")
# The messages of a timing tool that could not read or link its design: no timing follows them.
NO_DESIGN = re.compile(r"syntax error|is not a verilog module|[Nn]o such file|[Cc]annot (open|read)|not found|"
                       r"link_design|No design|no network has been linked|Error:", re.I)
# The subset that ends a run for sure. After such a line, the slack lines before it are of an older run.
NO_NETWORK = re.compile(r"syntax error|is not a verilog module|no network has been linked", re.I)
VIOLATION_COUNT = re.compile(r"^\s*max (slew|fanout|cap(?:acitance)?) violation(?:s)? count\s+(\d+)", re.I)
FOUND_VIOLATIONS = re.compile(r"Found (\d+) (slew|fanout|capacitance|long wire) violations")
CHECK_HEADING = re.compile(r"^\s*max (slew|fanout|capacitance)\s*$")
# The columns after the pin are limit, actual and (when printed) slack.
VIOLATOR_ROW = re.compile(r"^\s*.+?\s+(?:" + NUMBER + r"\s+){2,3}\(VIOLATED\)\s*$")
BUFFERS_INSERTED = re.compile(r"Inserted (\d+) buffers(?: in (\d+) nets)?")
REPAIR_TABLE_HEAD = re.compile(r"^\s*Iteration\s*\|.*Nets repaired")
KIND = {"cap": "capacitance", "capacitance": "capacitance", "slew": "slew", "fanout": "fanout"}
DELAY_RULES = {"slew", "capacitance"}
ELECTRICAL_RULES = DELAY_RULES | {"fanout"}
# The time unit of a report: the output of report_units (' time 1ps') or a set_cmd_units line of the log.
TIME_SCALE_NS = {"fs": 1e-6, "ps": 1e-3, "ns": 1.0, "us": 1e3, "ms": 1e6, "s": 1e9}
REPORT_UNITS_TIME = re.compile(r"^\s*time\s+1\s*(fs|ps|ns|us|ms|s)\s*$")
SET_CMD_UNITS_TIME = re.compile(r"set_cmd_units\b[^\n]*-time\s+(fs|ps|ns|us|ms|s)\b")


def time_units_of(text):
    """The time units that the log states, in order: [(line number, unit)] of each report_units output and each
    set_cmd_units line."""
    units = []
    for number, line in enumerate(text.splitlines(), 1):
        m = REPORT_UNITS_TIME.match(line) or SET_CMD_UNITS_TIME.search(line)
        if m:
            units.append((number, m.group(1)))
    return units


def time_unit_of(text):
    """The time unit that the log states (the last report_units or set_cmd_units line), or None."""
    units = time_units_of(text)
    return units[-1][1] if units else None


def _declared_periods(text):
    """The create_clock lines of the log that have a -period: [(clock, value, line number)], in the unit of each
    line. clock is the -name, or the port of a declaration without -name, or None."""
    found = []
    for m in CREATE_CLOCK.finditer(text):
        args = m.group(1)
        period = re.search(r"-period\s+(" + NUMBER + r")", args)
        if not period:
            continue
        name = re.search(r"-name\s+(\S+)", args)
        port = re.search(r"get_ports\s+\{?\s*([^\s\]}]+)", args)
        line = text.count("\n", 0, m.start()) + 1
        found.append((name.group(1) if name else (port.group(1) if port else None), float(period.group(1)), line))
    return found


CLOCK_TABLE_HEAD = re.compile(r"^\s*Clock\s+Period\s+Waveform\s*$")
CLOCK_TABLE_ROW = re.compile(r"^\s*(\S+)\s+(" + NUMBER + r")\s+" + NUMBER + r"\s+" + NUMBER + r"(?:\s+\(\w+\))?\s*$")


def _table_periods(text):
    """The rows of the clock tables of report_clock_properties ('Clock  Period  Waveform'): [(clock, value, line
    number)], in the unit of the report. A row with a period of 0 (a value below the digits that the table prints)
    is left out."""
    found, inside = [], False
    for number, line in enumerate(text.splitlines(), 1):
        if CLOCK_TABLE_HEAD.match(line):
            inside = True
        elif inside and re.match(r"^\s*-{5,}\s*$", line):
            continue
        elif inside:
            m = CLOCK_TABLE_ROW.match(line)
            if not m:
                inside = False
            elif float(m.group(2)) > 0:
                found.append((m.group(1), float(m.group(2)), number))
    return found


def _stated_period(found, clock):
    """The period that a list of clock statements [(clock, value, line)] gives as (value, line), or None. With a
    clock: the last statement of that clock. Without a known clock (None): the one value that all statements have,
    or None when they differ."""
    if clock is not None:
        named = [(value, line) for name, value, line in found if name == clock]
        return named[-1] if named else None
    values = {value for _, value, _ in found}
    return (values.pop(), found[-1][2]) if len(values) == 1 else None


def _declared_period(text, clock):
    """The -period of a create_clock line of the log as (value, line number), in the unit of that line, or None. clock is the clock of the
    worst slack: then only the last declaration of that clock counts (its -name, or the port of a declaration without
    -name); a declaration of another clock is never the period of the path. Without a known clock (clock None), the
    period is the one value that all declarations of the log have, or None when they differ."""
    found = _declared_periods(text)
    if clock is not None:
        # An inverted clock is shown as clk' in a path report.
        named = [(value, line) for name, value, line in found if name == clock.rstrip("'")]
        return named[-1] if named else None
    values = {value for _, value, _ in found}
    return (values.pop(), found[-1][2]) if len(values) == 1 else None


def _step(written):
    """The size of the last digit of a number as the log prints it: 0.01 for '-7.10'."""
    mantissa, _, exponent = written.lower().partition("e")
    try:
        return 10.0 ** (int(exponent or 0) - len(mantissa.partition(".")[2]))
    except OverflowError:
        # A number beyond the range of a float ('1e999'): its last digit is beyond it too.
        return float("inf")


def _lowest_with_path(entries, check=None):
    """The entry of the path report that has the lowest slack of the log (of one check: "setup" or "hold"; None:
    of all). It is the lowest slack line with a path report, when no other line (a summary line, or a slack line
    without a path report) is lower than it by more than the last digit that the two lines print. Else None: the
    log does not show the path of its lowest slack. A line that does not name its check counts for each check."""
    pool = [e for e in entries if check is None or e["check"] in (check, None)]
    with_path = [e for e in pool if e["start"] is not None and (check is None or e["check"] == check)]
    if not with_path:
        return None
    best = min(with_path, key=lambda e: e["value"])
    lowest = min(pool, key=lambda e: e["value"])
    return None if lowest["value"] < best["value"] - max(lowest["step"], best["step"]) else best


def _same_clock(path):
    """True when the launch edge and the capture edge of a path report are edges of one clock (clk and clk' are one
    clock)."""
    return path["clock"] is not None and path["capture_clock"] is not None and path["clock"].rstrip("'") == path["capture_clock"].rstrip("'")


def timing_report(text, time_unit=None, library_unit=None):
    """The timing results that a log or a report has. All times are in ns.

    {slack_lines, paths, incomplete_paths, summaries, worst_slack, worst_check, worst_slack_line, setup_slack,
    hold_slack, wns, worst_path, limit_clock, period, period_source, period_why, window, time_unit, time_units,
    time_unit_source, first_problem, stale, no_paths, no_paths_stale}

    slack_lines: the 'slack (MET)' and 'slack (VIOLATED)' lines [{value, met, line, check, form}], check "setup" for a
    path report with 'Path Type: max', "hold" for 'Path Type: min', else None; form "path". The rows of the compact
    formats of report_checks are slack lines too: form "end" (-format end; check from the line 'max_delay/setup
    group <group>' or 'min_delay/hold group <group>' above the table), "summary" (-format summary) and "slack_only"
    (-format slack_only), the last two with check None: these tables do not name their check. Such a row has no
    path report: it gives no stages and no clock. -format short has no slack: it is no timing result.
    paths: the count of complete
    path reports (a 'Startpoint:' line with its slack line); incomplete_paths: the 'Startpoint:' lines without a
    slack line (they are no timing result); summaries: the lines of report_wns, report_tns and report_worst_slack
    [{kind, check, value, line}], and the lines '<corner>: <value>' below a title 'Worst Slack (Setup)', 'Worst
    Negative Slack (Hold)' or 'Total Negative Slack (Setup)' of a flow script (with the corner; a value of 1e30 or
    more is the mark of a design without a constrained path, see no_paths); worst_slack: the lowest value of the slack lines, the worst slack lines and the
    negative wns lines, or None (wns is never above 0, so a wns of 0 is not a slack); worst_check: the check of that
    value ("setup", "hold", or None when the log does not name it); setup_slack and hold_slack: the lowest value
    of the lines of each check (max and min), or None; wns: the lowest wns line; worst_path: the path report of
    the lowest setup slack line, else of the lowest slack line (see _path), with is_worst: False when another line of
    the log has a lower slack of that check (the log does not show its worst path). worst_slack_line: the line of
    the worst slack. period: the period of the clock of the worst slack. That clock is the clock of the path report
    that has the worst slack (limit_clock); a path report of another slack never gives it. The period is the one of
    the create_clock line of that clock (period_source "create_clock"), else of the row of that clock in a table of
    report_clock_properties ("clock_properties"), else None. window: the time between the two clock edge rows of
    that path when they are the same edge of the same clock, else None. It is not the period: a multicycle path
    shows a multiple of the period there, in the same form. It is an upper limit of the period (see slack_limit).
    A rise edge and a fall edge, or the edges of two clocks, give no window. When the worst slack has no path
    report (a summary line below every path report, or a log without a path report), its clock is not known: the
    period is then the one value that all create_clock lines of the log have (else all rows of the clock tables),
    else None. period_why: the reason when the log does not give the period of the clock of the worst
    slack is not known, else None. time_unit: the argument ("input"), else the unit that the log
    states ("log"), else library_unit, the unit of the first Liberty file of the run ("liberty"), else ns
    ("assumed"). A log can state its unit more than one time (a report in ps, then a report in ns): each number has
    the unit of the newest unit line before it, and a number before the first unit line has the unit of that line.
    time_units: the units in the order of the log, without repeats; time_unit: the last one.
    no_paths: the lines that say that a report has no constrained path [{line, check}] ('No paths found.' with
    check None; a worst slack of INF, or of 1e30 or more in a flow summary, with its check); no_paths_stale: {line, check} when the newest worst slack
    line of a check is INF and the log has a slack value of that check before it (an appended log: the values are
    of an older run), else None. first_problem: the first line that tells why a timing tool has no design;
    stale: {last_result_line, problem} when such a line comes after the last result line of the log (a log that a
    script appends to: the results are of an older run), else None.
    """
    lines = text.splitlines()
    stated_units = [] if time_unit else time_units_of(text)
    stated = stated_units[-1][1] if stated_units else None
    unit = time_unit or stated or library_unit or "ns"
    unit_source = "input" if time_unit else ("log" if stated else ("liberty" if library_unit else "assumed"))

    def scale_at(number):
        """The factor to ns of a number at this line: the unit of the newest unit line at or before it, else of the
        first unit line of the log."""
        if not stated_units:
            return TIME_SCALE_NS[unit]
        before = [u for line_number, u in stated_units if line_number <= number]
        return TIME_SCALE_NS[before[-1] if before else stated_units[0][1]]

    def unit_at(number):
        before = [u for line_number, u in stated_units if line_number <= number]
        return (before[-1] if before else stated_units[0][1]) if stated_units else unit

    slack_lines, summaries, starts, open_starts, no_paths = [], [], [], [], []
    first_problem, last_result, stale = None, 0, None
    open_start, open_check = None, None
    # table: the compact table that is open {form, check, group}; group_line: the last 'max_delay/setup group' line;
    # flow: the title of a flow summary that is open (kind, check).
    table, group_line, flow = None, None, None
    for number, line in enumerate(lines, 1):
        if table is not None:
            m = COMPACT_ROW[table["form"]].match(line)
            if m:
                found = m.groupdict()
                met = found.get("met")
                slack_lines.append({"value": float(found["slack"]) * scale_at(number), "met": met == "MET" if met else float(found["slack"]) >= 0,
                                    "line": number, "start": None, "check": table["check"], "step": _step(found["slack"]) * scale_at(number),
                                    "form": table["form"], "endpoint": found.get("endpoint"), "group": found.get("group", table["group"])})
                last_result, stale = number, None
                continue
            if re.match(r"^\s*-{5,}\s*$", line):
                continue
            # Each other line ends the table: the tool prints an empty line after the last row.
            table = None
        if flow is not None:
            m = FLOW_VALUE.match(line)
            if m:
                value = float(m.group(2))
                if abs(value) >= NO_PATH_VALUE:
                    if flow[0] == "worst_slack":
                        no_paths.append({"line": number, "check": CHECK_NAME[flow[1]], "shown": "a worst slack of {:g}".format(value)})
                else:
                    summaries.append({"kind": flow[0], "check": flow[1], "value": value * scale_at(number), "line": number,
                                      "step": _step(m.group(2)) * scale_at(number), "corner": m.group(1)})
                    last_result, stale = number, None
                continue
            if not (re.match(r"^\s*=+\s*$", line) or line.lstrip().startswith(("Writing metric", "%"))):
                flow = None
        m = FLOW_TITLE.match(line)
        if m:
            flow = (FLOW_KIND[m.group(1)], FLOW_CHECK[m.group(2)])
            continue
        m = END_GROUP.match(line)
        if m:
            group_line = (END_CHECK[m.group(1)], m.group(2))
            continue
        form = next((name for name, head in COMPACT_HEAD if head.match(line)), None)
        if form:
            check, group = group_line if form == "end" and group_line else (None, None)
            table, group_line = {"form": form, "check": check, "group": group}, None
            continue
        m = SLACK_LINE.match(line)
        if m:
            slack_lines.append({"value": float(m.group(1)) * scale_at(number), "met": m.group(2) == "MET", "line": number, "start": open_start,
                                "check": open_check if open_start is not None else None, "step": _step(m.group(1)) * scale_at(number), "form": "path"})
            if open_start is not None:
                starts.append(open_start)
            open_start, open_check, last_result, stale = None, None, number, None
            continue
        m = PATH_TYPE.match(line)
        if m and open_start is not None:
            open_check = CHECK_NAME[m.group(1)]
            continue
        m = SUMMARY_LINE.match(line)
        if m:
            summaries.append({"kind": m.group(1).replace("worst slack", "worst_slack"), "check": m.group(2), "value": float(m.group(3)) * scale_at(number), "line": number,
                              "step": _step(m.group(3)) * scale_at(number)})
            last_result, stale = number, None
            continue
        m = INFINITE_SLACK.match(line)
        if m or NO_PATHS_LINE.match(line):
            no_paths.append({"line": number, "check": CHECK_NAME.get(m.group(1)) if m else None})
            continue
        if line.startswith("Startpoint:"):
            if open_start is not None:
                open_starts.append(open_start)
            open_start, open_check = number, None
            continue
        if line.lstrip().startswith(("#", "+", "%")):
            continue
        if first_problem is None and NO_DESIGN.search(line):
            first_problem = {"line": number, "text": line.strip()[:200]}
        if stale is None and last_result and NO_NETWORK.search(line):
            stale = {"last_result_line": last_result, "problem": {"line": number, "text": line.strip()[:200]}}
    if open_start is not None:
        open_starts.append(open_start)
    wns = [s["value"] for s in summaries if s["kind"] == "wns"]
    # Each slack value with its check. A wns of 0 is not a slack; a negative wns is the worst slack of its check.
    entries = [{"value": s["value"], "check": s["check"], "line": s["line"], "step": s["step"], "start": s["start"]} for s in slack_lines]
    entries += [{"value": s["value"], "check": CHECK_NAME.get(s["check"]), "line": s["line"], "step": s["step"], "start": None}
                for s in summaries if s["kind"] == "worst_slack" or (s["kind"] == "wns" and s["value"] < 0)]
    checked = [(e["value"], e["check"], e["line"]) for e in entries]
    values = [value for value, _, _ in checked]
    by_check = {name: [value for value, check, _ in checked if check == name] for name in ("setup", "hold")}
    worst_check, worst_line = None, None
    if values:
        # The check of the lowest value. When a line without a check has the same value, the named check counts.
        named = [check for value, check, _ in checked if value == min(values) and check]
        worst_check = named[0] if named else None
        worst_line = min(entries, key=lambda e: e["value"])["line"]
    # A worst slack of INF after the slack values of the same check: the newest run found no path for it.
    no_paths_stale = None
    for entry in no_paths:
        if entry["check"] is None:
            continue
        same = [line for _, check, line in checked if check == entry["check"]]
        if same and max(same) < entry["line"]:
            no_paths_stale = entry
    worst_path = None
    with_path = [s for s in slack_lines if s["start"] is not None]
    if with_path:
        # The logic of the design is on the setup path: a hold path is short. So the worst path is the worst setup
        # path when the log has one.
        setup_paths = [s for s in with_path if s["check"] == "setup"]
        worst = min(setup_paths or with_path, key=lambda s: s["value"])
        worst_path = _path(lines, worst["start"], worst["line"])
        worst_path["slack"] = worst["value"]
        worst_path["check"] = worst["check"]
        worst_path["is_worst"] = _lowest_with_path(entries, "setup" if setup_paths else None) is not None
    # The clock of the worst slack is the clock of the path report that has this slack. The period of the path
    # report of another slack is never used for it.
    period, period_source, period_why, limit_clock, window = None, None, None, None, None
    carrier = _lowest_with_path(entries)
    limit_path = _path(lines, carrier["start"], carrier["line"]) if carrier is not None else None
    # The statements of the log about its clocks: the create_clock lines, else the tables of report_clock_properties.
    stated, stated_source = _declared_periods(text), "create_clock"
    if not stated:
        stated, stated_source = _table_periods(text), "clock_properties"
    if limit_path and _same_clock(limit_path):
        limit_clock = limit_path["clock"].rstrip("'")
        # The time between the launch edge and the capture edge of the path. It is the period for a path of one
        # cycle and a multiple of it for a multicycle path: the two look the same in a path report. So it is an
        # upper limit of the period, never the period.
        window = limit_path["window"] * scale_at(limit_path["line"]) if limit_path["window"] else None
        found = _declared_period(text, limit_clock) or _stated_period(_table_periods(text), limit_clock)
        if found:
            period, period_source = found[0] * scale_at(found[1]), "create_clock" if _declared_period(text, limit_clock) else "clock_properties"
        else:
            period_why = "the log does not state the period of the clock {} (no create_clock line of this clock and no table of report_clock_properties)".format(limit_clock) + (
                ". The launch edge and the capture edge of the path of the worst slack are {:g} ns apart: that is the clock "
                "period only for a path of one cycle, and a path of more cycles (set_multicycle_path) has the same form. "
                "The slack is inside the limit for a period of {:g} ns".format(window, window) if window else "")
    elif limit_path and limit_path["clock"] is not None and limit_path["capture_clock"] is not None:
        period_why = ("the path of the worst slack (line {}) goes from clock {} to clock {}: it has no clock period of "
                      "its own").format(limit_path["line"], limit_path["clock"], limit_path["capture_clock"])
    else:
        # The clock of the worst slack is not known: no path report has this slack, or the path report has no clock
        # edge rows that the reader knows. One period for all clocks of the log is the period of each of them.
        found = _stated_period(stated, None)
        if found:
            period, period_source = found[0] * scale_at(found[1]), stated_source
        elif values:
            differ = "the clock statements of the log ({}) have different periods ({})".format(
                "create_clock lines" if stated_source == "create_clock" else "the table of report_clock_properties",
                ", ".join("{} {:g} {}".format(name or "?", value, unit_at(line)) for name, value, line in stated)) if stated else None
            if limit_path:
                if differ:
                    period_why = ("its clock is not known: the path report of the worst slack (line {}) has no clock edge rows "
                                  "that the reader knows, and {}").format(limit_path["line"], differ)
            elif with_path:
                period_why = ("its clock is not known: the worst slack is in line {}, and no path report of the log has this "
                              "slack. {}. The period of a path report of another slack is not used for it").format(
                                  worst_line, differ[0].upper() + differ[1:] if differ else "The log has no create_clock line")
            elif differ:
                period_why = "its clock is not known: the log has no path report, and {}".format(differ)
    units_in_order = []
    for _, u in stated_units:
        if not units_in_order or units_in_order[-1] != u:
            units_in_order.append(u)
    return {"slack_lines": slack_lines, "paths": len(starts), "incomplete_paths": len(open_starts), "summaries": summaries,
            "worst_slack": min(values) if values else None, "worst_check": worst_check, "worst_slack_line": worst_line,
            "setup_slack": min(by_check["setup"]) if by_check["setup"] else None,
            "hold_slack": min(by_check["hold"]) if by_check["hold"] else None,
            "wns": min(wns) if wns else None, "worst_path": worst_path,
            "limit_clock": limit_clock, "period": period, "period_source": period_source, "period_why": period_why, "window": window, "time_unit": unit, "time_units": units_in_order or [unit],
            "time_unit_source": unit_source, "first_problem": first_problem, "stale": stale, "no_paths": no_paths,
            "no_paths_stale": no_paths_stale}


def _path(lines, start, end):
    """One path report (from its 'Startpoint:' line to its slack line): {line, startpoint, endpoint, clock,
    capture_clock, window, stages, logic_depth, cells}. stages: the cells with a delay on the data path, from the start point (the launch
    cell included) to the end point; the cells of the clock network before the start point are not stages.
    logic_depth: the cells between the start point and the end point; cells: the cell name of each stage, in order.
    clock and capture_clock: the clocks of the first and the last clock edge row (the launch and the capture edge).
    window: the time between these two rows when they are the same edge of the same clock (in the unit of the
    report); else None. It is the clock period for a path of one cycle only."""
    out = {"line": start, "startpoint": None, "endpoint": None, "clock": None, "capture_clock": None, "window": None, "stages": None,
           "logic_depth": None, "cells": []}
    edges = []
    instances = []
    arrived = False
    for line in lines[start - 1:end]:
        if line.startswith("Startpoint:"):
            out["startpoint"] = line.split()[1]
        elif line.startswith("Endpoint:"):
            out["endpoint"] = line.split()[1]
        m = CLOCK_EDGE.match(line)
        if m:
            edges.append((float(m.group(1)), m.group(2), m.group(3)))
        if "data arrival time" in line:
            arrived = True
        m = PATH_ROW.match(line)
        if m and not arrived:
            pin, cell = m.group(3), m.group(4)
            instance = pin.rsplit("/", 1)[0] if "/" in pin else None
            # A row of a port ('x[3] (in)') or of a net is not a cell.
            if instance is None or cell in ("in", "out", "net"):
                continue
            if not instances or instances[-1][0] != instance:
                instances.append((instance, cell))
    if edges:
        out["clock"] = edges[0][1]
    if len(edges) >= 2:
        out["capture_clock"] = edges[-1][1]
    if len(edges) >= 2 and edges[0][1:] == edges[-1][1:] and edges[-1][0] > edges[0][0]:
        out["window"] = edges[-1][0] - edges[0][0]
    if instances:
        # The rows before the start point are cells of the clock network (clock buffers): not part of the data path.
        names = [name for name, _ in instances]
        if out["startpoint"] in names:
            instances = instances[names.index(out["startpoint"]):]
        # The last instance is the end point when the path ends at a pin of a cell (a flip-flop input).
        ends_at_cell = out["endpoint"] is not None and instances[-1][0] == out["endpoint"]
        data = instances[:-1] if ends_at_cell else instances
        out["stages"] = len(data)
        starts_at_cell = out["startpoint"] is not None and data and data[0][0] == out["startpoint"]
        out["logic_depth"] = len(data) - (1 if starts_at_cell else 0)
        out["cells"] = [cell for _, cell in data]
    return out


# A line of a flow script that names the corner of the reports after it: '===== nom_typ_1p20V_25C Corner ====='.
CORNER_BANNER = re.compile(r"^\s*=+\s*(\S+)\s+corner\s*=+\s*$", re.I)


def _silent_violator_rules(arguments, lines, after):
    """Rules checked by a silent report whose log continued to the next command."""
    flags = set(re.sub(r"(?:^|\s)-digits\s+\d+(?=\s|$)", " ", arguments).split())
    selected = {kind for kind in ELECTRICAL_RULES if "-max_" + kind in flags}
    allowed = {"-violators", "-no_line_splits"} | {"-max_" + kind for kind in selected}
    if "-violators" not in flags or flags - allowed:
        # A redirected, filtered or otherwise unrecognised report cannot establish design-wide zeros.
        return set()
    while after < len(lines) and not lines[after].strip():
        after += 1
    if after == len(lines) or not (COMMAND_ECHO.match(lines[after]) or SUMMARY_LINE.match(lines[after])):
        return set()
    return selected or ELECTRICAL_RULES


def design_violations(text):
    """The slew, fanout and capacitance violations that a log reports, before and after a repair:
    {found, remaining, by_corner, before_repair, incomplete, unchecked, buffers, repair_line}.

    found: {kind: count} of repair_design ('Found N ... violations'). remaining: {kind: count} after the last repair
    of the log; a kind that the log does not report after the last repair is not in the dict. A report is a violator
    table of report_check_types or a 'violation count' line. A log can report each corner after a line with the
    corner name ('=== <name> Corner ==='): the newest report of each corner counts, and remaining is the highest
    count over the corners (by_corner: {kind: {corner: count}} for the kinds with such lines). A report of one corner
    never replaces the count of another corner. before_repair: {kind: count} of the reports before the last repair.
    incomplete: the tables that end with the log [{kind, line, rows, corner}]: the tool ends each table with an
    empty line and prints no table without rows, so such a table was cut. A cut table never lowers a count; its
    rows count as 'this many or more'. unchecked: delay rules found by repair_design without a later check.
    buffers: the buffers that the repair inserted, or None. repair_line."""
    lines = text.splitlines()
    found, before_repair, counts, incomplete = {}, {}, {}, []
    buffers, repair_line = None, None
    corner = None
    heading, head_line, head_corner = None, 0, None
    rows = 0
    ruled = False
    in_repair = False
    unchecked = set()
    table_rules = DELAY_RULES

    def checked(kind, at_corner):
        unchecked.discard((kind, at_corner))
        unchecked.discard((kind, None))

    def close():
        nonlocal heading
        # The newest table of a kind replaces an older one of the same corner. A heading without the rule line of
        # its table is not a table.
        if heading is not None and (ruled or rows):
            counts.setdefault(heading, {})[head_corner] = rows
            # A combined violator report prints tables only for rules with violations.
            for kind in table_rules | {heading}:
                checked(kind, head_corner)
        heading = None

    for number, line in enumerate(lines, 1):
        command = COMMAND_ECHO.match(line)
        report_command = re.match(r"^\s*(?:\+ )?report_check_types\b(.*)", line)
        if command or report_command:
            close()
            table_rules = DELAY_RULES
            if report_command:
                flags = report_command.group(1).split()
                table_rules = {kind for kind in DELAY_RULES if "-max_" + kind in flags}
                silent = _silent_violator_rules(report_command.group(1), lines, number)
                if silent:
                    in_repair = False
                    for kind in silent:
                        counts.setdefault(kind, {})[corner] = 0
                        checked(kind, corner)
        if "repair_design" in line and repair_line is None:
            repair_line = number
        found_here = FOUND_VIOLATIONS.search(line)
        inserted = BUFFERS_INSERTED.search(line)
        inserted = inserted if inserted and "hold" not in line else None
        if REPAIR_TABLE_HEAD.match(line) or found_here or inserted:
            # A repair: the tables before it show the design before the repair.
            close()
            if not in_repair:
                before_repair.update({kind: max(by.values()) for kind, by in counts.items()})
                counts.clear()
                in_repair = True
            repair_line = repair_line or number
        if found_here:
            count, kind = int(found_here.group(1)), found_here.group(2)
            found[kind] = found.get(kind, 0) + count
            if count and kind in DELAY_RULES:
                unchecked.add((kind, corner))
        if inserted:
            buffers = (buffers or 0) + int(inserted.group(1))
        m = CORNER_BANNER.match(line)
        if m:
            close()
            corner = m.group(1)
            continue
        m = VIOLATION_COUNT.match(line)
        if m:
            close()
            in_repair = False
            counts.setdefault(KIND[m.group(1).lower()], {})[corner] = int(m.group(2))
            checked(KIND[m.group(1).lower()], corner)
            continue
        m = CHECK_HEADING.match(line)
        if m:
            close()
            in_repair = False
            heading, head_line, head_corner, rows, ruled = m.group(1), number, corner, 0, False
            continue
        if heading is not None:
            if re.match(r"^-{5,}\s*$", line):
                ruled = True
            elif VIOLATOR_ROW.match(line):
                rows += 1
            elif ruled and not line.strip():
                # OpenSTA can separate pin rows with blank lines. At EOF a final blank closes the table.
                if number == len(lines) or (lines[number].strip() and not VIOLATOR_ROW.match(lines[number])):
                    close()
            elif line.startswith("[") or line.startswith("Startpoint:") or SUMMARY_LINE.match(line):
                close()
    if heading is not None:
        # The log ends inside a table (or after its heading): the table was cut. Its rows are a lower limit.
        incomplete.append({"kind": heading, "line": head_line, "rows": rows, "corner": head_corner})
        older = counts.get(heading, {}).get(head_corner)
        if rows > (older or 0):
            counts.setdefault(heading, {})[head_corner] = rows
    if buffers is None:
        # repair_design prints no 'Inserted' line when it inserts no buffer: the last row of its table has the count.
        for table in repair_tables(text):
            last = table["final"] or (table["rows"][-1] if table["rows"] else None)
            if "nets_repaired" in table["columns"] and last and last.get("buffers") is not None:
                buffers = int(last["buffers"])
                repair_line = repair_line or table["line"]
    remaining = {kind: max(by.values()) for kind, by in counts.items()}
    by_corner = {kind: {name: count for name, count in by.items() if name is not None}
                 for kind, by in counts.items() if any(name is not None for name in by)}
    return {"found": found, "remaining": remaining, "by_corner": by_corner, "before_repair": before_repair, "incomplete": incomplete,
            "unchecked": sorted({kind for kind, _ in unchecked}), "buffers": buffers, "repair_line": repair_line}


# A slack below this multiple of the clock period (negative) is not a timing result: a path cannot be that slow in a
# circuit that works at all. It is the mark of a net that the check did not model (no buffers, no placement).
MAX_SLACK_PERIODS = 10.0
# The maximum remaining violations of each delay rule for a valid check.
MAX_VIOLATIONS = 0


def slack_limit(report, clock_period=None, max_slack_periods=MAX_SLACK_PERIODS):
    """The check of the worst slack against a multiple of the clock period:
    {evaluated, beyond, periods, at_least, period, period_source, window, why}. clock_period is in ns (from the
    caller). A slack that is not negative is never beyond the limit. The check does not run (evaluated False, with
    the reason in why) when the worst slack is negative and the period is not known, or when the period comes from
    the caller and the time unit of the log is only assumed: then the two numbers can have different units.
    Without a period, the time between the launch edge and the capture edge of the path of the worst slack (window)
    is an upper limit of the period. A slack beyond the limit for that time is beyond it for the period too
    (beyond True, at_least True: periods is then a lower limit). A slack inside the limit for that time is not
    checked: the period can be shorter (a multicycle path)."""
    worst = report["worst_slack"]
    period = clock_period if clock_period else report["period"]
    source = "input" if clock_period else report["period_source"]
    window = report.get("window")
    out = {"evaluated": True, "beyond": False, "periods": None, "at_least": False, "period": period, "period_source": source,
           "window": window, "why": None, "why_unit": False}
    if worst is None or worst >= 0:
        return out
    if clock_period and report["time_unit_source"] == "assumed":
        out.update(evaluated=False, why_unit=True, why="the clock period is an input in ns, and the log does not state its time unit (no report_units "
                   "output, no set_cmd_units line). Give time_unit (for example ns or ps), or liberty.")
        return out
    if period:
        out["periods"] = -worst / period
        out["beyond"] = worst < -max_slack_periods * period
        return out
    if window and worst < -max_slack_periods * window:
        out.update(periods=-worst / window, beyond=True, at_least=True)
        return out
    why = report.get("period_why") or ("the log gives no clock period (no create_clock line, no table of report_clock_properties, "
                                       "and the path report does not show the same edge of one clock two times)")
    out.update(evaluated=False, why="the worst slack is negative and {}. Give clock_period_ns.".format(why))
    return out


def no_timing_verdict(report):
    """The verdict of a log without current timing, or None if the log has timing."""
    if not report["slack_lines"] and not report["summaries"]:
        why = report["first_problem"]
        return "not run", ["the log has no slack line and no summary line: the timing step produced no timing" + (
            " ({} path header{} without a slack line)".format(report["incomplete_paths"], "" if report["incomplete_paths"] == 1 else "s")
            if report["incomplete_paths"] else "") + (
            ". First problem in the log, line {}: {}".format(why["line"], why["text"]) if why else "")]
    if report["no_paths"] and report["worst_slack"] is None:
        first = report["no_paths"][0]
        return "not run", [("the timing tool found no constrained path (line {}: {}): no timing check was made. The design "
                            "has no clock, or no constraint makes a path. A wns of 0 in such a log is not a result").format(
                                first["line"], "'No paths found.'" if first["check"] is None else first.get("shown", "a worst slack of INF"))]
    if report["no_paths_stale"]:
        entry = report["no_paths_stale"]
        return "not run", [("the last run in the log found no constrained path for the {} check (line {}: {}). The slack "
                            "lines before it are of an older run in the same log").format(
                                entry["check"], entry["line"], entry.get("shown", "a worst slack of INF"))]
    if report["stale"]:
        stale = report["stale"]
        return "not run", [("the last run in the log produced no timing. Line {}: {}. The slack lines up to line {} are of an "
                            "older run in the same log").format(stale["problem"]["line"], stale["problem"]["text"], stale["last_result_line"])]
    return None


def check_timing(report, violations, clock_period=None, max_slack_periods=MAX_SLACK_PERIODS, max_violations=MAX_VIOLATIONS):
    """The verdict of a timing log: (status, reasons). status: "not run" (the log has no complete slack line and no
    summary line, the last run has none, or a repair lacks a later violation check), "invalid check" (the numbers are there, but they are not timing
    results; also a violator table that the end of the log cuts), or "valid". The reasons of an invalid check do not have the slack in ns: it is not a result. A slack
    limit that could not be checked is not a reason (see slack_limit)."""
    missing = no_timing_verdict(report)
    if missing:
        return missing
    reasons = []
    limit = slack_limit(report, clock_period, max_slack_periods)
    if limit["evaluated"] and limit["beyond"] and limit["at_least"]:
        reasons.append(("the worst slack is {:.1f} clock periods negative or more (the launch edge and the capture edge of its "
                        "path are {:g} ns apart, and the clock period is not longer than that; the limit is {:g} periods): this "
                        "is not a timing result").format(limit["periods"], limit["window"], max_slack_periods))
    elif limit["evaluated"] and limit["beyond"]:
        reasons.append(("the worst slack is {:.1f} clock periods negative (period {:g} ns; the limit is {:g} "
                        "periods): this is not a timing result").format(limit["periods"], limit["period"], max_slack_periods))
    left = {k: v for k, v in violations["remaining"].items() if k in DELAY_RULES and v > max_violations}
    if left:
        repaired = violations["repair_line"] is not None

        def where(kind, count):
            # The corner with this count, when the log reports more than one corner.
            by = violations.get("by_corner", {}).get(kind, {})
            names = [name for name, value in by.items() if value == count]
            return " (corner {})".format(names[0]) if names and len(by) > 1 else ""

        reasons.append("{}: {} (the limit is {}){}".format(
            "after repair_design these violations remain" if repaired else "the report has these violations",
            ", ".join("{} max {}{}".format(v, k, where(k, v)) for k, v in sorted(left.items())), max_violations,
            "; the repair inserted {} buffers".format(violations["buffers"] or 0) if repaired else ""))
    for table in violations.get("incomplete", []):
        reasons.append(("the max {} table at line {} is cut off (the log ends inside it, after {} row{}): the violations of "
                        "this kind cannot be counted").format(table["kind"], table["line"], table["rows"], "" if table["rows"] == 1 else "s"))
    if reasons:
        return "invalid check", reasons
    if violations["unchecked"]:
        return "not run", ["repair_design found {} violations. The log has no follow-up check for these rules.".format(
            " and ".join(violations["unchecked"]))]
    return "valid", []
