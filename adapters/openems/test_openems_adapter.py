#!/usr/bin/env python3
"""Unit tests of the openEMS adapter that need no openEMS and no gdstk: stackup, plan, mesh, log, Touchstone, merge.
The real solver run is the container test (test/openems-container.test.mjs)."""

import cmath
import json
import math
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import openems_adapter as oa  # noqa: E402

FIX = os.path.join(HERE, "fixtures")
LINE = {"M1": [[(0, -60), (300, -60), (300, 60), (0, 60)]], "M2": [[(0, -9), (300, -9), (300, 9), (0, 9)]]}
PORTS = [{"name": "in", "x": 0, "y": 0, "from": "M1", "to": "M2"}, {"name": "out", "x": 300, "y": 0, "from": "M1", "to": "M2"}]


def stackup():
    return oa.read_stackup(os.path.join(FIX, "stackup-small.xml"))


class Stackup(unittest.TestCase):
    def test_dielectrics_bottom_first_and_layer_offset(self):
        st = stackup()
        self.assertEqual([d["name"] for d in st["dielectrics"]], ["Si", "Ox", "AIR"])
        self.assertEqual((st["dielectrics"][1]["zmin"], st["dielectrics"][1]["zmax"]), (50.0, 60.0))
        self.assertEqual(st["top"], 160.0)
        m2 = [l for l in st["layers"] if l["name"] == "M2"][0]
        self.assertEqual((m2["zmin"], m2["zmax"], m2["gds"]), (56.0, 58.0, 134))

    def test_metal_layers_skip_dielectric_material(self):
        self.assertEqual([l["name"] for l in oa.metal_layers(stackup())], ["M1", "M2", "V1"])

    def test_via_from_sheet_below_to_its_top(self):
        st = stackup()
        v1 = [l for l in st["layers"] if l["name"] == "V1"][0]
        self.assertEqual(oa.via_z(v1, st), (51.0, 56.0))

    def test_port_heights(self):
        st = stackup()
        self.assertEqual(oa.port_z("M1", st), 51.0)
        self.assertEqual(oa.port_z("bottom", st), 0.0)
        self.assertIsNone(oa.port_z("V1", st))


class Mesh(unittest.TestCase):
    def test_fixed_lines_kept_and_max_cell(self):
        lines = oa.smooth_lines([0, 10, 11, 50], 5)
        for x in (0, 10, 11, 50):
            self.assertIn(x, lines)
        cells = [b - a for a, b in zip(lines, lines[1:])]
        self.assertLessEqual(max(cells), 5 + 1e-9)
        self.assertGreater(min(cells), 0)

    def test_graded_growth_in_a_long_gap(self):
        lines = oa.smooth_lines([0, 1, 100], 20, ratio=1.4)
        cells = [b - a for a, b in zip(lines, lines[1:])]
        growth = max(max(b / a, a / b) for a, b in zip(cells, cells[1:]))
        self.assertLess(growth, 2.0)
        self.assertLess(len(lines), 40)


class Plan(unittest.TestCase):
    def plan(self, **kw):
        inputs = dict({"band_hz": [1e9, 60e9], "points": 60, "ports": PORTS}, **kw)
        return oa.build_plan(inputs, stackup(), LINE)

    def test_plan_ports_metals_band(self):
        p = self.plan()
        self.assertEqual([(q["z0"], q["z1"]) for q in p["ports"]], [(51.0, 56.0), (51.0, 56.0)])
        self.assertEqual(p["excite"], [1, 2])
        self.assertEqual(len(p["f_hz"]), 60)
        self.assertEqual(p["boundaries"], oa.DEFAULT_BOUNDARIES)
        self.assertEqual({m["name"]: m["kind"] for m in p["metals"]}, {"M1": "sheet", "M2": "sheet"})
        for z in (0.0, 51.0, 56.0, 160.0):
            self.assertIn(z, p["mesh"]["z"])
        self.assertEqual(p["cells"], (len(p["mesh"]["x"]) - 1) * (len(p["mesh"]["y"]) - 1) * (len(p["mesh"]["z"]) - 1))

    def test_a_port_keeps_the_direction_from_to(self):
        # Port 2 from M2 down to M1: the solver gets the ends in this order (start at 56, stop at 51). A port with
        # its ends in the other order has the other polarity: the transmission to it changes its sign.
        forward = self.plan()
        reversed_ = self.plan(ports=[PORTS[0], dict(PORTS[1], **{"from": "M2", "to": "M1"})])
        self.assertEqual([(q["z0"], q["z1"]) for q in reversed_["ports"]], [(51.0, 56.0), (56.0, 51.0)])
        self.assertEqual(oa.port_ends(reversed_["ports"][1]), ([300.0, 0.0, 56.0], [300.0, 0.0, 51.0]))
        # Control: the forward port, and the same geometry and mesh for both directions.
        self.assertEqual(oa.port_ends(forward["ports"][1]), ([300.0, 0.0, 51.0], [300.0, 0.0, 56.0]))
        self.assertEqual(reversed_["mesh"], forward["mesh"])
        self.assertEqual(reversed_["cells"], forward["cells"])
        # The two are not columns of one S-matrix.
        self.assertNotEqual(oa.model_fingerprint(reversed_), oa.model_fingerprint(forward))

    def test_bad_inputs_are_refused_with_the_reason(self):
        for kw, text in (({"ports": []}, "ports"), ({"band_hz": [5e9, 1e9]}, "band_hz"), ({"excite": [3]}, "excite"),
                         ({"ports": [dict(PORTS[0], to="V1")]}, "conductor layers"), ({"ports": [dict(PORTS[0], to="M1")]}, "same height"),
                         ({"boundaries": ["PML_8"]}, "boundaries")):
            with self.assertRaises(ValueError) as e:
                self.plan(**kw)
            self.assertIn(text, str(e.exception))


