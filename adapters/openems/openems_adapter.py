#!/usr/bin/env python3
"""openEMS adapter for Simra Agent (contract simra.adapter/0).

Usage: openems_adapter.py <request.json>
       openems_adapter.py --solve <plan.json>     (internal: the solver child process)

Operation "simulate": a GDS cell, an openEMS stackup (XML) and lumped ports in; S-parameter columns out (one column
per excited port), and a Touchstone file when every port is excited in the run. The solver runs headless in a child
process (python3 with CSXCAD and openEMS); its output goes to work/openems_<k>.log.

Operation "merge": the column files of several "simulate" runs (one excited port each) in; one Touchstone file out.
The kernel runs one "simulate" job per port with "run N jobs and wait", then "merge" (simra em). Each column file has
the fingerprint of its model; "merge" refuses files with different fingerprints (runs of different layouts, stackups,
ports or meshes) and files without one.

Convergence: openEMS stops at the end criterion (the field energy falls by end_criteria_db) or at max_timesteps. A
run that stops at max_timesteps did not converge: its S-parameters can be wrong. The adapter reports it as failed
(end_criteria_reached 0, energy_end_db), never as passed, unless the caller sets allow_unconverged.

Method (see README.md): metals are conducting sheets at the bottom face (Zmin) of the layer, with the conductivity
and the thickness of the stackup; vias are solid conductors from the sheet of the metal below to the top of the via;
dielectrics are boxes over the whole domain; a lumped port is a z-directed current source with a resistance, from
the sheet of one layer (or the bottom of the domain, "bottom") to the sheet of another; the order "from", "to" is the
polarity of the port. Default boundaries: PML_8 on
the four sides and on the top, PEC at the bottom. First-order MUR boundaries do not absorb the quasi-static field of
an on-chip line: the energy stays at a plateau and the end criterion is never reached.

numpy and gdstk are needed for "simulate"; CSXCAD and openEMS for the solver. "merge" needs only the standard library.
"""

import cmath
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

CONTRACT = "simra.adapter/0"
COLUMNS_SCHEMA = "simra.openems_columns/0"
C0 = 299792458.0
DEFAULT_BOUNDARIES = ["PML_8", "PML_8", "PML_8", "PML_8", "PEC", "PML_8"]
TOOL = {"name": "simra-openems", "version": "0.1.0"}


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def display_path(path, root):
    rel = os.path.relpath(os.path.realpath(path), os.path.realpath(root))
    return path if rel.startswith("..") else rel


def file_entry(path, root, role=None):
    e = {"path": display_path(path, root), "sha256": sha256(path), "bytes": os.path.getsize(path)}
    if role:
        e["role"] = role
    return e


def resolve(path, root):
    path = os.path.expandvars(path)
    return path if os.path.isabs(path) else os.path.join(root, path)


def same_name_elsewhere(path, limit=5, max_dirs=5000):
    """A hint for a file that is not there: the files of the same name under the nearest directory of the path that
    exists. A kit that moved its files between two revisions gives this case: the path of the older revision names a
    file that is now in another directory. "" when there is none. The search stops after max_dirs directories."""
    name, top = os.path.basename(path), os.path.dirname(path)
    while top and not os.path.isdir(top) and os.path.dirname(top) != top:
        top = os.path.dirname(top)
    if not name or not os.path.isdir(top) or os.path.dirname(top) == top:
        return ""
    found, seen = [], 0
    for folder, dirs, names in os.walk(top):
        dirs.sort()
        seen += 1
        if name in names:
            found.append(os.path.join(folder, name))
        if seen >= max_dirs or len(found) >= limit:
            break
    if not found:
        return ""
    return ". A file of this name is at: %s (check that it is the file you mean)" % ", ".join(found)


def measured(value, unit=None):
    return {"value": value, "unit": unit, "status": "measured"}


def failed_m(unit=None, reason=None):
    m = {"value": None, "unit": unit, "status": "failed"}
    if reason:
        m["reason"] = reason
    return m


JSON_TYPES = {"string": (str,), "number": (int, float), "integer": (int,), "boolean": (bool,), "list": (list,), "object": (dict,)}
JSON_NAMES = {str: "a string", int: "a number", float: "a number", bool: "a boolean", list: "a list", dict: "an object"}


def input_error(inputs, types):
    """The message for the first input of the wrong JSON type, or None. types: {input name: "string" | "number" |
    "integer" | "boolean" | "list" | "object", or a tuple of these}. An input that is null or not in the table is
    not checked here. A request with such an input gets a failed response that names the input; it is the caller's
    error, not a fault of the adapter."""
    if not isinstance(inputs, dict):
        return "the request field 'inputs' must be an object, not {}".format(JSON_NAMES.get(type(inputs), "null"))
    for name in sorted(types):
        value = inputs.get(name)
        if value is None:
            continue
        kinds = (types[name],) if isinstance(types[name], str) else types[name]
        ok = any(isinstance(value, JSON_TYPES[k]) and (k == "boolean" or not isinstance(value, bool)) for k in kinds)
        if ok and isinstance(value, float) and not math.isfinite(value):
            ok = False
        if not ok:
            return "input '{}' must be {}, not {}".format(name, " or ".join(JSON_NAMES[JSON_TYPES[k][0]] if k != "integer" else "an integer" for k in kinds),
                                                         JSON_NAMES.get(type(value), "this value"))
    return None


# The JSON types of the inputs of simulate and merge. The operations check the values.
INPUT_TYPES = {"gds": "string", "stackup": "string", "cell": "string", "layers": "list", "ports": "list", "band_hz": "list",
               "points": "integer", "excite": "list", "boundaries": "list", "max_timesteps": "integer",
               "end_criteria_db": "number", "margin_um": "number", "mesh_scale": "number", "fine_um": "number",
               "max_cell_um": "number", "min_cell_um": "number", "dielectric_snap_um": "number", "merge_um": "number",
               "excite_f0_hz": "number", "excite_fc_hz": "number", "solve_timeout_s": "number", "max_cells": "integer",
               "via_fill": "object", "faces": "object", "slabs": "list", "cut": "object", "dry_run": "boolean",
               "allow_unconverged": "boolean", "allow_no_fingerprint": "boolean", "columns": "list"}

# The fields of a column file (schema simra.openems_columns/0) that merge reads, with their JSON types.
COLUMN_FIELDS = {"cell": "string", "ports": "list", "r_ohm": "list", "f_hz": "list", "boundaries": "list", "columns": "object",
                 "convergence": "object"}


