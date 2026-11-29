"""Operation "device_limits" of the ngspice adapter: the operating limits of each device, at DC and (optional) the peak
of a transient.

Inputs: deck, libs, params, temp_c (as simulate); technology (optional pack name; default the pack of $PDK);
tran (optional {step_s, stop_s, start_s, dc}: also the peak over a transient of the circuit of the deck; with dc "mean"
the "dc" values are the time means over whole periods inside the transient window [start_s, stop_s] (from the first
to the last rising crossing of the device's own vbe or vgs through its mean) instead of the operating point of the
deck: for an oscillator, whose deck has no bias at t = 0, and whose cycle means are the DC values); extra_limits (optional
list of limits of the same form as the pack; each needs a source or an assumption); peak_overrides (optional list of
{id, limit, assumption, description}: a pack or extra limit gets another value at the peak only, for example a peak
V_CE above the DC limit in an oscillator core; each needs an assumption).

The pack (ngspice.limits.<pdk>) gives the device classes and the limits:
  classes: {<class>: {kind: "hbt" | "mos", letter, models (regex on the model name, lower case)}}
  limits:  [{id, class, quantity, op ("<=" or ">="), limit, models (optional regex), source | assumption, description}]
Quantities: hbt: vbe, vbc, vce (vbe - vbc), vcb (-vbc), veb (-vbe), ic, ib, ic_per_emitter (ic / Nx; Nx from the X
line of the netlist). mos: vgs, vds (magnitudes), id_per_finger (|ids| / nf).

Method: run 1 is "op" and "listing e" (full instance names and models; hashed, work/ngspice.log). Run 2 prints
@<device>[<quantity>] at the operating point and, with tran, the maximum and minimum of the voltages over the
transient (from start_s). Transient currents are not checked: the instance currents of the VBIC model include the
charge currents of the junctions (registry ngspice-sg13g2-vbic-transient-currents).

Output work/limits.json (role "device_limits"): {schema, technology, devices: [{device, class, model, nx, dc: {q: v},
peak: {q: [min, max]}}], limits: [{id, class, quantity, op, limit, source, assumption, at: "dc" | "peak", value,
device, status ("pass", "fail", "not_measured" or "not_applicable"), reason}]}. Measurements: limit.<id>.<dc|peak>
(the worst value) and devices_<class>.

A device without a value. A limit row is the worst value over each device of its class. When a device has no value
for the quantity (for example ic_per_emitter of an HBT whose Nx is an expression such as {n}, which the adapter does
not evaluate), the worst value is not known: the row is "not_measured" with value and device null, and the reason
names the devices. When a device that has a value is outside the limit, the row is "fail" with that value. The
measurement limit.<id>.<dc|peak> is "measured" only when each device has a value; else it is "failed" with value null
and the reason. A limit without a device of its class is "not_applicable" (measurement "missing").
"""

import json
import os
import re

import ngspice_adapter as na
from monte_carlo import inline_deck

LIMITS_SCHEMA = "simra.device_limits/0"
LISTING = re.compile(r"^\s*\d+\s*:\s*([qmn]\.\S+)\s+(.*)$", re.IGNORECASE)
PRINTED = re.compile(r"^\s*(?:(maximum|minimum)\()?(@[^\s\)]+)\)?\s*=\s*(" + na.NUMBER + r")\s*$", re.IGNORECASE)
BASE = {"hbt": ["vbe", "vbc", "ic", "ib"], "mos": ["vgs", "vds", "ids", "nf"]}
PEAK = {"hbt": ["vbe", "vbc"], "mos": ["vgs", "vds"]}
QUANTITIES = {"hbt": ["vbe", "vbc", "vce", "vcb", "veb", "ic", "ib", "ic_per_emitter"], "mos": ["vgs", "vds", "id_per_finger"]}
UNITS = {"ic": "A", "ib": "A", "ic_per_emitter": "A", "id_per_finger": "A"}


def listing_devices(lines, classes):
    """[{device, class, kind, model}] of the "listing e" lines whose model matches a class."""
    out, seen = [], set()
    for line in lines:
        m = LISTING.match(line)
        if not m:
            continue
        name, rest = m.group(1).lower(), m.group(2).split()
        model = next((w for w in rest if ":" in w and "=" not in w), None)
        if model is None:
            model = next((rest[i - 1] for i, w in enumerate(rest) if "=" in w and i > 0), rest[-1] if rest else "")
        model = model.split(":")[-1].lower()
        for cname, c in classes.items():
            if name[0] == c["letter"].lower() and re.search(c["models"], model) and name not in seen:
                seen.add(name)
                out.append({"device": name, "class": cname, "kind": c["kind"], "model": model})
    return out