class Log(unittest.TestCase):
    def read(self, name):
        with open(os.path.join(FIX, name)) as fh:
            return oa.read_log(fh.read(), -40)

    def test_pml_run_reaches_the_end_criterion(self):
        c = self.read("log-pml-converged.log")
        self.assertTrue(c["end_criteria_reached"])
        self.assertEqual((c["timesteps"], c["cells"]), (17010, 67473))
        self.assertAlmostEqual(c["energy_end_db"], -41.96)

    def test_mur_run_stops_at_max_timesteps(self):
        c = self.read("log-mur-maxts.log")
        self.assertFalse(c["end_criteria_reached"])
        self.assertEqual(c["timesteps"], 200000)
        self.assertAlmostEqual(c["energy_end_db"], -13.49)

    def test_the_final_energy_is_the_end_line_of_the_solver(self):
        # fixtures/log-end-line.log: the solver says "end-criteria of -40dB reached after 13572 timesteps (-40.59dB)".
        # The one progress line before it is of timestep 8178, with -14.39 dB.
        c = self.read("log-end-line.log")
        self.assertTrue(c["end_criteria_reached"])
        self.assertEqual((c["timesteps"], c["energy_timestep"], c["cells"]), (13572, 13572, 74412))
        self.assertAlmostEqual(c["energy_end_db"], -40.59)
        m = oa.column_measurements({"1": c}, False)
        self.assertEqual((m["end_criteria_reached_p1"]["value"], m["energy_end_db_p1"]["value"]), (1, -40.59))
        self.assertEqual(m["energy_end_db_p1"]["at"], {"timestep": 13572})
        self.assertEqual(oa.energy_text(c), "energy -40.59 dB after 13572 timesteps")
        # The same log without the end line (an openEMS that does not print it): the energy is of the progress line,
        # with the timestep of that line, and a value so far above the criterion is not shown as converged.
        with open(os.path.join(FIX, "log-end-line.log")) as fh:
            text = "".join(line for line in fh if "end-criteria" not in line)
        c = oa.read_log(text, -40)
        self.assertFalse(c["end_criteria_reached"])
        self.assertEqual((c["timesteps"], c["energy_timestep"], c["energy_end_db"]), (13572, 8178, -14.39))
        self.assertEqual(oa.column_measurements({"1": c}, False)["energy_end_db_p1"]["at"], {"timestep": 8178})
        self.assertIn("at timestep 8178 (the last progress line of the log, not the final energy), 13572 timesteps", oa.energy_text(c))
        # Controls: a log whose last progress line is the last timestep, and a column file of an earlier adapter
        # (no energy_timestep) stays readable.
        c = self.read("log-pml-converged.log")
        self.assertEqual((c["end_criteria_reached"], c["timesteps"], c["energy_timestep"]), (True, 17010, 17010))
        old = {"end_criteria_reached": True, "energy_end_db": -41.0, "timesteps": 17000, "cells": 1000, "solve_s": 2.0}
        m = oa.column_measurements({"1": old}, False)
        self.assertEqual(m["energy_end_db_p1"], {"value": -41.0, "unit": "dB", "status": "measured"})
        self.assertEqual(oa.energy_text(old), "energy -41.0 dB after 17000 timesteps")

    def test_the_end_line_does_not_hide_the_timestep_limit(self):
        c = self.read("log-mur-maxts.log")
        self.assertEqual((c["end_criteria_reached"], c["energy_timestep"], c["timesteps"]), (False, 197190, 200000))
        self.assertIn("at timestep 197190", oa.energy_text(c))

    def test_cut_log_is_not_converged(self):
        self.assertFalse(oa.read_log("[@ 4s] Timestep: 2835 || Energy: ~7.13e-23 (- 0.00dB)\n", -40)["end_criteria_reached"])