def column_file_error(doc):
    """The message for a column file that merge cannot read, or None: a field of COLUMN_FIELDS that is missing or of
    the wrong type, a column without "re" and "im", or an excited port without its convergence record."""
    for name in sorted(COLUMN_FIELDS):
        if doc.get(name) is None:
            return "the field '%s' is missing" % name
        error = input_error(doc, {name: COLUMN_FIELDS[name]})
        if error:
            return error.replace("input '", "the field '", 1)
    for k, col in doc["columns"].items():
        if not (isinstance(col, dict) and isinstance(col.get("re"), list) and isinstance(col.get("im"), list)):
            return "the column of port %s has no lists 're' and 'im'" % k
        conv = doc["convergence"].get(k)
        if not (isinstance(conv, dict) and isinstance(conv.get("end_criteria_reached"), bool)):
            return "the column of port %s has no convergence record with 'end_criteria_reached'" % k
    return None


def failure(message, measurements=None, input_files=None, outputs=None):
    return {"contract": CONTRACT, "status": "failed", "tool": dict(TOOL), "input_files": input_files, "outputs": outputs or [],
            "measurements": measurements or {}, "diagnostics": [{"severity": "error", "message": message, "source": "adapter"}]}


# --------------------------------------------------------------------------------------------------------- stackup
def read_stackup(path):
    """The stackup of an openEMS XML file (schema 2.0): materials, dielectrics (bottom first, with z) and layers
    (absolute z in um, substrate bottom = 0)."""
    root = ET.parse(path).getroot()
    materials = {}
    for m in root.iter("Material"):
        materials[m.get("Name")] = {"type": m.get("Type"), "eps": float(m.get("Permittivity", "1")),
                                    "sigma": float(m.get("Conductivity", "0"))}
    diel = [(d.get("Name"), d.get("Material"), float(d.get("Thickness"))) for d in root.iter("Dielectric")]
    dielectrics, z = [], 0.0
    for name, mat, t in reversed(diel):
        dielectrics.append({"name": name, "material": mat, "zmin": z, "zmax": z + t})
        z += t
    sub = root.find(".//Substrate")
    offset = float(sub.get("Offset")) if sub is not None else 0.0
    layers = []
    for l in root.iter("Layer"):
        layers.append({"name": l.get("Name"), "type": l.get("Type"), "material": l.get("Material"), "gds": int(l.get("Layer")),
                       "zmin": float(l.get("Zmin")) + offset, "zmax": float(l.get("Zmax")) + offset})
    return {"materials": materials, "dielectrics": dielectrics, "layers": layers, "top": z}


def metal_layers(stackup):
    """Layers that are conductors in the model: type conductor or via with a material of type Conductor."""
    mats = stackup["materials"]
    return [l for l in stackup["layers"] if l["type"] in ("conductor", "via") and mats.get(l["material"], {}).get("type") == "Conductor"
            and l["zmin"] >= 0]


def sheet_z(layer, faces=None):
    """The z of the conducting sheet of a metal layer: its bottom face (Zmin) unless faces names it "top"."""
    return layer["zmax"] if (faces or {}).get(layer["name"], "bottom") == "top" else layer["zmin"]


def via_z(via, stackup, faces=None):
    """A via is a solid from the sheet of the nearest metal below to the sheet of the nearest metal above."""
    metals = [l for l in metal_layers(stackup) if l["type"] == "conductor"]
    below = [l for l in metals if l["zmax"] <= via["zmin"] + 1e-9]
    above = [l for l in metals if l["zmin"] >= via["zmax"] - 1e-9]
    z0 = sheet_z(max(below, key=lambda l: l["zmax"]), faces) if below else via["zmin"]
    z1 = sheet_z(min(above, key=lambda l: l["zmin"]), faces) if above else via["zmax"]
    return z0, z1


def port_z(ref, stackup, faces=None):
    if ref == "bottom":
        return 0.0
    for l in metal_layers(stackup):
        if l["name"] == ref and l["type"] == "conductor":
            return sheet_z(l, faces)
    return None


def face_z(ref, stackup):
    """z of [layer, "top" | "bottom"]: a layer of the stackup (metal or via) or a dielectric."""
    if not (isinstance(ref, list) and len(ref) == 2 and ref[1] in ("top", "bottom")):
        raise ValueError("a slab z must be [layer, \"top\" or \"bottom\"] (got %r)" % (ref,))
    for l in list(stackup["layers"]) + list(stackup["dielectrics"]):
        if l["name"] == ref[0]:
            return l["zmax"] if ref[1] == "top" else l["zmin"]
    raise ValueError("slab z: %s is not a layer or a dielectric of the stackup" % ref[0])


def span(v, what):
    """A number or [a, b] as (a, b)."""
    if isinstance(v, (int, float)):
        return float(v), float(v)
    if isinstance(v, list) and len(v) == 2 and all(isinstance(x, (int, float)) for x in v) and v[0] <= v[1]:
        return float(v[0]), float(v[1])
    raise ValueError("%s must be a number or [a, b] with a <= b (um)" % what)


# ------------------------------------------------------------------------------------------------------------ mesh
def smooth_lines(fixed, max_cell, ratio=1.4, min_cell=0.0, keep=()):
    """Mesh lines through every fixed line, no cell above max_cell. Between two fixed lines the cells start at the
    smallest neighbour gap of each end and grow by ratio toward the middle (a graded mesh). A fixed line nearer than
    min_cell to a line already kept is dropped (the geometry snaps to the nearest line), except the lines in keep."""
    fixed = sorted(set(round(x, 6) for x in fixed))
    if min_cell > 0 and fixed:
        must = set(round(x, 6) for x in keep)
        kept = [fixed[0]]
        for x in fixed[1:]:
            if x - kept[-1] >= min_cell:
                kept.append(x)
            elif x in must and kept[-1] not in must:
                kept[-1] = x
            elif x in must:
                kept.append(x)
        if fixed[-1] not in kept and kept[-1] not in must:
            kept[-1] = fixed[-1]
        fixed = kept
    if len(fixed) < 2:
        return fixed
    gaps = [b - a for a, b in zip(fixed, fixed[1:])]
    start = [min([max_cell] + gaps[max(0, i - 1):i + 1]) for i in range(len(fixed))]
    lines = [fixed[0]]
    for i, (a, b) in enumerate(zip(fixed, fixed[1:])):
        left, right, cl, cr = [a], [b], start[i], start[i + 1]
        while right[-1] - left[-1] > (cl + cr) * (1 + 1e-9):
            if cl <= cr:
                left.append(left[-1] + cl)
                cl = min(cl * ratio, max_cell)
            else:
                right.append(right[-1] - cr)
                cr = min(cr * ratio, max_cell)
        if right[-1] - left[-1] > max(cl, cr) * (1 + 1e-9):
            left.append((left[-1] + right[-1]) / 2)
        lines += left[1:] + right[::-1]
    return lines


