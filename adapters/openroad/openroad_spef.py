"""Reader and check for an extracted SPEF file. Pure text parsing: no tool run, no PDK facts.

An extraction can end without an error and write a SPEF whose wires have no resistance, for example when the
extraction takes the layer resistance from a technology LEF that has no RESISTANCE values. The timing with such a
file looks better than it is. The check counts the resistance segments and the segments with 0 ohm. It also checks
that each net of the file has its end: a file that ends inside a net is a part of an extraction.
"""

import gzip
import math
import re
import zlib

UNIT = re.compile(r"^\*([TCRL])_UNIT\s+([-+0-9.eE]+)\s+(\w+)")
R_SCALE = {"OHM": 1.0, "KOHM": 1e3, "MOHM": 1e6}
C_SCALE = {"FF": 1e-3, "PF": 1.0, "NF": 1e3}
# The share of resistance segments with 0 ohm that a real extraction can have: short segments, a via model without
# resistance. More than this share is not plausible for a routed block.
MAX_ZERO_FRACTION = 0.25
# A segment below this value counts as 0 ohm. An extraction without layer resistance can write values such as 1e-17.
ZERO_OHM = 1e-6
# A value at or below this (negative) is a negative resistance. The noise of an extraction without layer resistance
# is about 1e-16 ohm, far inside this limit.
NEGATIVE_OHM = 1e-9
# The nets with two or more terminals and no resistance between two different nodes that a valid file can have.
MAX_UNCONNECTED_NETS = 0
CORNERS = ("best", "typical", "worst")
# A value of a SPEF file is one number, or three numbers for the best, typical and worst case ('0.5:0.6:0.7').
SPEF_NUMBER = r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?"
SPEF_VALUE = re.compile(r"^(" + SPEF_NUMBER + r")(?::(" + SPEF_NUMBER + r"):(" + SPEF_NUMBER + r"))?$")


def spef_value(word):
    """The numbers of a SPEF value: [x] or [best, typical, worst]. None when the word is not a value, and when a
    number is beyond the range of a 64-bit float ('1e309' is read as infinity: that is not a value of a wire)."""
    m = SPEF_VALUE.match(word)
    if not m:
        return None
    values = [float(g) for g in m.groups() if g is not None]
    return values if all(math.isfinite(v) for v in values) else None


def _lines(f):
    """The lines of the file. Damaged gzip data (a cut file, a damaged block) is an OSError, as a file that is not gzip data."""
    try:
        for line in f:
            yield line
    except (EOFError, zlib.error) as e:
        raise OSError("damaged gzip data: {}".format(e))