LINE600 = {"M1": [[(0, -60), (600, -60), (600, 60), (0, 60)]], "M2": [[(0, -9), (600, -9), (600, 9), (0, 9)]]}


def line_plan(polygons=LINE, **kw):
    """The plan of the two-port line on the small stackup: the model of the column files of these tests."""
    return oa.build_plan(dict({"band_hz": [1e9, 2e9], "points": 2, "ports": PORTS}, **kw), stackup(), polygons)


def columns_doc(excited, converged=True, plan=None):
    """A column file as simulate writes it. plan: the plan of the run (default the 300 um line); None in the field
    "model" stands for a file of an adapter before the fingerprint."""
    f = [1e9, 2e9]
    s = {1: [[0.1, 0.11], [0.9, 0.89]], 2: [[0.9, 0.89], [0.2, 0.21]]}
    cols = {str(k): {"re": s[k], "im": [[0.0, 0.01], [0.0, -0.01]]} for k in excited}
    conv = {str(k): {"end_criteria_reached": converged, "energy_end_db": -41.0 if converged else -13.0, "timesteps": 17000,
                     "cells": 1000, "solve_s": 2.0} for k in excited}
    return {"schema": oa.COLUMNS_SCHEMA, "cell": "line", "ports": ["in", "out"], "r_ohm": [50.0, 50.0], "f_hz": f,
            "columns": cols, "convergence": conv, "cells": 1000, "boundaries": oa.DEFAULT_BOUNDARIES, "end_criteria_db": -40.0,
            "model": {"sha256": oa.model_fingerprint(plan or line_plan())}}


class Merge(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="simra-oems-")
        self.work = os.path.join(self.root, "work")

    def tearDown(self):
        shutil.rmtree(self.root)

    def run_merge(self, docs, **inputs):
        paths = []
        for i, d in enumerate(docs):
            p = os.path.join(self.root, "c%d.json" % i)
            with open(p, "w") as fh:
                json.dump(d, fh)
            paths.append("c%d.json" % i)
        return oa.merge({"root": self.root, "work_dir": self.work, "inputs": dict({"columns": paths}, **inputs)})

    def test_two_columns_make_a_touchstone_in_2_port_order(self):
        r = self.run_merge([columns_doc([1]), columns_doc([2])])
        self.assertEqual(r["status"], "completed", r["diagnostics"])
        ts = [o for o in r["outputs"] if o["role"] == "touchstone"][0]
        self.assertEqual(ts["path"], "work/line.s2p")
        with open(os.path.join(self.root, ts["path"])) as fh:
            rows = [l.split() for l in fh if not l.startswith(("!", "#"))]
        # S11 S21 S12 S22 at 1 GHz
        self.assertEqual([float(x) for x in rows[0][1::2]], [0.1, 0.9, 0.9, 0.2])
        self.assertEqual(r["measurements"]["end_criteria_reached_p2"]["value"], 1)

    def test_missing_port_and_double_port_are_refused(self):
        self.assertIn("no column for port(s) 2", self.run_merge([columns_doc([1])])["diagnostics"][0]["message"])
        self.assertIn("more than one", self.run_merge([columns_doc([1]), columns_doc([1, 2])])["diagnostics"][0]["message"])

    def test_unconverged_column_is_refused_unless_allowed(self):
        r = self.run_merge([columns_doc([1]), columns_doc([2], converged=False)])
        self.assertEqual(r["status"], "failed")
        self.assertIn("did not reach the end criterion", r["diagnostics"][0]["message"])
        r = self.run_merge([columns_doc([1]), columns_doc([2], converged=False)], allow_unconverged=True)
        self.assertEqual(r["status"], "completed")
        self.assertEqual(r["diagnostics"][0]["severity"], "warning")

    def test_different_bands_are_refused(self):
        other = columns_doc([2])
        other["f_hz"] = [1e9, 3e9]
        self.assertIn("differ in f_hz", self.run_merge([columns_doc([1]), other])["diagnostics"][0]["message"])


    def test_columns_of_two_layouts_are_refused(self):
        # Port 1 from the 300 um line and port 2 from the 600 um line: the same cell name, port names, band and
        # boundaries, and both runs converged. The two columns are not columns of one network.
        r = self.run_merge([columns_doc([1]), columns_doc([2], plan=line_plan(LINE600))])
        self.assertEqual(r["status"], "failed")
        self.assertIn("not runs of the same model", r["diagnostics"][0]["message"])
        self.assertIn("c1.json", r["diagnostics"][0]["message"])
        self.assertEqual([o for o in r["outputs"] if o.get("role") == "touchstone"], [])
        self.assertFalse(os.path.exists(os.path.join(self.work, "line.s2p")))
        # The same layout with another mesh, or with a port moved, is another model too.
        for plan in (line_plan(mesh_scale=2.0), line_plan(ports=[PORTS[0], dict(PORTS[1], x=290)])):
            self.assertEqual(self.run_merge([columns_doc([1]), columns_doc([2], plan=plan)])["status"], "failed")
        # Control: two runs of one model merge, also when they differ in the time-step limit and in the excited port.
        r = self.run_merge([columns_doc([1], plan=line_plan(max_timesteps=1000)), columns_doc([2], plan=line_plan(excite=[2]))])
        self.assertEqual(r["status"], "completed", r["diagnostics"])
        self.assertEqual(len([o for o in r["outputs"] if o.get("role") == "touchstone"]), 1)

    def test_a_column_file_without_a_fingerprint_is_refused_unless_allowed(self):
        old = columns_doc([2])
        del old["model"]
        r = self.run_merge([columns_doc([1]), old])
        self.assertEqual(r["status"], "failed")
        self.assertIn("c1.json has no model fingerprint", r["diagnostics"][0]["message"])
        r = self.run_merge([columns_doc([1]), old], allow_no_fingerprint=True)
        self.assertEqual(r["status"], "completed", r["diagnostics"])
        self.assertEqual(r["diagnostics"][0]["severity"], "warning")
        self.assertIn("not checked", r["diagnostics"][0]["message"])
        # Also with allow_no_fingerprint, another number of mesh cells is another model.
        r = self.run_merge([columns_doc([1]), dict(old, cells=2000)], allow_no_fingerprint=True)
        self.assertEqual(r["status"], "failed")
        self.assertIn("differ in cells", r["diagnostics"][0]["message"])