def subckt_tree(lines):
    """({subckt name: [x lines]}, [top x lines]) of a netlist without continuations; x line = (name, words, params)."""
    subckts, top, current = {}, [], None
    for raw in lines:
        line = raw.split(";")[0].strip()
        low = line.lower()
        if low.startswith(".subckt"):
            current = low.split()[1]
            subckts[current] = []
            continue
        if low.startswith(".ends"):
            current = None
            continue
        if not low.startswith("x"):
            continue
        words = line.split()
        params = {}
        for w in words:
            if "=" in w:
                k, v = w.split("=", 1)
                params[k.lower()] = v
        positional = [w.lower() for w in words if "=" not in w]
        (subckts[current] if current else top).append((positional[0], positional[-1], params))
    return subckts, top


def nx_map(lines, hbt_cells):
    """{instance path (x names joined by "."): Nx or None} of each HBT subcircuit instance in the hierarchy."""
    subckts, top = subckt_tree(lines)
    out = {}

    def walk(items, prefix, depth):
        for name, cell, params in items:
            path = prefix + name
            if cell in hbt_cells:
                v = params.get("nx", "1")
                n = na.spice_number(v) if not v.startswith("{") else None
                out[path] = int(round(n)) if n and n > 0 else None
            elif cell in subckts and depth < 50:
                walk(subckts[cell], path + ".", depth + 1)
    walk(top, "", 0)
    return out


def device_path(device):
    """The X path of a device: "q.xa.xq1.qnpn13g2" -> "xa.xq1"."""
    parts = device.split(".")
    return ".".join(parts[1:-1])


def control_text(devices, tran):
    mean = bool(tran and tran.get("dc") == "mean")
    lines = [".control"]
    if not mean:
        lines.append("op")
        for d in devices:
            for q in BASE[d["kind"]]:
                lines.append("print @{}[{}]".format(d["device"], q))
    if tran:
        vecs = ["@{}[{}]".format(d["device"], q) for d in devices for q in PEAK[d["kind"]]]
        means = ["@{}[{}]".format(d["device"], q) for d in devices for q in BASE[d["kind"]]] if mean else []
        saved = list(dict.fromkeys(vecs + means))
        for i in range(0, len(saved), 20):
            lines.append("save " + " ".join(saved[i:i + 20]))
        # a fixed step (tmax = step) so that the mean of the points is the time mean
        lines.append("tran {0} {1} {2} {0}".format(tran["step_s"], tran["stop_s"], tran.get("start_s", 0)))
        for v in vecs:
            lines.append("print maximum({0}) minimum({0})".format(v))
        if means:
            lines.append("wrdata means.dat " + " ".join(means))
    lines += [".endc", ".end"]
    return "\n".join(lines) + "\n"


def read_columns(path, n):
    """wrdata 't v1 t v2 ...' -> (t, [v1..vn])."""
    t, cols = [], [[] for _ in range(n)]
    with open(path) as fh:
        for line in fh:
            f = line.split()
            if len(f) < 2 * n:
                continue
            try:
                row = [float(x) for x in f]
            except ValueError:
                continue
            t.append(row[0])
            for i in range(n):
                cols[i].append(row[2 * i + 1])
    return t, cols


def whole_period_means(t, cols, ref):
    """Time means of the columns over whole periods: from the first to the last rising crossing of column `ref`
    through its own mean. Over whole periods the mean of a junction charging current is zero, so the mean terminal
    current is the conduction current. Returns (means, periods) or (plain means, 0) when ref has fewer than 2 crossings
    (a device without signal: its values are constant)."""
    def tmean(a, b):
        out = []
        for c in cols:
            acc, k = 0.0, 0
            for i in range(1, len(t)):
                lo, hi = max(t[i - 1], a), min(t[i], b)
                if hi <= lo:
                    continue
                f0 = c[i - 1] + (c[i] - c[i - 1]) * (lo - t[i - 1]) / (t[i] - t[i - 1])
                f1 = c[i - 1] + (c[i] - c[i - 1]) * (hi - t[i - 1]) / (t[i] - t[i - 1])
                acc += 0.5 * (f0 + f1) * (hi - lo)
            out.append(acc / (b - a))
        return out
    y = cols[ref]
    m = sum(y) / len(y)
    z = [t[i - 1] + (m - y[i - 1]) * (t[i] - t[i - 1]) / (y[i] - y[i - 1]) for i in range(1, len(t)) if y[i - 1] < m <= y[i]]
    span = (max(y) - min(y)) if y else 0.0
    if len(z) < 2 or span <= 1e-6 * max(1.0, abs(m)):
        return tmean(t[0], t[-1]), 0
    return tmean(z[0], z[-1]), len(z) - 1