def build_plan(inputs, stackup, polygons, sigma_scale=None):
    """The solver plan: materials, boxes, polygons, ports, mesh lines, excitation. polygons: {layer name: [[(x, y)...]]}
    in um; sigma_scale: {layer name: factor} for merged via arrays. Raises ValueError with the reason for a bad input."""
    sigma_scale = sigma_scale or {}
    faces = inputs.get("faces") or {}
    if not (isinstance(faces, dict) and all(v in ("top", "bottom") for v in faces.values())):
        raise ValueError("input 'faces' must be {layer: \"top\" or \"bottom\"}")
    ports = inputs.get("ports")
    if not isinstance(ports, list) or not ports:
        raise ValueError("input 'ports' is required: a list of {name, x, y, from, to, r_ohm} (um, layer names or 'bottom')")
    band = inputs.get("band_hz")
    if not (isinstance(band, list) and len(band) == 2 and 0 < band[0] < band[1]):
        raise ValueError("input 'band_hz' must be [f_lo, f_hi] with 0 < f_lo < f_hi")
    points = int(inputs.get("points", 101))
    excite = inputs.get("excite", list(range(1, len(ports) + 1)))
    if not (isinstance(excite, list) and excite and all(isinstance(k, int) and 1 <= k <= len(ports) for k in excite)):
        raise ValueError("input 'excite' must be a list of port numbers from 1 to %d" % len(ports))
    plan_ports = []
    for k, p in enumerate(ports, 1):
        z0, z1 = port_z(p.get("from"), stackup, faces), port_z(p.get("to"), stackup, faces)
        if z0 is None or z1 is None:
            raise ValueError("port %d: 'from' and 'to' must be conductor layers of the stackup or 'bottom' (got %r, %r)"
                             % (k, p.get("from"), p.get("to")))
        if abs(z1 - z0) < 1e-9:
            raise ValueError("port %d: 'from' and 'to' are at the same height" % k)
        (x0, x1), (y0, y1) = span(p.get("x"), "port %d: x" % k), span(p.get("y"), "port %d: y" % k)
        # z0 is the height of "from" and z1 the height of "to", in this order: the order is the polarity of the port
        plan_ports.append({"name": p.get("name", "p%d" % k), "x": [x0, x1], "y": [y0, y1],
                           "z0": z0, "z1": z1, "r_ohm": float(p.get("r_ohm", 50.0))})
    if not any(polygons.values()):
        raise ValueError("the cell has no polygons on the selected layers")
    xs = [pt[0] for polys in polygons.values() for poly in polys for pt in poly] + [x for p in plan_ports for x in p["x"]]
    ys = [pt[1] for polys in polygons.values() for poly in polys for pt in poly] + [y for p in plan_ports for y in p["y"]]
    margin = float(inputs.get("margin_um", 200.0))
    die = inputs.get("die")
    if die is not None:
        if not (isinstance(die, dict) and isinstance(die.get("size_um"), list) and len(die["size_um"]) == 2):
            raise ValueError("input 'die' must be {size_um: [w, h], center_um: [x, y] (default [0, 0])}")
        cx, cy = die.get("center_um", [0.0, 0.0])
        w, h = die["size_um"]
        die_box = [cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2]
        if min(xs) < die_box[0] or max(xs) > die_box[1] or min(ys) < die_box[2] or max(ys) > die_box[3]:
            raise ValueError("the layout or a port is outside the die")
    else:
        die_box = [min(xs), max(xs), min(ys), max(ys)]
    box = [die_box[0] - margin, die_box[1] + margin, die_box[2] - margin, die_box[3] + margin]
    diel_box = die_box if die is not None else box
    mats = stackup["materials"]
    eps_max = max(mats[d["material"]]["eps"] for d in stackup["dielectrics"])
    scale = float(inputs.get("mesh_scale", 1.0))
    fine = float(inputs.get("fine_um", 3.0)) * scale
    lam = C0 / band[1] * 1e6
    max_xy = min(float(inputs.get("max_cell_um", 25.0)), lam / math.sqrt(eps_max) / 15) * scale
    max_z = min(40.0, lam / 12) * scale
    min_xy = float(inputs.get("min_cell_um", 1.0)) * scale
    fx = [box[0], box[1]] + [x for p in plan_ports for x in p["x"]]
    fy = [box[2], box[3]] + [y for p in plan_ports for y in p["y"]]
    if die is not None:
        fx += die_box[:2]
        fy += die_box[2:]
    for polys in polygons.values():
        for poly in polys:
            for x, y in poly:
                fx += [x - fine, x, x + fine]
                fy += [y - fine, y, y + fine]
    used = set(polygons)
    layers = [l for l in metal_layers(stackup) if l["name"] in used]
    fz = [0.0, stackup["top"]]
    for l in layers:
        fz += [sheet_z(l, faces)] if l["type"] == "conductor" else list(via_z(l, stackup, faces))
    for p in plan_ports:
        fz += [p["z0"] + (p["z1"] - p["z0"]) * k / 3 for k in range(4)]
    slabs = []
    for n, sl in enumerate(inputs.get("slabs") or [], 1):
        if not isinstance(sl, dict) or "z" not in sl or "eps" not in sl:
            raise ValueError("slab %d: needs z [[layer, face], [layer, face]] and eps (a number or [in-plane, z])" % n)
        za, zb = face_z(sl["z"][0], stackup), face_z(sl["z"][1], stackup)
        eps = sl["eps"] if isinstance(sl["eps"], list) else [sl["eps"], sl["eps"]]
        sm = float(sl.get("sigma_m", 0.0))
        rects = sl.get("rects", "die")
        rects = [[diel_box[0], diel_box[2], diel_box[1], diel_box[3]]] if rects == "die" else rects
        if not (isinstance(rects, list) and all(isinstance(r, list) and len(r) == 4 for r in rects)):
            raise ValueError("slab %d: rects must be [[x0, y0, x1, y1], ...] or \"die\"" % n)
        slabs.append({"name": sl.get("name", "slab%d" % n), "eps": [eps[0], eps[0], eps[1]], "sigma_m": [sm, sm, 0.0],
                      "priority": int(sl.get("priority", 20)),
                      "boxes": [[r[0], r[1], min(za, zb), r[2], r[3], max(za, zb)] for r in rects]})
        fz += [za, zb]
        for r in rects:
            fx += [r[0], r[2]]
            fy += [r[1], r[3]]
    # a dielectric interface gets its own z line only when it is at least dielectric_snap_um from every other line: a
    # thin layer (for example a 0.4 um passivation) would set a small cell and a small time step for the whole run
    snap = float(inputs.get("dielectric_snap_um", 2.0))
    for d in stackup["dielectrics"]:
        if all(abs(d["zmax"] - z) >= snap for z in fz):
            fz.append(d["zmax"])
    boundaries = inputs.get("boundaries", DEFAULT_BOUNDARIES)
    if not (isinstance(boundaries, list) and len(boundaries) == 6):
        raise ValueError("input 'boundaries' must be 6 strings: x-, x+, y-, y+, z-, z+ (for example PML_8, MUR, PEC)")
    f_hi = band[1]
    plan = {
        "dielectrics": [{"name": d["name"], "eps": mats[d["material"]]["eps"], "sigma": mats[d["material"]]["sigma"],
                         "box": [diel_box[0], diel_box[2], d["zmin"], diel_box[1], diel_box[3], d["zmax"]]}
                        for d in stackup["dielectrics"] if not (die is not None and mats[d["material"]]["eps"] == 1.0
                                                                 and mats[d["material"]]["sigma"] == 0.0)],
        "metals": [], "slabs": slabs, "ports": plan_ports, "excite": excite, "boundaries": boundaries,
        "f_hz": [band[0] + (band[1] - band[0]) * k / (points - 1) for k in range(points)] if points > 1 else [band[1]],
        "f0_hz": float(inputs.get("excite_f0_hz", f_hi / 2)), "fc_hz": float(inputs.get("excite_fc_hz", f_hi / 2)),
        "end_criteria_db": float(inputs.get("end_criteria_db", -40.0)),
        "max_timesteps": int(inputs.get("max_timesteps", 200000)),
        "mesh": {"x": smooth_lines(fx, max_xy, min_cell=min_xy, keep=[x for p in plan_ports for x in p["x"]] + box[:2]),
                 "y": smooth_lines(fy, max_xy, min_cell=min_xy, keep=[y for p in plan_ports for y in p["y"]] + box[2:]),
                 "z": smooth_lines(fz, max_z)},
    }
    for l in layers:
        sigma = mats[l["material"]]["sigma"] * float(sigma_scale.get(l["name"], 1.0))
        if l["type"] == "conductor":
            plan["metals"].append({"name": l["name"], "kind": "sheet", "z": sheet_z(l, faces), "sigma": sigma,
                                   "thickness_um": l["zmax"] - l["zmin"], "polygons": polygons[l["name"]]})
        else:
            z0, z1 = via_z(l, stackup, faces)
            plan["metals"].append({"name": l["name"], "kind": "solid", "z0": z0, "z1": z1, "sigma": sigma,
                                   "polygons": polygons[l["name"]]})
    plan["cells"] = (len(plan["mesh"]["x"]) - 1) * (len(plan["mesh"]["y"]) - 1) * (len(plan["mesh"]["z"]) - 1)
    return plan