class Fingerprint(unittest.TestCase):
    def test_the_fingerprint_is_of_the_model_not_of_the_run(self):
        base = oa.model_fingerprint(line_plan())
        self.assertRegex(base, "^[0-9a-f]{64}$")
        self.assertEqual(base, oa.model_fingerprint(dict(line_plan(excite=[2], max_timesteps=5), sim_dir="/a", out="/b")))
        for other in (line_plan(LINE600), line_plan(mesh_scale=2.0), line_plan(boundaries=["MUR"] * 6), line_plan(points=3),
                      line_plan(end_criteria_db=-30), line_plan(ports=[PORTS[0], dict(PORTS[1], r_ohm=75)])):
            self.assertNotEqual(base, oa.model_fingerprint(other))


class Touchstone(unittest.TestCase):
    def test_four_port_rows_wrap_at_four_pairs(self):
        d = tempfile.mkdtemp()
        try:
            s = [[[complex(i, j) for j in range(4)] for i in range(4)]]
            p = os.path.join(d, "x.s4p")
            oa.write_touchstone(p, [1e9], s, 50, ["c"])
            with open(p) as fh:
                body = [l for l in fh if not l.startswith(("!", "#"))]
            self.assertEqual(len(body), 4)
            self.assertEqual(len(body[0].split()), 9)
        finally:
            shutil.rmtree(d)