def derived(kind, base, nx):
    """The quantities of a device from its printed values."""
    g = base.get
    if kind == "hbt":
        vbe, vbc, ic, ib = g("vbe"), g("vbc"), g("ic"), g("ib")
        return {"vbe": vbe, "vbc": vbc, "vce": None if None in (vbe, vbc) else vbe - vbc,
                "vcb": None if vbc is None else -vbc, "veb": None if vbe is None else -vbe, "ic": ic, "ib": ib,
                "ic_per_emitter": None if ic is None or not nx else ic / nx}
    vgs, vds, ids, nf = g("vgs"), g("vds"), g("ids"), g("nf")
    return {"vgs": None if vgs is None else abs(vgs), "vds": None if vds is None else abs(vds),
            "id_per_finger": None if ids is None or not nf else abs(ids) / nf}


def peak_values(kind, mm):
    """{quantity: [min, max]} from {base: [min, max]} of the transient."""
    out = {}
    if kind == "hbt":
        vbe, vbc = mm.get("vbe"), mm.get("vbc")
        if vbe:
            out["vbe"] = vbe
            out["veb"] = [-vbe[1], -vbe[0]]
        if vbc:
            out["vbc"] = vbc
            out["vcb"] = [-vbc[1], -vbc[0]]
        if vbe and vbc:
            # vce = vbe - vbc at the same time point is not available from the extremes; the bound is conservative.
            out["vce"] = [vbe[0] - vbc[1], vbe[1] - vbc[0]]
    else:
        for q in ("vgs", "vds"):
            if mm.get(q):
                lo, hi = mm[q]
                out[q] = [0.0 if lo <= 0 <= hi else min(abs(lo), abs(hi)), max(abs(lo), abs(hi))]
    return out


def check_limits(limits, devices, at):
    """Rows of each limit over the devices: the worst value."""
    rows = []
    for lim in limits:
        cands = [d for d in devices if d["class"] == lim["class"] and (not lim.get("models") or re.search(lim["models"], d["model"]))]
        row = {k: lim.get(k) for k in ("id", "class", "quantity", "op", "limit", "source", "assumption", "description")}
        row.update({"at": at, "value": None, "device": None, "status": "not_measured", "reason": None})
        if not cands:
            row["status"], row["reason"] = "not_applicable", "no device of class {}".format(lim["class"])
            rows.append(row)
            continue
        worst, missing = None, []
        for d in cands:
            if at == "dc":
                v = d["dc"].get(lim["quantity"])
            else:
                pair = d.get("peak", {}).get(lim["quantity"])
                v = None if pair is None else (pair[1] if lim["op"] == "<=" else pair[0])
            if v is None:
                missing.append(d["device"])
                continue
            if worst is None or (v > worst[0] if lim["op"] == "<=" else v < worst[0]):
                worst = (v, d["device"])
        if missing:
            row["reason"] = "no value for {} of {} devices ({})".format(lim["quantity"], len(missing), ", ".join(missing[:5]))
        if worst is not None:
            ok = worst[0] <= lim["limit"] if lim["op"] == "<=" else worst[0] >= lim["limit"]
            if not missing:
                row["value"], row["device"] = worst
                row["status"] = "pass" if ok else "fail"
            elif not ok:
                # A device with a value is outside the limit: the limit fails, whatever the other devices have.
                row["value"], row["device"] = worst
                row["status"] = "fail"
                row["reason"] += "; the value is of the worst device that has one"
            else:
                # The worst device can be one without a value: no value and no device for the row.
                row["reason"] += "; the devices with a value are inside the limit (worst {:.6g}, {})".format(*worst)
        rows.append(row)
    return rows


def limit_measurement(row):
    """The response measurement of a limit row: the worst value, only when each device of the class has a value."""
    unit = UNITS.get(row["quantity"], "V")
    if row["status"] in ("pass", "fail") and not row["reason"]:
        return {"value": row["value"], "unit": unit, "status": "measured"}
    return {"value": None, "unit": unit, "status": "missing" if row["status"] == "not_applicable" else "failed",
            "reason": row["reason"]}