FINGERPRINT_KEYS = ("dielectrics", "metals", "slabs", "ports", "boundaries", "mesh", "f_hz", "f0_hz", "fc_hz", "end_criteria_db")


def model_fingerprint(plan):
    """sha256 of what makes two port runs columns of one S-matrix: the materials and their boxes, the metal polygons
    with their heights, the slabs, the ports, the boundaries, the mesh, the frequencies, the excitation pulse and the
    end criterion. Not in it: the excited port, max_timesteps and the paths of the run."""
    text = json.dumps({k: plan[k] for k in FINGERPRINT_KEYS}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()


def port_ends(port):
    """(start, stop) of a lumped port for the solver, in um: start at the height of "from", stop at the height of
    "to". The solver takes the port voltage from start to stop, so the order sets the sign of the port voltage."""
    return [port["x"][0], port["y"][0], port["z0"]], [port["x"][1], port["y"][1], port["z1"]]


def check_cut(cut):
    """The input cut: {layer name: [GDS datatype, ...]}; raises ValueError."""
    if cut is None:
        return None
    if not (isinstance(cut, dict) and all(isinstance(v, list) and v and all(isinstance(d, int) and not isinstance(d, bool)
                                                                           and d >= 0 for d in v) for v in cut.values())):
        raise ValueError("input 'cut' must be {layer name: [GDS datatype, ...]}, for example {\"Metal1\": [24]}")
    return cut


def read_polygons(gds, cell_name, stackup, layer_names, merge_um=None, cut=None):
    import gdstk
    lib = gdstk.read_gds(gds)
    tops = lib.top_level()
    if cell_name:
        cells = [c for c in lib.cells if c.name == cell_name]
        if not cells:
            raise ValueError("cell %s is not in the GDS" % cell_name)
        cell = cells[0]
    elif len(tops) == 1:
        cell = tops[0]
    else:
        raise ValueError("the GDS has %d top cells; give input 'cell'" % len(tops))
    um = lib.unit / 1e-6
    out, scale = {}, {}
    merge_um = merge_um or {}
    cut = cut or {}
    for l in metal_layers(stackup):
        if layer_names is not None and l["name"] not in layer_names:
            continue
        polys = cell.get_polygons(layer=l["gds"], datatype=0)
        holes = [h for dt in cut.get(l["name"], []) for h in cell.get_polygons(layer=l["gds"], datatype=int(dt))]
        if polys and holes:
            # drawn openings on another datatype (for example the slits of a wide metal): the metal is drawing - cut
            polys = gdstk.boolean(polys, holes, "not")
        if polys and l["name"] in merge_um:
            # a via array becomes blocks: grow each via by half the merge distance, unite, shrink back; the
            # conductivity of the blocks is scaled by the via area over the block area
            d = float(merge_um[l["name"]]) / um
            area = sum(p.area() for p in polys)
            grown = gdstk.offset(polys, d / 2, join="miter", use_union=True)
            polys = gdstk.offset(grown, -d / 2, join="miter", use_union=True)
            merged = sum(p.area() for p in polys)
            scale[l["name"]] = area / merged if merged > 0 else 1.0
        if polys:
            out[l["name"]] = [[(float(x) * um, float(y) * um) for x, y in p.points] for p in polys]
    return cell.name, out, scale


# --------------------------------------------------------------------------------------------------------- logs
ENERGY = re.compile(r"Timestep:\s*(\d+).*Energy:\s*~?\s*([0-9.eE+-]+)\s*\(\s*(-?)\s*([0-9.]+)\s*dB\)")
ENDED = re.compile(r"end-criteria of\s*-?[0-9.]+\s*dB reached after\s*(\d+)\s*timesteps\s*\(\s*(-?)\s*([0-9.]+)\s*dB\)")
MAXTS = "Max. number of timesteps was reached"
TIMEFOR = re.compile(r"Time for (\d+) iterations with ([0-9.]+) cells\s*:\s*([0-9.]+) sec")


def read_log(text, end_criteria_db):
    """Convergence of one openEMS run from its log: {timesteps, cells, energy_end_db, energy_timestep,
    end_criteria_reached, solve_s}. energy_timestep is the timestep that energy_end_db belongs to.

    A solver that reached the criterion says so in one line, "end-criteria of -40dB reached after N timesteps (E dB)":
    E is the energy at the last timestep, and this line decides. The progress lines come at intervals of wall time, so
    the last one can be far before the end. A log without the line (an older openEMS, or a run that did not reach the
    criterion) gives the energy of the last progress line with the timestep of that line; such a run counts as
    converged only when it did not stop at max_timesteps and this energy is not far above the criterion."""
    out = {"timesteps": None, "cells": None, "energy_end_db": None, "energy_timestep": None, "end_criteria_reached": False,
           "solve_s": None}
    last = None
    for m in ENERGY.finditer(text):
        last = m
    if last:
        out["timesteps"] = out["energy_timestep"] = int(last.group(1))
        out["energy_end_db"] = float(last.group(3) + last.group(4))
    t = None
    for m in TIMEFOR.finditer(text):
        t = m
    if t:
        out["timesteps"], out["cells"], out["solve_s"] = int(t.group(1)), int(float(t.group(2))), float(t.group(3))
    ended = None
    for m in ENDED.finditer(text):
        ended = m
    if ended:
        out["energy_timestep"], out["energy_end_db"] = int(ended.group(1)), float(ended.group(2) + ended.group(3))
        if not t:
            out["timesteps"] = out["energy_timestep"]
        out["end_criteria_reached"] = MAXTS not in text
        return out
    out["end_criteria_reached"] = bool(t) and MAXTS not in text
    if out["end_criteria_reached"] and out["energy_end_db"] is not None and out["energy_end_db"] > end_criteria_db + 3:
        # no statement of the solver, and the last progress line is far above the criterion: not shown as converged
        out["end_criteria_reached"] = False
    return out


SOLVER_VERSION = re.compile(r"openEMS\s+\S+\s+--\s+version\s+(\S+)")
CSXCAD_VERSION = re.compile(r"CSXCAD\s+--\s+Version:\s+(\S+)")


def solver_versions(text):
    """{"openems": version, "csxcad": version} from the banner of an openEMS log. None: the log does not give it."""
    a, b = SOLVER_VERSION.search(text), CSXCAD_VERSION.search(text)
    return {"openems": a.group(1) if a else None, "csxcad": b.group(1) if b else None}


def run_solver(cmd, log, timeout):
    """Run the solver child process with its output in the file log. Returns (exit code, or None after a timeout; the
    command record of the contract: argv, exit_code, runtime_s)."""
    t0 = time.time()
    with open(log, "w") as fh:
        try:
            rc = subprocess.run(cmd, stdout=fh, stderr=subprocess.STDOUT, timeout=timeout).returncode
        except subprocess.TimeoutExpired:
            rc = None
    return rc, {"argv": list(cmd), "exit_code": rc, "runtime_s": round(time.time() - t0, 3)}


def energy_text(c):
    """"energy E dB after N timesteps", or with the timestep of E when E is of a progress line before the end."""
    if c.get("energy_timestep") in (None, c.get("timesteps")):
        return "energy %s dB after %s timesteps" % (c.get("energy_end_db"), c.get("timesteps"))
    return "energy %s dB at timestep %s (the last progress line of the log, not the final energy), %s timesteps" % (
        c.get("energy_end_db"), c["energy_timestep"], c.get("timesteps"))


# ---------------------------------------------------------------------------------------------------- Touchstone
def s_matrix(columns, n):
    """S[f][i][j] from {j (1-based excited port): {"re": [[port i][f]], "im": ...}}."""
    nf = len(next(iter(columns.values()))["re"][0])
    s = [[[0j] * n for _ in range(n)] for _ in range(nf)]
    for j in range(1, n + 1):
        col = columns[str(j)] if str(j) in columns else columns[j]
        for i in range(n):
            for k in range(nf):
                s[k][i][j - 1] = complex(col["re"][i][k], col["im"][i][k])
    return s


def write_touchstone(path, f_hz, s, z0, comment_lines):
    n = len(s[0])
    with open(path, "w") as fh:
        for c in comment_lines:
            fh.write("! %s\n" % c)
        fh.write("# Hz S RI R %g\n" % z0)
        for k, f in enumerate(f_hz):
            if n == 2:
                order = [(0, 0), (1, 0), (0, 1), (1, 1)]
                fh.write("%.9e %s\n" % (f, " ".join("%.9e %.9e" % (s[k][i][j].real, s[k][i][j].imag) for i, j in order)))
            else:
                for i in range(n):
                    vals = ["%.9e %.9e" % (s[k][i][j].real, s[k][i][j].imag) for j in range(n)]
                    for c in range(0, n, 4):
                        lead = "%.9e " % f if (i == 0 and c == 0) else "  "
                        fh.write(lead + " ".join(vals[c:c + 4]) + "\n")


def column_measurements(conv, allow):
    m = {}
    for k, c in sorted(conv.items(), key=lambda kv: int(kv[0])):
        m["end_criteria_reached_p%s" % k] = measured(1 if c["end_criteria_reached"] else 0)
        for name, unit in (("energy_end_db", "dB"), ("timesteps", None), ("cells", None), ("solve_s", "s")):
            v = c.get(name)
            m["%s_p%s" % (name, k)] = measured(v, unit) if v is not None else failed_m(unit, "not in the openEMS log")
        if c.get("energy_end_db") is not None and c.get("energy_timestep") is not None:
            # the timestep of the energy value: the last timestep, or an earlier one when the log has no final energy
            m["energy_end_db_p%s" % k]["at"] = {"timestep": c["energy_timestep"]}
    return m


# ------------------------------------------------------------------------------------------------------- simulate
def simulate(request):
    root, work = request["root"], request["work_dir"]
    inputs = request.get("inputs") or {}
    os.makedirs(work, exist_ok=True)
    for key in ("gds", "stackup"):
        if not isinstance(inputs.get(key), str):
            return failure("input '%s' is required (relative to the design root; $PDK_ROOT is expanded)" % key)
    gds, xml = resolve(inputs["gds"], root), resolve(inputs["stackup"], root)
    for p in (gds, xml):
        if not os.path.isfile(p):
            # the list of input files is not complete: it has the file that exists, and the diagnostic names the other
            found = [file_entry(q, root, role) for q, role in ((gds, "gds"), (xml, "stackup")) if os.path.isfile(q)]
            return failure("file not found: %s%s" % (p, same_name_elsewhere(p)), input_files={"files": found, "complete": False})
    files = {"files": [file_entry(gds, root, "gds"), file_entry(xml, root, "stackup")], "complete": True}
    try:
        import numpy  # noqa: F401
        import gdstk
        TOOL["gdstk"] = gdstk.__version__
    except ImportError as e:
        return failure("numpy and gdstk are required: %s" % e, input_files=files)
    try:
        stackup = read_stackup(xml)
        cell, polygons, sigma_scale = read_polygons(gds, inputs.get("cell"), stackup, inputs.get("layers"),
                                                    inputs.get("merge_um"), check_cut(inputs.get("cut")))
        fill = inputs.get("via_fill")
        if fill is not None:
            if not (isinstance(fill, dict) and all(isinstance(v, (int, float)) and not isinstance(v, bool) and 0 < v <= 1
                                                   for v in fill.values())):
                raise ValueError("input 'via_fill' must be {via layer: factor in (0, 1]}")
            sigma_scale.update({k: float(v) for k, v in fill.items()})
        plan = build_plan(inputs, stackup, polygons, sigma_scale)
        check_deembed(inputs.get("deembed"), len(plan["ports"]))
    except (ValueError, KeyError, ET.ParseError) as e:
        return failure(str(e), input_files=files)
    max_cells = int(inputs.get("max_cells", 5_000_000))
    if plan["cells"] > max_cells:
        return failure("the mesh has %d cells, more than max_cells %d; raise mesh_scale or max_cells" % (plan["cells"], max_cells),
                       input_files=files)
    allow = bool(inputs.get("allow_unconverged", False))
    outputs, diagnostics, conv, columns, commands = [], [], {}, {}, []
    # The solver and its version come from the banner of the solver log. Without a solver run they are not known.
    tool = dict(TOOL, openems=None, csxcad=None)
    plan_path = os.path.join(work, "plan.json")
    if inputs.get("dry_run"):
        with open(plan_path, "w") as fh:
            json.dump(plan, fh)
        m = {"mesh_cells": measured(plan["cells"])}
        for a in "xyz":
            m["mesh_lines_%s" % a] = measured(len(plan["mesh"][a]))
            m["min_cell_%s_um" % a] = measured(round(min(b - c for c, b in zip(plan["mesh"][a], plan["mesh"][a][1:])), 4), "um")
        for name, f in sorted(sigma_scale.items()):
            m["via_fill_%s" % name] = measured(round(f, 6))
        return {"contract": CONTRACT, "status": "completed", "tool": tool, "input_files": files,
                "outputs": [file_entry(plan_path, root, "plan")], "measurements": m, "diagnostics": [],
                "report": ["dry run: cell %s, %d cells %s, no solver run" % (cell, plan["cells"], [len(plan["mesh"][a]) for a in "xyz"])]}
    timeout = float(inputs.get("solve_timeout_s", 3000))
    t_start = time.time()
    for k in plan["excite"]:
        sim_dir = os.path.join(work, "sim_p%d" % k)
        one = dict(plan, excite=k, sim_dir=sim_dir, out=os.path.join(work, "col_p%d.json" % k))
        with open(plan_path, "w") as fh:
            json.dump(one, fh)
        log = os.path.join(work, "openems_p%d.log" % k)
        cmd = [sys.executable, os.path.abspath(__file__), "--solve", plan_path]
        rc, command = run_solver(cmd, log, timeout)
        commands.append(command)
        outputs.append(file_entry(log, root, "log"))
        with open(log, errors="replace") as fh:
            text = fh.read()
        tool.update({name: v for name, v in solver_versions(text).items() if v})
        conv[str(k)] = read_log(text, plan["end_criteria_db"])
        if rc != 0 or not os.path.isfile(one["out"]):
            why = "timeout after %g s" % timeout if rc is None else "exit code %s" % rc
            tail = "; ".join(l.strip() for l in text.strip().splitlines()[-3:])
            diagnostics.append({"severity": "error", "source": "openems", "message": "port %d: the solver failed (%s): %s" % (k, why, tail)})
            continue
        with open(one["out"]) as fh:
            columns[str(k)] = json.load(fh)
        os.remove(one["out"])
        c = conv[str(k)]
        if not c["end_criteria_reached"]:
            diagnostics.append({"severity": "warning" if allow else "error", "source": "openems",
                                "message": "port %d: the end criterion %g dB was not reached (%s); the "
                                           "S-parameters can be wrong. Check the boundaries (MUR does not absorb the static field; "
                                           "use PML_8) and max_timesteps" % (k, plan["end_criteria_db"], energy_text(c))})
        elif c["energy_timestep"] != c["timesteps"]:
            diagnostics.append({"severity": "info", "source": "openems", "message": (
                "port %d: the log has no final energy; energy_end_db_p%d is the last progress line, timestep %s of %s"
                % (k, k, c["energy_timestep"], c["timesteps"]))})
    n = len(plan["ports"])
    doc = {"schema": COLUMNS_SCHEMA, "cell": cell, "ports": [p["name"] for p in plan["ports"]],
           "r_ohm": [p["r_ohm"] for p in plan["ports"]], "f_hz": plan["f_hz"], "columns": columns, "convergence": conv,
           "cells": plan["cells"], "boundaries": plan["boundaries"], "end_criteria_db": plan["end_criteria_db"],
           "model": {"sha256": model_fingerprint(plan), "gds_sha256": files["files"][0]["sha256"],
                     "stackup_sha256": files["files"][1]["sha256"]}, "tool": tool}
    col_path = os.path.join(work, "columns.json")
    with open(col_path, "w") as fh:
        json.dump(doc, fh)
    outputs.append(file_entry(col_path, root, "sparameter_columns"))
    outputs.append(file_entry(plan_path, root, "plan"))
    measurements = column_measurements(conv, allow)
    measurements["mesh_cells"] = measured(plan["cells"])
    for name, f in sorted(sigma_scale.items()):
        measurements["via_fill_%s" % name] = measured(round(f, 6))
    measurements["runtime_s"] = measured(round(time.time() - t_start, 2), "s")
    errors = any(d["severity"] == "error" for d in diagnostics)
    if len(columns) == n and not errors:
        ts = write_from_columns(doc, work, cell, inputs.get("deembed"))
        outputs.append(file_entry(ts, root, "touchstone"))
    elif len(columns) == n:
        diagnostics.append({"severity": "info", "source": "adapter", "message": "no Touchstone file: a run did not converge"})
    return {"contract": CONTRACT, "status": "failed" if errors else "completed", "tool": tool, "input_files": files,
            "outputs": outputs, "measurements": measurements, "diagnostics": diagnostics, "commands": commands,
            "report": ["openEMS: cell %s, %d ports, excited %s, %d cells" % (cell, n, ",".join(str(k) for k in plan["excite"]), plan["cells"])]
            + ["port %s: %s, %s, %s s" % (k, "converged" if c["end_criteria_reached"] else "NOT converged", energy_text(c),
                                        c["solve_s"]) for k, c in conv.items()]}


def check_deembed(deembed, n):
    """Validate the input deembed: a list of {port, length_um, eps_eff, loss_db_per_mm (default 0)}. Returns the list
    of (port index from 0, length um, eps_eff, loss dB/mm) or raises ValueError."""
    if deembed is None:
        return []
    if not isinstance(deembed, list):
        raise ValueError("input 'deembed' must be a list of {port, length_um, eps_eff, loss_db_per_mm}")
    out, seen = [], set()
    for d in deembed:
        k = d.get("port") if isinstance(d, dict) else None
        if not (isinstance(k, int) and 1 <= k <= n) or k in seen:
            raise ValueError("deembed: port must be a port number from 1 to %d, once each (got %r)" % (n, k))
        seen.add(k)
        length, eps, loss = d.get("length_um"), d.get("eps_eff"), d.get("loss_db_per_mm", 0.0)
        if not isinstance(length, (int, float)) or not isinstance(eps, (int, float)) or eps < 1 or not isinstance(loss, (int, float)) or loss < 0:
            raise ValueError("deembed port %d: length_um (a number), eps_eff (>= 1) and loss_db_per_mm (>= 0) are needed" % k)
        out.append((k - 1, float(length), float(eps), float(loss)))
    return out


def shift_reference(s, f_hz, shifts):
    """Move the reference plane of each port by a length of uniform line: S'_ij = S_ij exp(gamma (l_i + l_j)), with
    gamma = alpha + j beta, beta = 2 pi f sqrt(eps_eff) / c, alpha from loss_db_per_mm (frequency independent).
    A positive length moves the plane into the structure (it removes a line of that length); a negative one adds it.
    s: [f][i][j] complex; shifts: from check_deembed."""
    n = len(s[0])
    g = []
    for k, f in enumerate(f_hz):
        row = [0j] * n
        for i, length, eps, loss in shifts:
            l_m = length * 1e-6
            alpha = loss / 8.685889638 * 1e3
            beta = 2 * math.pi * f * math.sqrt(eps) / C0
            row[i] = complex(alpha, beta) * l_m
        g.append(row)
    return [[[s[k][i][j] * cmath.exp(g[k][i] + g[k][j]) for j in range(n)] for i in range(n)] for k in range(len(f_hz))]


def write_from_columns(doc, work, cell, deembed=None):
    n = len(doc["ports"])
    r = set(doc["r_ohm"])
    if len(r) != 1:
        raise ValueError("the ports have different r_ohm; Touchstone needs one reference impedance")
    shifts = check_deembed(deembed, n)
    s = s_matrix(doc["columns"], n)
    comments = ["simra openems adapter, cell %s, ports %s" % (cell, " ".join(doc["ports"])),
                "boundaries %s, %d cells, end criterion %g dB" % (" ".join(doc["boundaries"]), doc["cells"], doc["end_criteria_db"])]
    if shifts:
        s = shift_reference(s, doc["f_hz"], shifts)
        comments.append("reference planes moved: " + ", ".join("port %d by %g um (eps_eff %g, %g dB/mm)" % (i + 1, l, e, a)
                                                             for i, l, e, a in shifts))
    path = os.path.join(work, "%s.s%dp" % (re.sub(r"[^A-Za-z0-9_.-]", "_", cell), n))
    write_touchstone(path, doc["f_hz"], s, r.pop(), comments)
    return path


# ---------------------------------------------------------------------------------------------------------- merge
def same_model(paths, docs, allow_no_fingerprint, diagnostics):
    """None when the column files are runs of one model, or the reason why they are not (or cannot be shown to be).
    Each file has the fingerprint of its model (model_fingerprint). Equal port names, frequencies and boundaries do
    not show it: two layouts can share them. A file without a fingerprint (from an adapter before this check) is
    refused, or with allow_no_fingerprint accepted with a warning; the number of mesh cells must then be equal."""
    def fingerprint(d):
        m = d.get("model")
        return m.get("sha256") if isinstance(m, dict) and isinstance(m.get("sha256"), str) else None
    without = [p for p, d in zip(paths, docs) if fingerprint(d) is None]
    if without:
        if not allow_no_fingerprint:
            return ("%s has no model fingerprint (it is from an adapter version before this check), so the files cannot be "
                    "shown to be runs of the same layout, stackup, ports and mesh. Run simulate again, or set "
                    "allow_no_fingerprint when you know that they are" % ", ".join(without))
        for d in docs[1:]:
            if d.get("cells") != docs[0].get("cells"):
                return "the column files differ in cells (the number of mesh cells): they are not runs of the same model"
        diagnostics.append({"severity": "warning", "source": "adapter", "message": (
            "%s has no model fingerprint: that the files are runs of the same layout, stackup, ports and mesh is not checked "
            "(allow_no_fingerprint)" % ", ".join(without))})
        return None
    for p, d in zip(paths[1:], docs[1:]):
        if fingerprint(d) != fingerprint(docs[0]):
            a, b = docs[0]["model"], d["model"]
            names = (("gds_sha256", "the GDS file"), ("stackup_sha256", "the stackup file"))
            what = [name for key, name in names if a.get(key) != b.get(key)]
            if what:
                why = " and ".join(what) + (" differs" if len(what) == 1 else " differ")
            elif all(a.get(key) for key, _ in names):
                why = "the GDS file and the stackup file are the same, so the ports, the layers, the mesh or a setting differ"
            else:
                why = "the model fingerprints differ"
            return ("%s and %s are not runs of the same model: %s. The columns of one S-matrix come from runs that differ only "
                    "in the excited port (and max_timesteps)" % (paths[0], p, why))
    return None


def merge(request):
    root, work = request["root"], request["work_dir"]
    inputs = request.get("inputs") or {}
    os.makedirs(work, exist_ok=True)
    paths = inputs.get("columns")
    if not (isinstance(paths, list) and paths):
        return failure("input 'columns' is required: the columns.json files of the simulate runs (relative to the design root)")
    docs, files = [], []
    for p in paths:
        full = resolve(p, root)
        if not os.path.isfile(full):
            return failure("file not found: %s" % p, input_files={"files": files, "complete": False})
        files.append(file_entry(full, root, "sparameter_columns"))
        try:
            with open(full) as fh:
                d = json.load(fh)
        except ValueError as e:
            return failure("%s is not a JSON file: %s" % (p, e), input_files={"files": files, "complete": True})
        if not isinstance(d, dict) or d.get("schema") != COLUMNS_SCHEMA:
            return failure("%s is not a %s file" % (p, COLUMNS_SCHEMA), input_files={"files": files, "complete": True})
        error = column_file_error(d)
        if error:
            return failure("%s is not a complete %s file: %s" % (p, COLUMNS_SCHEMA, error), input_files={"files": files, "complete": True})
        docs.append(d)
    files = {"files": files, "complete": True}
    first = docs[0]
    for d in docs[1:]:
        for key in ("ports", "r_ohm", "f_hz", "cell", "boundaries"):
            if d[key] != first[key]:
                return failure("the column files differ in %s" % key, input_files=files)
    diagnostics = []
    error = same_model(paths, docs, bool(inputs.get("allow_no_fingerprint", False)), diagnostics)
    if error:
        return failure(error, input_files=files)
    n = len(first["ports"])
    columns, conv = {}, {}
    for d in docs:
        for k, col in d["columns"].items():
            if k in columns:
                return failure("port %s is excited in more than one file" % k, input_files=files)
            columns[k] = col
            conv[k] = d["convergence"][k]
    missing = [str(k) for k in range(1, n + 1) if str(k) not in columns]
    measurements = column_measurements(conv, False)
    if missing:
        return failure("no column for port(s) %s" % ", ".join(missing), measurements, files)
    bad = [k for k, c in conv.items() if not c["end_criteria_reached"]]
    allow = bool(inputs.get("allow_unconverged", False))
    if bad:
        message = "the run of port(s) %s did not reach the end criterion" % ", ".join(sorted(bad))
        diagnostics.append({"severity": "warning" if allow else "error", "source": "adapter", "message": message})
        if not allow:
            return dict(failure(message, measurements, files))
    doc = dict(first, columns=columns, convergence=conv)
    try:
        ts = write_from_columns(doc, work, first["cell"], inputs.get("deembed"))
    except ValueError as e:
        return failure(str(e), measurements, files)
    # merge runs no solver: the solver version is the one of the column files (None for files that do not give it)
    tool = dict(TOOL)
    for name in ("openems", "csxcad"):
        versions = sorted({str((d.get("tool") or {}).get(name)) for d in docs})
        tool[name] = (docs[0].get("tool") or {}).get(name) if len(versions) == 1 else None
        if len(versions) > 1:
            diagnostics.append({"severity": "warning", "source": "adapter", "message": (
                "the column files come from different %s versions: %s" % (name, ", ".join(versions)))})
    return {"contract": CONTRACT, "status": "completed", "tool": tool, "input_files": files,
            "outputs": [file_entry(ts, root, "touchstone")], "measurements": measurements, "diagnostics": diagnostics,
            "report": ["merged %d columns of cell %s into %s" % (n, first["cell"], os.path.basename(ts))]}


def requested_measurements(operation, inputs):
    """[(name, unit)]: the measurements of simulate that the request fixes by name, from its ports and "excite". A run
    that fails before the solver gives them reports each one as failed with the reason. [] when the request does not
    fix the names: no list of ports, or merge (its ports are in the column files)."""
    ports = inputs.get("ports")
    if operation != "simulate" or not (isinstance(ports, list) and ports):
        return []
    if inputs.get("dry_run"):
        return [("mesh_cells", None)] + [("mesh_lines_%s" % a, None) for a in "xyz"] + [("min_cell_%s_um" % a, "um") for a in "xyz"]
    excite = inputs.get("excite", list(range(1, len(ports) + 1)))
    if not (isinstance(excite, list) and all(isinstance(k, int) and not isinstance(k, bool) for k in excite)):
        return []
    names = []
    for k in excite:
        names += [("end_criteria_reached_p%d" % k, None), ("energy_end_db_p%d" % k, "dB"), ("timesteps_p%d" % k, None),
                  ("cells_p%d" % k, None), ("solve_s_p%d" % k, "s")]
    return names + [("mesh_cells", None), ("runtime_s", "s")]


def add_requested(response, operation, inputs):
    """A failed response without measurements gets the requested ones: value null, the unit, failed, the reason."""
    if response.get("status") != "failed" or response.get("measurements"):
        return response
    errors = [d["message"] for d in response.get("diagnostics") or [] if d.get("severity") == "error"]
    reason = "not run: " + (errors[0] if errors else "the run failed before the solver gave a value")
    response["measurements"] = {name: failed_m(unit, reason) for name, unit in requested_measurements(operation, inputs)}
    return response


# ---------------------------------------------------------------------------------------------------------- solver
def solve(plan_path):
    """Child process: build the openEMS model of one excitation, run it, write the S-parameter column."""
    import numpy as np
    from CSXCAD import ContinuousStructure
    from openEMS import openEMS
    with open(plan_path) as fh:
        plan = json.load(fh)
    exc = plan["excite"]
    fdtd = openEMS(NrTS=plan["max_timesteps"], EndCriteria=10 ** (plan["end_criteria_db"] / 10))
    fdtd.SetGaussExcite(plan["f0_hz"], plan["fc_hz"])
    fdtd.SetBoundaryCond(plan["boundaries"])
    csx = ContinuousStructure()
    fdtd.SetCSX(csx)
    grid = csx.GetGrid()
    grid.SetDeltaUnit(1e-6)
    for d in plan["dielectrics"]:
        b = d["box"]
        csx.AddMaterial(d["name"], epsilon=d["eps"], kappa=d["sigma"]).AddBox(b[:3], b[3:], priority=10)
    for m in plan["metals"]:
        if m["kind"] == "sheet":
            prop = csx.AddConductingSheet(m["name"], conductivity=m["sigma"], thickness=m["thickness_um"] * 1e-6)
            for poly in m["polygons"]:
                p = np.array(poly)
                prop.AddPolygon([p[:, 0], p[:, 1]], "z", m["z"], priority=100)
        else:
            prop = csx.AddMaterial(m["name"], kappa=m["sigma"])
            for poly in m["polygons"]:
                p = np.array(poly)
                prop.AddLinPoly([p[:, 0], p[:, 1]], "z", m["z0"], m["z1"] - m["z0"], priority=110)
    for sl in plan.get("slabs", []):
        prop = csx.AddMaterial(sl["name"])
        prop.SetIsotropy(False)
        prop.SetMaterialProperty(epsilon=sl["eps"], sigma=sl["sigma_m"])
        for b in sl["boxes"]:
            prop.AddBox(b[:3], b[3:], priority=sl["priority"])
    ports = []
    for k, p in enumerate(plan["ports"], 1):
        start, stop = port_ends(p)
        ports.append(fdtd.AddLumpedPort(k, p["r_ohm"], start, stop, "z", excite=1 if k == exc else 0, priority=150))
    for axis in "xyz":
        grid.SetLines(axis, plan["mesh"][axis])
    try:
        threads = len(os.sched_getaffinity(0))
    except AttributeError:
        threads = os.cpu_count() or 1
    print("simra: mesh %s, %d threads" % ([len(plan["mesh"][a]) for a in "xyz"], threads), flush=True)
    fdtd.Run(plan["sim_dir"], cleanup=True, numThreads=threads, verbose=1)
    f = np.array(plan["f_hz"])
    for p in ports:
        p.CalcPort(plan["sim_dir"], f, ref_impedance=p.R)
    inc = ports[exc - 1].uf_inc
    s = [p.uf_ref / inc for p in ports]
    with open(plan["out"], "w") as fh:
        json.dump({"re": [list(map(float, np.real(x))) for x in s], "im": [list(map(float, np.imag(x))) for x in s]}, fh)
    return 0


def main(argv):
    if len(argv) == 3 and argv[1] == "--solve":
        return solve(argv[2])
    if len(argv) != 2:
        sys.stderr.write("usage: openems_adapter.py <request.json>\n")
        return 2
    with open(argv[1]) as f:
        request = json.load(f)
    if request.get("contract") != CONTRACT:
        sys.stderr.write("unsupported contract: {}\n".format(request.get("contract")))
        return 2
    operation = {"simulate": simulate, "merge": merge}.get(request.get("operation"))
    inputs = request.get("inputs") or {}
    error = input_error(inputs, INPUT_TYPES)
    try:
        response = failure(error) if error else operation(request) if operation else failure(
            "unknown operation: {}".format(request.get("operation")))
    except ValueError as e:
        response = failure(str(e))
    response = add_requested(response, request.get("operation"), inputs if isinstance(inputs, dict) else {})
    tmp = request["response_path"] + ".tmp"
    with open(tmp, "w") as f:
        json.dump(response, f, indent=2)
        f.write("\n")
    os.rename(tmp, request["response_path"])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