class Solver(unittest.TestCase):
    """The record of the solver run: the command of the contract and the version of the solver."""

    def test_a_command_is_a_record_with_argv_exit_code_and_runtime(self):
        with tempfile.TemporaryDirectory() as d:
            log = os.path.join(d, "run.log")
            cmd = [sys.executable, "-c", "import sys; print('a b'); sys.exit(3)"]
            rc, record = oa.run_solver(cmd, log, 60)
            self.assertEqual((rc, record["argv"], record["exit_code"]), (3, cmd, 3))
            self.assertIsInstance(record["runtime_s"], float)
            self.assertEqual(sorted(record), ["argv", "exit_code", "runtime_s"])
            with open(log) as fh:
                self.assertEqual(fh.read(), "a b\n")
            # Control: a run that ends well. A run that does not end in the time has no exit code.
            self.assertEqual(oa.run_solver([sys.executable, "-c", "pass"], log, 60)[1]["exit_code"], 0)
            rc, record = oa.run_solver([sys.executable, "-c", "import time; time.sleep(30)"], log, 0.2)
            self.assertEqual((rc, record["exit_code"]), (None, None))
            self.assertLess(record["runtime_s"], 20)

    def test_the_solver_version_is_read_from_the_banner_of_the_log(self):
        # Two lines of the banner of a real log (openEMS in the environment image).
        banner = " | openEMS 64bit -- version v0.37.0-87-gccb4472\n\tUsed external libraries:\n\t\tCSXCAD -- Version: v0.7.0-11-g7a24c75\n"
        self.assertEqual(oa.solver_versions(banner), {"openems": "v0.37.0-87-gccb4472", "csxcad": "v0.7.0-11-g7a24c75"})
        # Control: a log without a banner (the solver did not start) gives no version, never a guess.
        self.assertEqual(oa.solver_versions("Traceback (most recent call last):\n"), {"openems": None, "csxcad": None})

    def test_merge_reports_the_solver_version_of_the_column_files(self):
        with tempfile.TemporaryDirectory() as root:
            def run(docs):
                for name, doc in docs.items():
                    with open(os.path.join(root, name), "w") as fh:
                        json.dump(doc, fh)
                return oa.merge({"root": root, "work_dir": os.path.join(root, "work"), "inputs": {"columns": sorted(docs)}})
            tool = {"name": "simra-openems", "version": "0.1.0", "openems": "v0.37.0-87-gccb4472", "csxcad": "v0.7.0-11-g7a24c75"}
            r = run({"a.json": dict(columns_doc([1]), tool=tool), "b.json": dict(columns_doc([2]), tool=tool)})
            self.assertEqual((r["status"], r["tool"]["openems"], r["tool"]["csxcad"]), ("completed", tool["openems"], tool["csxcad"]))
            self.assertEqual((r["tool"]["name"], r["tool"]["version"]), ("simra-openems", "0.1.0"))
            # Column files of an adapter before this field stay readable: the version is not known.
            r = run({"a.json": columns_doc([1]), "b.json": columns_doc([2])})
            self.assertEqual((r["status"], r["tool"]["openems"]), ("completed", None))
            # Two solver versions: no single version, and a warning.
            other = dict(tool, openems="v0.0.36")
            r = run({"a.json": dict(columns_doc([1]), tool=tool), "b.json": dict(columns_doc([2]), tool=other)})
            self.assertEqual((r["status"], r["tool"]["openems"], r["tool"]["csxcad"]), ("completed", None, tool["csxcad"]))
            self.assertTrue(any("different openems versions: v0.0.36, v0.37.0-87-gccb4472" in d["message"] for d in r["diagnostics"]))


class Simulate(unittest.TestCase):
    def test_missing_gds_is_refused(self):
        r = oa.simulate({"root": tempfile.gettempdir(), "work_dir": tempfile.mkdtemp(), "inputs": {"stackup": "x.xml"}})
        self.assertEqual(r["status"], "failed")
        self.assertIn("'gds' is required", r["diagnostics"][0]["message"])


    def test_a_stackup_path_of_another_kit_revision_names_where_the_file_is(self):
        # A kit that moved its stackup files: the request has the path of the older revision.
        with tempfile.TemporaryDirectory() as root:
            root = os.path.realpath(root)
            now = os.path.join(root, "kit", "openems", "XML_stackup", "legacy")
            os.makedirs(now)
            shutil.copy(os.path.join(FIX, "stackup-small.xml"), os.path.join(now, "stack.xml"))
            shutil.copy(os.path.join(FIX, "line.gds"), os.path.join(root, "line.gds"))
            def run(stackup):
                return oa.simulate({"root": root, "work_dir": os.path.join(root, "work"),
                                    "inputs": {"gds": "line.gds", "stackup": stackup, "dry_run": True}})
            r = run("kit/openems/flow_a/workflow/stack.xml")
            self.assertEqual(r["status"], "failed")
            message = r["diagnostics"][0]["message"]
            self.assertIn("file not found: " + os.path.join(root, "kit", "openems", "flow_a", "workflow", "stack.xml"), message)
            self.assertIn("A file of this name is at: " + os.path.join(now, "stack.xml"), message)
            # Controls: a name that is nowhere gives no hint, and the path of this revision is not refused as missing.
            message = run("kit/openems/flow_a/workflow/other.xml")["diagnostics"][0]["message"]
            self.assertTrue(message.endswith("other.xml"), message)
            r = run("kit/openems/XML_stackup/legacy/stack.xml")
            self.assertFalse(any("file not found" in d["message"] for d in r["diagnostics"]), r["diagnostics"])