def read_spef(path, examples=5):
    """The counts of a SPEF file: {design, r_unit, c_unit, unit_errors, nets, nets_with_res, res_segments,
    res_zero_segments, res_negative_segments, res_bad_rows, res_total_ohm, cap_total_pf, zero_nets (the first nets
    whose segments are all 0 ohm), nets_without_res (the first nets with no segment), nets_all_zero, bad_rows (the
    first rows of a *RES section that are not a resistance), res_zero_fraction, nets_unclosed, unclosed_nets, cut,
    cap_bad_nets, bad_cap_nets, range_errors, program, version, program_line, version_line, res_self_loops,
    nets_unconnected, unconnected_nets}.

    program and version: the values of the *PROGRAM and *VERSION lines of the header (the tool that wrote the file),
    or None.

    A resistance segment is a row of a *RES section between two different nodes. A row from a node to the same node
    (res_self_loops) is not a segment: it is in no count and in no sum. The terminals of a net are the *I and *P
    lines of its *CONN section. nets_unconnected: the nets with two or more terminals and no segment (no *RES row, or
    rows from a node to the same node only); unconnected_nets: the first ones, with their line.

    Each number of the result is finite. A value that is beyond the range of a 64-bit float (as written, as
    '1e309', or after the unit of the file is applied) is not a value: the row is counted in res_bad_rows, the net in
    cap_bad_nets, and a unit with such a factor is a unit error. range_errors: the sums that left the range (the
    sum is then None).

    The total capacitance of a net is the value after the net name in its *D_NET line. cap_bad_nets: the nets whose
    line has no value there (no word, or a word that is not a number); bad_cap_nets: the first ones, with their
    line. cap_total_pf is then the sum of the other nets only: it is not the capacitance of the file.

    A net starts with *D_NET and ends with *END. nets_unclosed: the nets without their *END line (unclosed_nets: the
    first ones, with the line of their *D_NET). cut: {net, line, last_line} when the file ends inside a net (a file
    that a tool did not finish, or a copy that stopped), else None. The counts of such a file are of a part of the
    extraction.

    A resistance is one number or a triplet (best:typical:worst). A triplet is one segment: its typical value goes
    into the sum, the segments of 0 ohm (below 1e-6 ohm) are counted for each of the three corners (res_zero_by_corner; a single
    number counts in all three), res_zero_segments is the count of the corner with the most, and a segment is
    negative when one value is -1e-9 ohm or lower. A row of a *RES
    section that cannot be read is counted in res_bad_rows: it is never left out without a count. unit_errors: a
    *R_UNIT or *C_UNIT that is missing or not known (the sums are then in the numbers of the file, without a scale).
    The function reads the file line by line. It raises OSError or EOFError for a file that cannot be read (also a
    .gz file that is not gzip data)."""
    out = {"design": None, "r_unit": None, "c_unit": None, "unit_errors": [], "nets": 0, "nets_with_res": 0, "res_segments": 0,
           "res_zero_segments": 0, "res_negative_segments": 0, "res_bad_rows": 0, "res_total_ohm": 0.0, "cap_total_pf": 0.0,
           "zero_nets": [], "nets_without_res": [], "nets_all_zero": 0, "bad_rows": [], "res_zero_by_corner": [0, 0, 0],
           "triplets": 0, "nets_unclosed": 0, "unclosed_nets": [], "cut": None, "cap_bad_nets": 0, "bad_cap_nets": [],
           "range_errors": [], "program": None, "version": None, "program_line": None, "version_line": None,
           "res_self_loops": 0, "nets_unconnected": 0, "unconnected_nets": []}
    r_scale, c_scale = 1.0, 1.0
    names = {}
    section = None
    net, net_segments, net_zero, net_line, net_terminals, net_loops = None, 0, 0, 0, 0, 0
    number = 0

    def close(ended):
        """The end of the open net: at its *END line (ended), or at the next *D_NET or the end of the file (not ended)."""
        if net is None:
            return
        name = names.get(net, net)
        if not ended:
            out["nets_unclosed"] += 1
            if len(out["unclosed_nets"]) < examples:
                out["unclosed_nets"].append("{}, line {}".format(name, net_line))
        if net_segments == 0 and net_terminals >= 2:
            # The terminals of this net have no resistance between them: a timing run takes its wire as ideal.
            out["nets_unconnected"] += 1
            if len(out["unconnected_nets"]) < examples:
                out["unconnected_nets"].append("{}, line {} ({} terminals, {})".format(name, net_line, net_terminals, (
                    "{} resistor{} from a node to the same node".format(net_loops, "" if net_loops == 1 else "s") if net_loops
                    else "no resistor")))
        if net_segments == 0:
            if len(out["nets_without_res"]) < examples:
                out["nets_without_res"].append(name)
        else:
            out["nets_with_res"] += 1
            if net_zero == net_segments:
                out["nets_all_zero"] += 1
                if len(out["zero_nets"]) < examples:
                    out["zero_nets"].append(name)

    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", errors="replace") as f:
        for number, raw in enumerate(_lines(f), 1):
            line = raw.strip()
            if not line or line.startswith("//"):
                continue
            if line.startswith("*"):
                word = line.split(None, 1)[0]
                if word == "*D_NET" or word == "*R_NET":
                    close(False)
                    parts = line.split()
                    net, net_segments, net_zero, net_line = parts[1] if len(parts) > 1 else "?", 0, 0, number
                    net_terminals, net_loops = 0, 0
                    section = "net"
                    out["nets"] += 1
                    total = spef_value(parts[2]) if len(parts) > 2 else None
                    if total and math.isfinite(total[len(total) // 2] * c_scale):
                        out["cap_total_pf"] += total[len(total) // 2] * c_scale
                    else:
                        # A net without its total capacitance: the sum of the file is not a sum of all nets.
                        out["cap_bad_nets"] += 1
                        if len(out["bad_cap_nets"]) < examples:
                            out["bad_cap_nets"].append("{}, line {}".format(names.get(net, net), number))
                    continue
                if word in ("*CONN", "*CAP", "*RES", "*INDUC", "*NAME_MAP", "*PORTS"):
                    section = word[1:].lower()
                    continue
                if word == "*END":
                    close(True)
                    net, section = None, None
                    continue
                if word in ("*PROGRAM", "*VERSION") and net is None:
                    # The program that wrote the file and its version, as the header states them.
                    m = re.match(r'\*\w+\s+"?([^"]*)"?', line)
                    out[word[1:].lower()] = (m.group(1).strip() or None) if m else None
                    if out[word[1:].lower()]:
                        out[word[1:].lower() + "_line"] = number
                    continue
                if word == "*DESIGN":
                    m = re.match(r'\*DESIGN\s+"?([^"]+)"?', line)
                    out["design"] = m.group(1).strip() if m else None
                    continue
                m = UNIT.match(line)
                if m:
                    kind, factor, unit = m.group(1), float(m.group(2)), m.group(3).upper()
                    if kind == "R":
                        out["r_unit"] = "{:g} {}".format(factor, unit)
                        if unit in R_SCALE and 0 < factor < math.inf:
                            r_scale = factor * R_SCALE[unit]
                        else:
                            out["unit_errors"].append("*R_UNIT {:g} {}".format(factor, unit))
                    elif kind == "C":
                        out["c_unit"] = "{:g} {}".format(factor, unit)
                        if unit in C_SCALE and 0 < factor < math.inf:
                            c_scale = factor * C_SCALE[unit]
                        else:
                            out["unit_errors"].append("*C_UNIT {:g} {}".format(factor, unit))
                    continue
                if section == "name_map":
                    parts = line.split(None, 1)
                    if len(parts) == 2 and len(names) < 2000000:
                        names[parts[0]] = parts[1].replace("\\", "")
                    continue
                if section not in ("conn", "cap", "res", "induc"):
                    continue
                if section == "conn" and net is not None and line.split(None, 1)[0] in ("*I", "*P"):
                    # A terminal of the net: a pin of an instance or a port. A line *N is an internal node.
                    net_terminals += 1
            if section == "res" and net is not None:
                parts = line.split()
                values = spef_value(parts[3]) if len(parts) >= 4 else None
                # A value that is beyond the range of a number, as written or with the unit of the file, is no
                # resistance of a wire.
                if values is None or not all(math.isfinite(v * r_scale) for v in values):
                    out["res_bad_rows"] += 1
                    if len(out["bad_rows"]) < examples:
                        out["bad_rows"].append("line {}: {}{}".format(number, line[:80], (
                            " (a value beyond the range of a number)" if len(parts) >= 4 and SPEF_VALUE.match(parts[3]) else "")))
                    continue
                if parts[1] == parts[2]:
                    # A resistor from a node to the same node carries no current between two nodes of the net: it is
                    # no wire resistance and no segment.
                    out["res_self_loops"] += 1
                    net_loops += 1
                    continue
                if len(values) == 3:
                    out["triplets"] += 1
                values = [v * r_scale for v in values] * (1 if len(values) == 3 else 3)
                net_segments += 1
                out["res_segments"] += 1
                out["res_total_ohm"] += values[1]
                # A real extraction without layer resistance writes values such as -5e-16: they count as 0 ohm.
                if min(values) <= -NEGATIVE_OHM:
                    out["res_negative_segments"] += 1
                    continue
                for corner, value in enumerate(values):
                    if abs(value) < ZERO_OHM:
                        out["res_zero_by_corner"][corner] += 1
                if max(abs(v) for v in values) < ZERO_OHM:
                    net_zero += 1
    if net is not None:
        out["cut"] = {"net": names.get(net, net), "line": net_line, "last_line": number}
    close(False)
    if out["r_unit"] is None:
        out["unit_errors"].append("no *R_UNIT line")
    if out["c_unit"] is None:
        out["unit_errors"].append("no *C_UNIT line")
    # A sum of numbers that are in range can leave the range.
    for key, what in (("res_total_ohm", "the sum of the resistance values"), ("cap_total_pf", "the sum of the capacitance values")):
        if not math.isfinite(out[key]):
            out[key] = None
            out["range_errors"].append(what)
    # The count of the corner with the most segments of 0 ohm: a file is checked for each corner.
    out["res_zero_segments"] = max(out["res_zero_by_corner"])
    out["res_zero_fraction"] = (out["res_zero_segments"] / out["res_segments"]) if out["res_segments"] else None
    return out


def check_spef(counts, max_zero_fraction=MAX_ZERO_FRACTION, max_unconnected_nets=MAX_UNCONNECTED_NETS):
    """The verdict of the resistance check: ("valid", None) or ("invalid", reason). max_unconnected_nets: the nets
    with two or more terminals and no resistance between two different nodes that the file can have (default 0)."""
    if counts["nets"] == 0:
        return "invalid", "the file has no net (*D_NET): nothing was extracted"
    if counts["cut"]:
        cut = counts["cut"]
        return "invalid", ("the file ends inside the net {} (the net starts in line {}, the file ends in line {}): the net has "
                           "no *END line. The file is not complete: a tool did not finish it, or a copy stopped. The counts "
                           "are of the part that is there ({} nets).").format(cut["net"], cut["line"], cut["last_line"], counts["nets"])
    if counts["nets_unclosed"]:
        return "invalid", ("{} of {} nets have no *END line (first: {}): the file is damaged or not complete, and its "
                           "segments cannot be counted for each net.").format(
                               counts["nets_unclosed"], counts["nets"], "; ".join(counts["unclosed_nets"][:2]))
    if counts["unit_errors"]:
        return "invalid", ("the units of the file are not supported: {}. The check knows OHM, KOHM and MOHM, and FF, PF and "
                           "NF. Without the unit, the resistance values cannot be checked.").format("; ".join(counts["unit_errors"]))
    if counts["res_bad_rows"]:
        return "invalid", ("{} rows of the *RES sections are not a resistance (first: {}). The file is damaged, or it has a "
                           "form that this check does not read; its segments cannot be counted.").format(
                               counts["res_bad_rows"], "; ".join(counts["bad_rows"][:2]))
    if counts["range_errors"]:
        return "invalid", ("{} is beyond the range of a number: the values of the file are not values of wires.").format(
            " and ".join(counts["range_errors"]).capitalize())
    if counts["cap_bad_nets"]:
        return "invalid", ("{} of {} nets have no capacitance value in their *D_NET line (first: {}). The file is damaged, "
                           "or it has a form that this check does not read; its capacitance cannot be summed.").format(
                               counts["cap_bad_nets"], counts["nets"], "; ".join(counts["bad_cap_nets"][:2]))
    loops = counts["res_self_loops"]
    if counts["res_segments"] == 0:
        return "invalid", ("{} nets and no resistance segment (*RES){}: the file has capacitance only. The wire delay of a "
                           "timing run with this file has no resistance.").format(counts["nets"], (
                               "; {} row{} of the *RES sections go{} from a node to the same node, which is no resistance "
                               "between two nodes").format(loops, "" if loops == 1 else "s", "es" if loops == 1 else "") if loops else "")
    if counts["nets_unconnected"] > max_unconnected_nets:
        return "invalid", ("{} of {} nets have two or more terminals and no resistance between two different nodes (first: {}; "
                           "the limit is {}): a timing run with this file takes the wires of these nets as ideal.").format(
                               counts["nets_unconnected"], counts["nets"], "; ".join(counts["unconnected_nets"][:2]), max_unconnected_nets)
    if counts["res_negative_segments"]:
        return "invalid", ("{} of {} resistance segments are negative: a wire resistance cannot be negative. The "
                           "extraction is wrong.").format(counts["res_negative_segments"], counts["res_segments"])
    by_corner = counts["res_zero_by_corner"]
    corners = [k for k in range(3)] if counts["triplets"] else [1]
    all_zero = [k for k in corners if by_corner[k] == counts["res_segments"]]
    if all_zero:
        where = "" if not counts["triplets"] or len(all_zero) == 3 else " in the {} corner{}".format(
            " and ".join(CORNERS[k] for k in all_zero), "" if len(all_zero) == 1 else "s")
        return "invalid", ("all {} resistance segments of {} nets are 0 ohm{} (below {:g} ohm; the sum of the typical values is "
                           "{:.3g} ohm): the extraction had no wire resistance. A timing run with this file is a run without "
                           "wire resistance.").format(counts["res_segments"], counts["nets_with_res"], where, ZERO_OHM, counts["res_total_ohm"])
    over = [k for k in corners if by_corner[k] / counts["res_segments"] > max_zero_fraction]
    if over:
        worst = max(over, key=lambda k: by_corner[k])
        where = " in the {} corner".format(CORNERS[worst]) if counts["triplets"] else ""
        return "invalid", ("{} of {} resistance segments are 0 ohm{} ({:.1f} %; the limit is {:.1f} %), and {} nets have "
                           "only such segments{} (first: {}): a part of the wires, for example some layers, has no "
                           "resistance.").format(
                               by_corner[worst], counts["res_segments"], where, 100 * by_corner[worst] / counts["res_segments"],
                               100 * max_zero_fraction, counts["nets_all_zero"], " in all corners" if counts["triplets"] else "",
                               ", ".join(counts["zero_nets"]) or "-")
    return "valid", None