def check_limit_entries(limits, classes):
    for lim in limits:
        if not isinstance(lim, dict) or not isinstance(lim.get("class"), str) or lim["class"] not in classes:
            return "limit {}: class must be one of {}".format(lim.get("id") if isinstance(lim, dict) else lim, ", ".join(classes))
        kind = classes[lim["class"]]["kind"]
        if lim.get("quantity") not in QUANTITIES[kind]:
            return "limit {}: quantity must be one of {}".format(lim.get("id"), ", ".join(QUANTITIES[kind]))
        if lim.get("op") not in ("<=", ">=") or isinstance(lim.get("limit"), bool) or not isinstance(lim.get("limit"), (int, float)):
            return "limit {}: op must be <= or >= and limit a number".format(lim.get("id"))
        if not isinstance(lim.get("id"), str) or not lim["id"] or not (lim.get("source") or lim.get("assumption")):
            return "limit {}: an id (a string) and a source or an assumption are required".format(lim.get("id"))
        if lim.get("models") is not None:
            try:
                re.compile(lim["models"])
            except (TypeError, re.error):
                return "limit {}: models must be a regular expression".format(lim["id"])
    return None


def device_limits(request):
    root, work = request["root"], request["work_dir"]
    inputs = request.get("inputs") or {}
    tool = {"name": "ngspice", "version": na.ngspice_version(), "pdk": na.pdk_facts()}
    deck_path, libs, error = na.deck_and_libs(root, inputs)
    if error:
        return na.failure(tool, error, None, na.found_inputs(root, inputs))
    settings, error = na.condition_lines(inputs)
    if error:
        return na.failure(tool, error)
    pdk = os.environ.get("PDK")
    pack_path, pack, error = na.find_technology(inputs.get("technology"), pdk, section="limits")
    if error:
        return na.failure(tool, error)
    facts = pack["ngspice"]["limits"].get(pdk)
    if facts is None:
        return na.failure(tool, "technology pack {} has no ngspice.limits.{}".format(pack["name"], pdk))
    tool["technology"] = pack["name"]
    classes = facts["classes"]
    extra = inputs.get("extra_limits")
    if not isinstance(extra, (list, type(None))):
        return na.failure(tool, "input 'extra_limits' must be a list of limits {id, class, quantity, op, limit, source | assumption}")
    limits = list(facts["limits"]) + list(extra or [])
    error = check_limit_entries(limits, classes)
    if error:
        return na.failure(tool, error)
    tran = inputs.get("tran")
    if tran is not None:
        try:
            tran = {k: float(tran[k]) for k in ("step_s", "stop_s")} | {"start_s": float(tran.get("start_s", 0))}
        except (KeyError, TypeError, ValueError):
            return na.failure(tool, "input 'tran' must be {step_s, stop_s, start_s (optional)} in seconds")
        if not 0 < tran["step_s"] < tran["stop_s"] or not 0 <= tran["start_s"] < tran["stop_s"]:
            return na.failure(tool, "input 'tran': 0 < step_s < stop_s and 0 <= start_s < stop_s")
        dc_mode = inputs["tran"].get("dc", "op")
        if dc_mode not in ("op", "mean"):
            return na.failure(tool, "input 'tran.dc' is 'op' (the default) or 'mean'")
        tran["dc"] = dc_mode
    overrides = inputs.get("peak_overrides") or []
    if not isinstance(overrides, list):
        return na.failure(tool, "input 'peak_overrides' must be a list of {id, limit, assumption}")
    ids = {lim["id"] for lim in limits}
    for o in overrides:
        if not (isinstance(o, dict) and isinstance(o.get("id"), str) and o["id"] in ids and isinstance(o.get("limit"), (int, float))
                and not isinstance(o["limit"], bool) and isinstance(o.get("assumption"), str) and o["assumption"]):
            return na.failure(tool, "each peak_overrides entry needs id (a limit of the pack or extra_limits), limit (a number) and assumption")
    if overrides and not tran:
        return na.failure(tool, "peak_overrides needs tran (the peak values come from the transient)")

    circuit = na.circuit_lines(deck_path)
    head = ["* simra ngspice adapter: device limits for experiment {}".format(request.get("experiment"))]
    head += ['.lib "{}"{}'.format(p, " " + s if s else "") for p, s in libs]
    with open(os.path.join(work, "list.cir"), "w") as f:
        f.write("\n".join(head + circuit + settings) + "\n.control\nop\nlisting e\n.endc\n.end\n")
    response = na.run(request, tool, "list.cir", deck_path, libs, None, [(pack_path, "technology")])
    with open(os.path.join(work, "ngspice.log"), errors="replace") as f:
        devices = listing_devices(f.read().splitlines(), classes)
    if response["status"] != "completed" or not devices:
        response["status"] = "failed"
        response["diagnostics"].insert(0, {"severity": "error", "source": "work/ngspice.log", "message":
                                           "no operating point, or no device of the classes {} in 'listing e'".format(", ".join(classes))})
        return response

    with open(os.path.join(work, "values.cir"), "w") as f:
        f.write("\n".join(head + circuit + settings) + "\n" + control_text(devices, tran))
    import subprocess
    env = dict(os.environ, NGSPICE_INPUT_DIR=os.path.realpath(root))
    with open(os.path.join(work, "values.log"), "w") as log:
        code = subprocess.call(["ngspice", "-b", "values.cir"], cwd=work, env=env, stdout=log, stderr=subprocess.STDOUT)
    base, mm = {}, {}
    with open(os.path.join(work, "values.log"), errors="replace") as f:
        for line in f:
            m = PRINTED.match(line)
            if not m:
                continue
            vec = m.group(2).lower()
            dev, q = vec[1:].split("[")[0], vec.split("[")[1].rstrip("]")
            if m.group(1):
                mm.setdefault(dev, {}).setdefault(q, [None, None])[0 if m.group(1).lower() == "minimum" else 1] = float(m.group(3))
            else:
                base.setdefault(dev, {})[q] = float(m.group(3))
    if tran and tran.get("dc") == "mean":
        means = [(d["device"], q) for d in devices for q in BASE[d["kind"]]]
        data = os.path.join(work, "means.dat")
        if os.path.isfile(data):
            t, cols = read_columns(data, len(means))
            for d in devices:
                idx = [i for i, (dev, _) in enumerate(means) if dev == d["device"]]
                sub = [cols[i] for i in idx]
                ref = [means[i][1] for i in idx].index(PEAK[d["kind"]][0])
                vals, periods = whole_period_means(t, sub, ref)
                for i, v in zip(idx, vals):
                    base.setdefault(d["device"], {})[means[i][1]] = v
                d["mean_periods"] = periods
            os.remove(data)
    hbt_cells = {c.lower() for c in facts.get("hbt_cells", [])}
    nx = nx_map(inline_deck(deck_path, root), hbt_cells)
    for d in devices:
        d["nx"] = nx.get(device_path(d["device"])) if d["kind"] == "hbt" else None
        d["dc"] = derived(d["kind"], base.get(d["device"], {}), d["nx"])
        if tran:
            d["peak"] = peak_values(d["kind"], {q: v for q, v in mm.get(d["device"], {}).items() if None not in v})
    over = {o["id"]: o for o in overrides}
    peak_limits = [dict(lim, limit=over[lim["id"]]["limit"], source=None, assumption=over[lim["id"]]["assumption"],
                        description=over[lim["id"]].get("description") or "peak limit replaced by an assumption")
                   if lim.get("id") in over else lim for lim in limits]
    rows = check_limits(limits, devices, "dc") + (check_limits(peak_limits, devices, "peak") if tran else [])
    if tran:
        rows = [r for r in rows if not (r["at"] == "peak" and r["quantity"] not in ("vbe", "vbc", "vce", "vcb", "veb", "vgs", "vds"))]
    if code != 0:
        response["status"] = "failed"
        response["diagnostics"].insert(0, {"severity": "error", "source": "work/values.log", "message": "the value run exited with code {}".format(code)})
    path = os.path.join(work, "limits.json")
    with open(path, "w") as f:
        json.dump({"schema": LIMITS_SCHEMA, "technology": pack["name"], "tran": tran, "devices": devices, "limits": rows}, f, indent=1)
        f.write("\n")
    response["outputs"].append({"path": na.display_path(path, root), "sha256": na.sha256(path), "bytes": os.path.getsize(path), "role": "device_limits"})
    m = {}
    for r in rows:
        m["limit.{}.{}".format(r["id"], r["at"])] = limit_measurement(r)
    for c in classes:
        m["devices_" + c] = {"value": sum(1 for d in devices if d["class"] == c), "unit": None, "status": "measured"}
    response["measurements"] = m
    for r in rows:
        if r["status"] == "fail":
            response["diagnostics"].append({"severity": "warning", "source": "work/limits.json", "message":
                                            "{} {} {} {} {}: {} has {:.4g}".format(r["id"], r["at"], r["quantity"], r["op"], r["limit"], r["device"], r["value"])})
    return response