class Main(unittest.TestCase):
    """Requests through main(): the response file of the contract."""

    def setUp(self):
        self.root = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        shutil.copy(os.path.join(FIX, "line.gds"), os.path.join(self.root, "line.gds"))
        self.count = 0

    def run_main(self, operation, inputs, code=0):
        """The response of one request, or None when the adapter wrote none. code: the expected exit code."""
        self.count += 1
        exp = os.path.join(self.root, "simra", "experiments", "e%d" % self.count)
        os.makedirs(os.path.join(exp, "work"))
        request = {"contract": oa.CONTRACT, "experiment": "e", "adapter": "openems", "operation": operation, "inputs": inputs,
                   "root": self.root, "work_dir": os.path.join(exp, "work"), "response_path": os.path.join(exp, "response.json")}
        with open(os.path.join(exp, "request.json"), "w") as fh:
            json.dump(request, fh)
        self.assertEqual(oa.main(["openems_adapter.py", os.path.join(exp, "request.json")]), code)
        if not os.path.isfile(request["response_path"]):
            return None
        with open(request["response_path"]) as fh:
            return json.load(fh)

    def test_a_run_that_stops_at_its_inputs_keeps_the_requested_measurements(self):
        # The stackup is not there: no solver runs. The measurements of the excited port are failed with the reason,
        # none is left out, and the list of input files has the layout only and is not complete.
        inputs = {"gds": "line.gds", "stackup": "absent.xml", "band_hz": [1e9, 2e9], "points": 2, "ports": PORTS}
        r = self.run_main("simulate", dict(inputs, excite=[2]))
        self.assertEqual(r["status"], "failed")
        self.assertEqual(sorted(r["measurements"]), ["cells_p2", "end_criteria_reached_p2", "energy_end_db_p2", "mesh_cells",
                                                     "runtime_s", "solve_s_p2", "timesteps_p2"])
        self.assertEqual({(m["value"], m["status"]) for m in r["measurements"].values()}, {(None, "failed")})
        self.assertEqual((r["measurements"]["energy_end_db_p2"]["unit"], r["measurements"]["solve_s_p2"]["unit"]), ("dB", "s"))
        self.assertTrue(r["measurements"]["energy_end_db_p2"]["reason"].startswith("not run: file not found: "))
        self.assertEqual(([f["path"] for f in r["input_files"]["files"]], r["input_files"]["complete"]), (["line.gds"], False))
        # Without "excite" every port is excited.
        r = self.run_main("simulate", inputs)
        self.assertIn("end_criteria_reached_p1", r["measurements"])
        self.assertIn("end_criteria_reached_p2", r["measurements"])
        # A request without ports fixes no name, and merge takes its ports from the column files: nothing is invented.
        r = self.run_main("simulate", {"gds": "line.gds", "stackup": "absent.xml"})
        self.assertEqual((r["status"], r["measurements"]), ("failed", {}))
        r = self.run_main("merge", {"columns": ["absent.json"]})
        self.assertEqual((r["status"], r["measurements"], r["input_files"]), ("failed", {}, {"files": [], "complete": False}))
        # Control: a merge of two good column files has its values, and the list of input files is complete.
        for name, doc in (("a.json", columns_doc([1])), ("b.json", columns_doc([2]))):
            with open(os.path.join(self.root, name), "w") as fh:
                json.dump(doc, fh)
        r = self.run_main("merge", {"columns": ["a.json", "b.json"]})
        self.assertEqual((r["status"], r["measurements"]["energy_end_db_p1"]["value"], r["input_files"]["complete"]),
                         ("completed", -41.0, True))


    def test_a_column_file_without_its_fields_and_an_input_of_the_wrong_type_are_failed_responses(self):
        # A column file with the schema name only, a file that is not JSON, and inputs of the wrong JSON type: the
        # caller's error. The adapter writes a failed response that names the field, and exits with 0.
        with open(os.path.join(self.root, "good.json"), "w") as fh:
            json.dump(columns_doc([1]), fh)
        broken = {"only-schema.json": {"schema": oa.COLUMNS_SCHEMA},
                  "no-ports.json": {k: v for k, v in columns_doc([2]).items() if k != "ports"},
                  "ports-type.json": dict(columns_doc([2]), ports="in out"),
                  "no-convergence.json": dict(columns_doc([2]), convergence={}),
                  "a-list.json": [1, 2]}
        for name, doc in broken.items():
            with open(os.path.join(self.root, name), "w") as fh:
                json.dump(doc, fh)
        with open(os.path.join(self.root, "text.json"), "w") as fh:
            fh.write("not json\n")
        for inputs, text in (
                ({"columns": ["only-schema.json"]}, "only-schema.json is not a complete simra.openems_columns/0 file: the field 'boundaries' is missing"),
                ({"columns": ["good.json", "no-ports.json"]}, "no-ports.json is not a complete simra.openems_columns/0 file: the field 'ports' is missing"),
                ({"columns": ["ports-type.json"]}, "the field 'ports' must be a list, not a string"),
                ({"columns": ["no-convergence.json"]}, "the column of port 2 has no convergence record"),
                ({"columns": ["a-list.json"]}, "a-list.json is not a simra.openems_columns/0 file"),
                ({"columns": ["text.json"]}, "text.json is not a JSON file"),
                ({"columns": "good.json"}, "input 'columns' must be a list, not a string")):
            r = self.run_main("merge", inputs)
            self.assertEqual(r["status"], "failed", inputs)
            self.assertIn(text, r["diagnostics"][0]["message"])
        sim = {"gds": "line.gds", "stackup": os.path.join(FIX, "stackup-small.xml"), "band_hz": [1e9, 2e9], "points": 2, "ports": PORTS}
        for change, text in (({"ports": {"in": PORTS[0]}}, "input 'ports' must be a list, not an object"),
                             ({"points": "two"}, "input 'points' must be an integer, not a string"),
                             ({"dry_run": "yes"}, "input 'dry_run' must be a boolean, not a string"),
                             ({"gds": ["line.gds"]}, "input 'gds' must be a string, not a list")):
            r = self.run_main("simulate", dict(sim, **change))
            self.assertEqual(r["status"], "failed", change)
            self.assertIn(text, r["diagnostics"][0]["message"])
        r = self.run_main("simulate", ["line.gds"])
        self.assertIn("the request field 'inputs' must be an object, not a list", r["diagnostics"][0]["message"])
        # Control: the good column file with its pair merges.
        with open(os.path.join(self.root, "pair.json"), "w") as fh:
            json.dump(columns_doc([2]), fh)
        r = self.run_main("merge", {"columns": ["good.json", "pair.json"]})
        self.assertEqual(r["status"], "completed", r["diagnostics"])


class Deembed(unittest.TestCase):
    def line(self, f, length_um, eps):
        b = 2 * math.pi * f * math.sqrt(eps) / oa.C0 * length_um * 1e-6
        t = cmath.exp(-1j * b)
        return [[0.05 * t, t], [t, 0.05 * t]]

    def test_removing_half_the_line_from_each_port_leaves_a_through(self):
        f = [10e9, 60e9, 120e9]
        s = [self.line(x, 300, 6.0) for x in f]
        out = oa.shift_reference(s, f, oa.check_deembed([{"port": 1, "length_um": 150, "eps_eff": 6.0},
                                                         {"port": 2, "length_um": 150, "eps_eff": 6.0}], 2))
        for k in range(len(f)):
            self.assertAlmostEqual(out[k][0][1], 1.0 + 0j, places=12)
            self.assertAlmostEqual(abs(out[k][0][0]), 0.05, places=12)
            self.assertAlmostEqual(out[k][0][0], 0.05 + 0j, places=12)

    def test_negative_length_adds_line_and_loss_scales_the_magnitude(self):
        f = [50e9]
        s = [[[0j, 1 + 0j], [1 + 0j, 0j]]]
        out = oa.shift_reference(s, f, oa.check_deembed([{"port": 1, "length_um": -1000, "eps_eff": 4.0, "loss_db_per_mm": 2.0}], 2))
        self.assertAlmostEqual(20 * math.log10(abs(out[0][1][0])), -2.0, places=9)
        expected = -2 * math.pi * 50e9 * 2.0 / oa.C0 * 1e-3
        self.assertAlmostEqual(cmath.phase(out[0][1][0]), math.atan2(math.sin(expected), math.cos(expected)), places=9)

    def test_bad_deembed_inputs(self):
        for d, text in (([{"port": 3, "length_um": 1, "eps_eff": 4}], "port must be"), ([{"port": 1, "length_um": 1, "eps_eff": 0.5}], "eps_eff"),
                        ([{"port": 1, "length_um": 1, "eps_eff": 4}, {"port": 1, "length_um": 2, "eps_eff": 4}], "once each"), ({"port": 1}, "must be a list")):
            with self.assertRaises(ValueError) as e:
                oa.check_deembed(d, 2)
            self.assertIn(text, str(e.exception))

    def test_merge_writes_the_shifted_touchstone_and_states_it(self):
        root = tempfile.mkdtemp(prefix="simra-oems-")
        try:
            paths = []
            for i, d in enumerate([columns_doc([1]), columns_doc([2])]):
                with open(os.path.join(root, "c%d.json" % i), "w") as fh:
                    json.dump(d, fh)
                paths.append("c%d.json" % i)
            r = oa.merge({"root": root, "work_dir": os.path.join(root, "w"),
                          "inputs": {"columns": paths, "deembed": [{"port": 1, "length_um": 100, "eps_eff": 4.0}]}})
            self.assertEqual(r["status"], "completed", r["diagnostics"])
            with open(os.path.join(root, "w", "line.s2p")) as fh:
                text = fh.read()
            self.assertIn("reference planes moved: port 1 by 100 um", text)
            r = oa.merge({"root": root, "work_dir": os.path.join(root, "w2"), "inputs": {"columns": paths, "deembed": [{"port": 9}]}})
            self.assertEqual(r["status"], "failed")
        finally:
            shutil.rmtree(root)


class Features(unittest.TestCase):
    def test_faces_vias_port_span_slabs_die(self):
        st = stackup()
        polys = dict(LINE, V1=[[(0, -5), (10, -5), (10, 5), (0, 5)]])
        inputs = {"band_hz": [1e9, 60e9], "faces": {"M1": "top"}, "die": {"size_um": [400, 200], "center_um": [150, 0]}, "margin_um": 100,
                  "ports": [dict(PORTS[0], y=[-1, 1]), PORTS[1]],
                  "slabs": [{"name": "fill", "rects": "die", "z": [["M1", "top"], ["V1", "top"]], "eps": [5, 6], "sigma_m": 100.0}]}
        p = oa.build_plan(inputs, st, polys, {"V1": 0.25})
        self.assertEqual(p["ports"][0]["z0"], 51.5)
        self.assertEqual(p["ports"][0]["y"], [-1.0, 1.0])
        via = [m for m in p["metals"] if m["name"] == "V1"][0]
        self.assertEqual((via["z0"], via["z1"], via["sigma"]), (51.5, 56.0, 0.25 * 2e6))
        self.assertEqual(p["slabs"][0]["eps"], [5, 5, 6])
        self.assertEqual(p["slabs"][0]["boxes"], [[-50.0, -100.0, 51.5, 350.0, 100.0, 56.0]])
        self.assertEqual(p["dielectrics"][0]["box"][:2], [-50.0, -100.0])
        self.assertNotIn("AIR", [d["name"] for d in p["dielectrics"]])
        self.assertEqual((p["mesh"]["x"][0], p["mesh"]["x"][-1]), (-150.0, 450.0))
        with self.assertRaises(ValueError):
            oa.build_plan(dict(inputs, die={"size_um": [100, 100]}), st, polys)

    def test_min_cell_drops_close_lines_but_keeps_listed_ones(self):
        self.assertEqual(oa.smooth_lines([0, 0.2, 0.5, 3, 3.1, 10], 2, min_cell=1.0)[:3], [0, 1.5, 3])
        self.assertIn(3.1, oa.smooth_lines([0, 0.2, 0.5, 3, 3.1, 10], 2, min_cell=1.0, keep=[3.1]))


try:
    import gdstk
except ImportError:
    gdstk = None


@unittest.skipIf(gdstk is None, "gdstk is not installed")
class Reader(unittest.TestCase):
    def test_cut_removes_the_openings_of_another_datatype(self):
        st = stackup()
        m1 = [l for l in st["layers"] if l["name"] == "M1"][0]["gds"]
        d = tempfile.mkdtemp()
        try:
            lib = gdstk.Library()
            c = lib.new_cell("top")
            c.add(gdstk.rectangle((0, 0), (100, 50), layer=m1, datatype=0))
            c.add(gdstk.rectangle((10, 10), (20, 40), layer=m1, datatype=24))
            path = os.path.join(d, "t.gds")
            lib.write_gds(path)
            area = lambda polys: sum(abs(gdstk.Polygon(p).area()) for p in polys)  # noqa: E731
            _, out, _ = oa.read_polygons(path, None, st, ["M1"])
            self.assertAlmostEqual(area(out["M1"]), 5000.0)
            _, out, _ = oa.read_polygons(path, None, st, ["M1"], cut=oa.check_cut({"M1": [24]}))
            self.assertAlmostEqual(area(out["M1"]), 4700.0)
            with self.assertRaisesRegex(ValueError, "cut' must be"):
                oa.check_cut({"M1": 24})
        finally:
            shutil.rmtree(d)


if __name__ == "__main__":
    unittest.main()
