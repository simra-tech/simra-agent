"""Unit tests for the Xyce adapter. They do not need Xyce: the fixtures are excerpts of Xyce 7.10 logs and outputs
(fixtures/README.md says where each comes from)."""

import json
import math
import os
import shutil
import stat
import tempfile
import unittest
from unittest import mock

import xyce_adapter as adapter

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(HERE, "fixtures")


def lines(name):
    with open(os.path.join(FIXTURES, name)) as f:
        return f.read().splitlines()


class LogTest(unittest.TestCase):
    def test_psp_model_is_a_gap_and_ignored_soa_parameters_are_warnings(self):
        found = adapter.findings(adapter.log_blocks(lines("norun-psp.log")), "/design", "/design/work")
        classes = [f["class"] for f in found]
        self.assertIn("parameter_unrecognized", classes)
        gap = [f for f in found if f["class"] == "parameter_unrecognized"][0]
        self.assertEqual(gap["groups"], ["D", "YPSP103_VA!M1"])
        self.assertEqual(gap["severity"], "error")
        self.assertTrue(gap["source"].endswith("sg13g2_moslv_mod.lib:74"))
        ignored = [f["groups"][0] for f in found if f["class"] == "parameter_ignored"]
        self.assertEqual(ignored, ["VBE_MAX", "VBC_MAX", "VCE_MAX"])

    def test_bsim4_version_substitution_and_device_count(self):
        log = lines("norun-bsim4.log")
        found = adapter.findings(adapter.log_blocks(log), "/design", "/design/work")
        sub = [f for f in found if f["class"] == "version_substituted"]
        self.assertEqual(len(sub), 1)
        self.assertEqual(sub[0]["groups"][1:], ["BSIM4 version 4.5", "4.6.1"])
        self.assertEqual(sub[0]["severity"], "warning")
        self.assertEqual(adapter.device_counts(log)[0], {"letter": "M", "level": "14", "model": "BSIM4", "count": 1})

    def test_missing_models(self):
        found = adapter.findings(adapter.log_blocks(lines("norun-missing.log")), "/design", "/design/work")
        self.assertEqual([f["groups"][0] for f in found if f["class"] == "model_missing"], ["M1", "M2", "Q1"])

    def test_ignored_dot_line_names_the_line(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        with open(os.path.join(d, "tran.cir"), "w") as f:
            f.write("* rc\n.temp 50\n")
        found = adapter.findings(adapter.log_blocks(lines("temp-ignored.log")), d, d)
        first = found[0]
        self.assertEqual(first["class"], "dot_line_ignored")
        self.assertIn("'.temp 50'", first["message"])
        self.assertEqual(first["source"], "tran.cir:2")

    def test_measure_file(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        shutil.copy(os.path.join(FIXTURES, "measure.mt0"), os.path.join(d, "top.cir.mt0"))
        values = adapter.measure_files(d, "top.cir")
        self.assertEqual(values["VEND"][0][0], 0.9817401)
        self.assertIsNone(values["NOTHERE"][0][0])
        self.assertEqual(values["NEVER"][0][1], "work/top.cir.mt0:3")


FAKE_XYCE = """#!/usr/bin/env python3
# A stand-in for Xyce. It copies the measure files of a real run to the names that Xyce gives them (<deck>.mt0 ...)
# and the hb_fd file of a real run to <deck without .cir>.csv, prints the log of that run and exits with FAKE_XYCE_EXIT.
import os, shutil, sys
if sys.argv[1:] == ["-v"]:
    print("Xyce Release 7.10-opensource")
    sys.exit(0)
for path in [p for p in os.environ.get("FAKE_XYCE_FILES", "").split(":") if p]:
    shutil.copy(path, sys.argv[-1] + "." + path.rsplit(".", 1)[1])
if os.environ.get("FAKE_XYCE_CSV"):
    shutil.copy(os.environ["FAKE_XYCE_CSV"], sys.argv[-1][:-4] + ".csv")
if os.environ.get("FAKE_XYCE_LOG"):
    sys.stdout.write(open(os.environ["FAKE_XYCE_LOG"]).read())
sys.exit(int(os.environ.get("FAKE_XYCE_EXIT", "0")))
"""


def strict_json(text):
    """json.loads that refuses NaN, Infinity and -Infinity (Python reads them by default; JSON has no such number)."""
    def refuse(name):
        raise ValueError("{} is not JSON".format(name))
    return json.loads(text, parse_constant=refuse)


class SimulateTest(unittest.TestCase):
    """The operation simulate through main(), with a stand-in for Xyce on PATH and the output files of real runs."""

    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        bindir = os.path.join(self.tmp, "bin")
        os.makedirs(bindir)
        xyce = os.path.join(bindir, "Xyce")
        with open(xyce, "w") as f:
            f.write(FAKE_XYCE)
        os.chmod(xyce, os.stat(xyce).st_mode | stat.S_IEXEC)
        self.root = os.path.join(self.tmp, "design")
        os.makedirs(self.root)
        self.saved = dict(os.environ)
        self.addCleanup(self.restore)
        os.environ["PATH"] = bindir + os.pathsep + os.environ.get("PATH", "")
        self.count = 0

    def restore(self):
        os.environ.clear()
        os.environ.update(self.saved)

    def run_op(self, operation, inputs, files=(), log=None, deck=None, code=0, csv=None):
        """(response, experiment directory). files, log and csv (an hb_fd file) are what the stand-in Xyce writes; deck
        is the text of the file tb.cir in the design root (None: no file). The response is read as strict JSON: a NaN
        or an Infinity in it is an error, as it is for JSON.parse."""
        self.count += 1
        exp = os.path.join(self.root, "simra", "experiments", "e{}".format(self.count))
        os.makedirs(os.path.join(exp, "work"))
        if deck is not None:
            with open(os.path.join(self.root, "tb.cir"), "w") as f:
                f.write(deck)
        os.environ.update({"FAKE_XYCE_FILES": ":".join(files), "FAKE_XYCE_LOG": log or "", "FAKE_XYCE_EXIT": str(code),
                           "FAKE_XYCE_CSV": csv or ""})
        request = {"contract": adapter.CONTRACT, "experiment": "e", "adapter": "xyce", "operation": operation,
                   "inputs": inputs, "root": self.root, "work_dir": os.path.join(exp, "work"),
                   "response_path": os.path.join(exp, "response.json")}
        with open(os.path.join(exp, "request.json"), "w") as f:
            json.dump(request, f)
        self.assertEqual(adapter.main(["xyce_adapter.py", os.path.join(exp, "request.json")]), 0)
        with open(request["response_path"]) as f:
            return strict_json(f.read()), exp

    def test_a_measure_that_the_log_reports_as_failed_is_failed(self):
        # fixtures/measfail0.*: with ".options measure measfail=0" Xyce writes 0 (or default_val) for a failed
        # measure in the measure file. Its log says FAILED. The number is not a result.
        files = [os.path.join(FIXTURES, "measfail0.mt0"), os.path.join(FIXTURES, "measfail0.mt1")]
        with open(os.path.join(FIXTURES, "measfail0.cir")) as f:
            deck = f.read()
        r, _ = self.run_op("simulate", {"deck": "tb.cir", "measurements": {"when2": "s", "late": "V", "amps": "A"}},
                           files=files, log=os.path.join(FIXTURES, "measfail0.log"), deck=deck)
        self.assertEqual(r["status"], "completed")
        m = r["measurements"]
        for name, unit, number in (("when2", "s", "0.000000e+00"), ("late", "V", "7.000000e+00")):
            self.assertEqual((m[name]["status"], m[name]["value"], m[name]["unit"]), ("failed", None, unit))
            self.assertIn("FAILED", m[name]["reason"])
            self.assertIn(number, m[name]["reason"])
            self.assertTrue([d for d in r["diagnostics"] if d["severity"] == "warning" and name in d["message"]
                             and "FAILED" in d["message"]])
        # Control: the measure that the log gives with a value keeps the number of the file.
        self.assertEqual((m["amps"]["status"], m["amps"]["value"]), ("measured", -9.090909e-04))
        self.assertNotIn("reason", m["amps"])
        # Without the list of measurements the adapter gives every name of the files, with the same rule.
        r, _ = self.run_op("simulate", {"deck": "tb.cir"}, files=files, log=os.path.join(FIXTURES, "measfail0.log"))
        self.assertEqual({k: v["status"] for k, v in r["measurements"].items()},
                         {"WHEN2": "failed", "LATE": "failed", "AMPS": "measured"})
        self.assertEqual(adapter.log_failed_measures(lines("measfail0.log")), [{"WHEN2", "LATE"}, {"WHEN2", "LATE"}])

    def test_a_failed_measure_of_one_step_only(self):
        # A log with as many measure blocks as measure files: a FAILED of one step does not fail the other step.
        d = os.path.join(self.tmp, "run")
        os.makedirs(d)
        for k, value in enumerate(("0.000000e+00", "4.000000e-07")):
            with open(os.path.join(d, "x.mt{}".format(k)), "w") as f:
                f.write("CROSS = {}\n".format(value))
        with open(os.path.join(d, "xyce.log"), "w") as f:
            f.write(" ***** Measure Functions ***** \n\nCROSS = FAILED\n\n ***** Measure Functions ***** \n\n"
                    "CROSS = 4.000000e-07\n")
        shutil.copy(os.path.join(d, "x.mt0"), os.path.join(d, "top.cir.mt0"))
        shutil.copy(os.path.join(d, "x.mt1"), os.path.join(d, "top.cir.mt1"))
        with open(os.path.join(d, "xyce.log")) as f:
            blocks = adapter.log_failed_measures(f.read().splitlines())
        values = adapter.measure_files(d, "top.cir", blocks)["CROSS"]
        self.assertEqual([v[0] for v in values], [None, 4e-07])
        self.assertIsNone(values[1][2])
        # When the blocks cannot be matched to the files, a FAILED in any block fails every value of the name.
        values = adapter.measure_files(d, "top.cir", blocks[:1])["CROSS"]
        self.assertEqual([v[0] for v in values], [None, None])


    def stepped_run(self, steps):
        """The files of a temperature sweep of `steps` steps from 27 C, as Xyce writes them: one measure file per step
        (x.mt0, x.mt1 ...) with the current of 1 V into 1 kohm (tc1 = 0.01), and the step table x.res."""
        d = os.path.join(self.tmp, "run{}".format(steps))
        os.makedirs(d)
        files = []
        for k in range(steps):
            files.append(os.path.join(d, "x.mt{}".format(k)))
            with open(files[-1], "w") as f:
                f.write("AMPS = {:.6e}\n".format(-1e-3 / (1 + 0.01 * k)))
        with open(os.path.join(d, "x.res"), "w") as f:
            f.write("STEP                 TEMP\n" + "".join("{:<11d}{:.8e}      \n".format(k, 27.0 + k) for k in range(steps))
                    + "End of Xyce(TM) Parameter Sweep\n")
        return files + [os.path.join(d, "x.res")]

    def test_the_last_step_is_the_step_with_the_largest_number(self):
        # 12 steps: the files are mt0 ... mt11. In name order mt9 is the last; the last step is mt11 (38 C).
        r, exp = self.run_op("simulate", {"deck": "tb.cir", "measurements": {"amps": "A"}}, files=self.stepped_run(12),
                             deck="* 12 temperatures\n")
        m = r["measurements"]["amps"]
        self.assertEqual(m["source"], "work/top.cir.mt11:1")
        self.assertAlmostEqual(m["value"], -1e-3 / 1.11, places=9)
        self.assertEqual(m["at"], {"TEMP": 38.0})
        warnings = [d["message"] for d in r["diagnostics"] if d["severity"] == "warning"]
        self.assertEqual(warnings, ["amps appears 12 times (steps); the value of the last step is used (step 11: TEMP=38)"])
        values = adapter.measure_files(os.path.join(exp, "work"), "top.cir")["AMPS"]
        self.assertEqual([v[3] for v in values], list(range(12)))
        # Control: a sweep of two steps (name order and step order agree), and a run without steps.
        r, _ = self.run_op("simulate", {"deck": "tb.cir", "measurements": {"amps": "A"}}, files=self.stepped_run(2))
        m = r["measurements"]["amps"]
        self.assertEqual((m["source"], m["at"]), ("work/top.cir.mt1:1", {"TEMP": 28.0}))
        self.assertAlmostEqual(m["value"], -1e-3 / 1.01, places=9)
        r, _ = self.run_op("simulate", {"deck": "tb.cir", "measurements": {"amps": "A"}}, files=self.stepped_run(1)[:1])
        self.assertEqual(r["measurements"]["amps"], {"value": -1e-3, "unit": "A", "status": "measured", "source": "work/top.cir.mt0:1"})
        self.assertEqual([d for d in r["diagnostics"] if d["severity"] == "warning"], [])


    def test_hb_of_a_port_with_0_w_is_strict_json_and_missing(self):
        # fixtures/hb-quiet.csv: Xyce HB of fixtures/hb-quiet.cir. The tone is on node in; node out has no path to it,
        # and Xyce prints exactly 0 for it. 0 W is minus infinity in dBm, which JSON cannot carry.
        with open(os.path.join(FIXTURES, "hb-quiet.cir")) as f:
            deck = f.read()
        ports = {"in": {"node": "in", "r_ohm": 50}, "out": {"node": "out", "r_ohm": 50}}
        r, exp = self.run_op("hb", {"deck": "tb.cir", "tones": [1e9], "harmonics": 3, "ports": ports}, deck=deck,
                             csv=os.path.join(FIXTURES, "hb-quiet.csv"))
        self.assertEqual(r["status"], "completed", r["diagnostics"])
        m = r["measurements"]
        for name in ("p_out_h1_dbm", "p_out_h2_dbm", "p_out_h3_dbm"):
            self.assertEqual((m[name]["value"], m[name]["unit"], m[name]["status"]), (None, "dBm", "missing"), name)
            self.assertIn("0 W", m[name]["reason"])
        with open(os.path.join(exp, "work", "hb.json")) as f:
            self.assertIsNone(strict_json(f.read())["points"][0]["p"]["out"]["h1"])
        self.assertIn("out h1 0 W", r["report"][0])
        # Control: the driven port of the same run. 0.2 V of amplitude on 50 ohm is 0.4 mW.
        self.assertEqual(m["p_in_h1_dbm"]["status"], "measured")
        self.assertAlmostEqual(m["p_in_h1_dbm"]["value"], 10 * math.log10(0.4), places=6)
        self.assertNotIn("reason", m["p_in_h1_dbm"])
        # A sweep with the same file at each point: the quiet port has no gain and no compression point.
        sweep = {"param": "pin_dbm", "values": [-10, -10], "available_power_dbm": True}
        r, exp = self.run_op("hb", {"deck": "tb.cir", "tones": [1e9], "harmonics": 3, "ports": ports, "sweep": sweep},
                             deck=deck, csv=os.path.join(FIXTURES, "hb-quiet.csv"))
        m = r["measurements"]
        for name in ("p_out_h1_dbm.min", "p_out_h1_dbm.max", "gain_out_db.min", "gain_ss_out_db", "p1db_in_out_dbm"):
            self.assertEqual((m[name]["value"], m[name]["status"]), (None, "missing"), name)
            self.assertIn("0 W", m[name]["reason"])
        self.assertEqual(m["gain_ss_in_db"]["status"], "measured")
        self.assertAlmostEqual(m["gain_ss_in_db"]["value"], 10 * math.log10(0.4) + 10, places=6)
        with open(os.path.join(exp, "work", "sweep.json")) as f:
            rows = strict_json(f.read())["rows"]
        self.assertEqual([row["p_out_h1_dbm"] for row in rows], [None, None])

    def test_a_run_that_stops_at_its_inputs_keeps_the_requested_measurements(self):
        # The request names "gain" in dB on a deck that is not there. The measurement is failed with the reason, and
        # the list of input files is not complete.
        r, _ = self.run_op("simulate", {"deck": "absent.cir", "measurements": {"gain": "dB"}})
        self.assertEqual(r["status"], "failed")
        self.assertEqual(r["measurements"], {"gain": {"value": None, "unit": "dB", "status": "failed",
                                                      "reason": "not run: deck not found: absent.cir"}})
        self.assertEqual(r["input_files"], {"files": [], "complete": False})
        # A library that is not there: the deck is in the list with its hash.
        r, _ = self.run_op("simulate", {"deck": "tb.cir", "libs": [{"path": "absent.lib", "section": "tt"}],
                                        "measurements": {"gain": "dB"}}, deck="* a deck\nr1 a 0 1\n")
        self.assertEqual((r["status"], r["measurements"]["gain"]["status"]), ("failed", "failed"))
        self.assertIn("library not found: absent.lib", r["measurements"]["gain"]["reason"])
        self.assertEqual(([f["path"] for f in r["input_files"]["files"]], r["input_files"]["complete"]), (["tb.cir"], False))
        # A deck that the adapter refuses (.temp): the same rule.
        r, _ = self.run_op("simulate", {"deck": "tb.cir", "measurements": {"gain": "dB"}}, deck="* a deck\nr1 a 0 1\n.temp 50\n")
        self.assertEqual((r["status"], r["measurements"]["gain"]["status"], r["measurements"]["gain"]["unit"]), ("failed", "failed", "dB"))
        # hb: the names follow from the ports, the products and the sweep.
        hb = {"deck": "absent.cir", "tones": [1e9], "ports": {"out": {"node": "out", "r_ohm": 50}}, "dc_currents": ["vcc"]}
        r, _ = self.run_op("hb", hb)
        self.assertEqual(sorted(r["measurements"]), ["i_vcc_a", "p_out_h1_dbm", "p_out_h2_dbm", "p_out_h3_dbm",
                                                     "points_converged", "points_total"])
        self.assertEqual(r["measurements"]["p_out_h1_dbm"], {"value": None, "unit": "dBm", "status": "failed",
                                                             "reason": "not run: deck not found: absent.cir"})
        r, _ = self.run_op("hb", dict(hb, sweep={"param": "pin_dbm", "values": [-10, 0], "available_power_dbm": True}))
        for name in ("p_out_h1_dbm.min", "p_out_h1_dbm.max", "i_vcc_a.max", "gain_out_db.min", "gain_ss_out_db",
                     "p1db_in_out_dbm", "p1db_out_out_dbm"):
            self.assertEqual((r["measurements"][name]["value"], r["measurements"][name]["status"]), (None, "failed"), name)
        # parse: its counts.
        r, _ = self.run_op("parse", {"deck": "absent.cir"})
        self.assertEqual(sorted(r["measurements"]), sorted(adapter.PARSE_NAMES))
        # Without a map of measurements no name is known: nothing is invented.
        r, _ = self.run_op("simulate", {"deck": "absent.cir"})
        self.assertEqual((r["status"], r["measurements"]), ("failed", {}))
        # Control: the deck is there. The measurement has its value and the list of input files is complete.
        r, _ = self.run_op("simulate", {"deck": "tb.cir", "measurements": {"vend": "V"}}, deck="* a deck\nr1 a 0 1\n",
                           files=[os.path.join(FIXTURES, "measure.mt0")])
        self.assertEqual((r["status"], r["measurements"]["vend"]["value"], r["measurements"]["vend"]["status"]),
                         ("completed", 9.817401e-01, "measured"))
        self.assertNotIn("reason", r["measurements"]["vend"])
        self.assertEqual(r["input_files"]["complete"], True)

    def test_an_input_of_the_wrong_type_is_a_failed_response(self):
        # A request with a valid envelope and an input of the wrong JSON type is the caller's error: the adapter
        # writes a failed response that names the input, and exits with 0. It does not stop with a traceback.
        deck = "* a deck\nr1 a 0 1\n"
        for inputs, text in (
                ({"deck": "tb.cir", "measurements": ["gain"]}, "input 'measurements' must be an object, not a list"),
                ({"deck": "tb.cir", "measurements": {"gain": ["dB"]}}, "input 'measurements' must be an object {name: unit}"),
                ({"deck": "tb.cir", "params": ["rval"]}, "input 'params' must be an object, not a list"),
                ({"deck": "tb.cir", "libs": ["models.lib"]}, "input 'libs' must be a list of {\"path\": file, \"section\": name}"),
                ({"deck": "tb.cir", "libs": {"path": "models.lib"}}, "input 'libs' must be a list, not an object"),
                ({"deck": ["tb.cir"]}, "input 'deck' must be a string, not a list"),
                ({"deck": "tb.cir", "timeout_s": "ten"}, "input 'timeout_s' must be a number, not a string"),
                (["tb.cir"], "the request field 'inputs' must be an object, not a list")):
            r, _ = self.run_op("simulate", inputs, deck=deck)
            self.assertEqual(r["status"], "failed", inputs)
            self.assertIn(text, r["diagnostics"][0]["message"])
            self.assertEqual(r["diagnostics"][0]["severity"], "error")
        # The other measurements of the request stay in the response, each failed.
        r, _ = self.run_op("simulate", {"deck": "tb.cir", "params": ["rval"], "measurements": {"gain": "dB"}}, deck=deck)
        self.assertEqual((r["measurements"]["gain"]["value"], r["measurements"]["gain"]["status"]), (None, "failed"))
        r, _ = self.run_op("hb", {"deck": "tb.cir", "tones": [1e9], "ports": {"out": {"node": "out", "r_ohm": 50}},
                                  "sweep": ["pin_dbm"]}, deck=deck)
        self.assertEqual(r["status"], "failed")
        self.assertIn("input 'sweep' must be an object, not a list", r["diagnostics"][0]["message"])
        # Control: the same request with the map of measurements runs.
        r, _ = self.run_op("simulate", {"deck": "tb.cir", "measurements": {"vend": "V"}, "timeout_s": 10}, deck=deck,
                           files=[os.path.join(FIXTURES, "measure.mt0")])
        self.assertEqual((r["status"], r["measurements"]["vend"]["value"]), ("completed", 9.817401e-01))

    def test_a_response_is_strict_json_whatever_the_operation_returns(self):
        # No number of a response may be NaN or infinity. If one is, the response says so and gives no value.
        def infinite(request):
            return {"contract": adapter.CONTRACT, "status": "completed", "tool": {"name": "Xyce", "version": "x"},
                    "input_files": None, "outputs": [], "diagnostics": [],
                    "measurements": {"x": {"value": float("inf"), "unit": "V", "status": "measured"}}}
        with mock.patch.object(adapter, "parse", infinite):
            r, _ = self.run_op("parse", {})
        self.assertEqual((r["status"], r["measurements"]), ("failed", {}))
        self.assertIn("not finite", r["diagnostics"][0]["message"])
        with mock.patch.object(adapter, "parse", lambda request: dict(infinite(request), measurements={})):
            r, _ = self.run_op("parse", {})
        self.assertEqual(r["status"], "completed")

    def test_a_measure_file_with_a_number_that_is_not_finite(self):
        with open(os.path.join(self.tmp, "top.cir.mt0"), "w") as f:
            f.write("A = nan\nB = 1.5\n")
        got = adapter.measure_files(self.tmp, "top.cir")
        self.assertEqual(got["A"][0][0], None)
        self.assertIn("not a finite number", got["A"][0][2])
        self.assertEqual(got["B"][0][:3], (1.5, "work/top.cir.mt0:2", None))


class GuardTest(unittest.TestCase):
    def test_temp_line_and_ylin_with_an_ac_analysis(self):
        deck = [("tb.cir", 1, "* tb"), ("tb.cir", 2, ".temp 85"), ("tb.cir", 3, "ylin y1 a 0 b 0 lmod"), ("tb.cir", 4, ".ac lin 10 1e9 2e9")]
        diags = adapter.guard_diagnostics(deck, "simulate")
        self.assertEqual([d["source"] for d in diags], ["tb.cir:2", "tb.cir:4"])
        self.assertIn("ignores .temp", diags[0]["message"])
        self.assertIn("open circuit", diags[1]["message"])
        self.assertEqual([d["source"] for d in adapter.guard_diagnostics(deck, "hb")], ["tb.cir:2"], "YLIN is valid in HB")

    def test_settings_come_before_the_deck(self):
        settings, err = adapter.setting_lines({"params": {"rval": "2k", "c": 1e-6}, "temp_c": -40})
        self.assertIsNone(err)
        self.assertEqual(settings, [".param c=1e-06", ".param rval=2k", ".options device temp=-40"])
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        top = os.path.join(d, "top.cir")
        adapter.write_top(top, "t", settings, [("/m.lib", "tt")], "/deck.cir")
        with open(top) as f:
            text = f.read().splitlines()
        self.assertLess(text.index(".param rval=2k"), text.index('.include "/deck.cir"'))
        self.assertEqual(adapter.setting_lines({"temp_c": "hot"})[1], "input 'temp_c' must be a finite number (degrees Celsius)")

    def test_circuit_lines_remove_analyses_and_outputs(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        with open(os.path.join(d, "sub.cir"), "w") as f:
            f.write("* sub\n")
        with open(os.path.join(d, "amp.cir"), "w") as f:
            f.write("* amp\n.include sub.cir\nr1 a b 1k\n.hb 1e9\n.options hbint numfreq=5\n.options device temp=27\n"
                    ".print hb_fd v(a)\n.step r1 list 1 2\n.end\n")
        kept, removed = adapter.circuit_lines(os.path.join(d, "amp.cir"))
        self.assertEqual(kept[1], '.include "{}"'.format(os.path.join(d, "sub.cir")))
        self.assertIn(".options device temp=27", kept)
        self.assertEqual(removed, [".hb 1e9", ".options hbint numfreq=5", ".print hb_fd v(a)", ".step r1 list 1 2"])


class HarmonicBalanceTest(unittest.TestCase):
    def test_power_per_harmonic_from_a_two_sided_spectrum(self):
        # fixtures/hb-cubic.csv: v(out) = 2 v(a) + 0.4 v(a)^3 with v(a) = 0.25 cos; rl = 50 ohm; i(vcc) = -1.5 mA.
        rows = adapter.read_hb_csv(os.path.join(FIXTURES, "hb-cubic.csv"))
        ports = [("out", {"node": "out", "ref": "0", "r_ohm": 50.0})]
        point, why = adapter.hb_point(rows, ports, {"h1": [1], "h3": [3]}, ["vcc"], [1e9])
        self.assertIsNone(why)
        a1 = 2 * 0.25 + 0.75 * 0.4 * 0.25 ** 3
        a3 = 0.25 * 0.4 * 0.25 ** 3
        self.assertAlmostEqual(point["p"]["out"]["h1"], 10 * math.log10(a1 ** 2 / 2 / 50 / 1e-3), places=9)
        self.assertAlmostEqual(point["p"]["out"]["h3"], 10 * math.log10(a3 ** 2 / 2 / 50 / 1e-3), places=6)
        self.assertAlmostEqual(point["i"]["vcc"], -1.5e-3, places=12)
        _, why = adapter.hb_point(rows, ports, {"h9": [9]}, [], [1e9])
        self.assertIn("not in the output", why)

    def test_p1db_interpolates_inside_a_converged_bracket(self):
        pts = [{"pin": p, "ok": True, "gain": {"out": g}} for p, g in ((-20, 10.0), (-10, 9.8), (0, 9.4), (5, 8.6), (10, 7.0))]
        pin, pout, why = adapter.p1db(pts, "out")
        self.assertIsNone(why)
        self.assertAlmostEqual(pin, 0 + (9.0 - 9.4) * 5 / (8.6 - 9.4))
        self.assertAlmostEqual(pout, pin + 9.0)

    def test_p1db_is_invalid_when_a_point_inside_the_bracket_failed(self):
        pts = [{"pin": p, "ok": ok, "gain": {"out": g} if ok else {}} for p, ok, g in
               ((-20, True, 10.0), (-10, True, 9.8), (0, False, None), (5, True, 8.6), (10, False, None))]
        pin, _, why = adapter.p1db(pts, "out")
        self.assertIsNone(pin)
        self.assertIn("0 dBm did not converge", why)
        # A failed point after the bracket does not matter.
        pts[2] = {"pin": 0, "ok": True, "gain": {"out": 9.4}}
        self.assertIsNotNone(adapter.p1db(pts, "out")[0])
        self.assertIn("no 1 dB compression", adapter.p1db(pts[:2], "out")[2])

    def test_hb_inputs(self):
        spec, err = adapter.hb_inputs({"tones": [1e9], "ports": {"out": {"node": "out", "r_ohm": 50}}})
        self.assertIsNone(err)
        self.assertEqual((spec["harmonics"], spec["startup"], list(spec["products"])), ([25], 10, ["h1", "h2", "h3"]))
        self.assertIn("'products' is required", adapter.hb_inputs({"tones": [1e9, 1.1e9], "ports": {"o": {"node": "o", "r_ohm": 50}}})[1])
        self.assertIn("more harmonics", adapter.hb_inputs({"tones": [1e9], "harmonics": 3, "products": {"h5": [5]},
                                                           "ports": {"o": {"node": "o", "r_ohm": 50}}})[1])
        self.assertIn("'ports' is required", adapter.hb_inputs({"tones": [1e9]})[1])


def hbt_library(d, cells=("npn13G2", "npn13G2l"), law="((temper+273)/300)**0.7"):
    """A small HBT corner library in the form of the IHP SG13G2 Xyce kit (made here, no kit text): cornerHBT.lib with
    the section hbt_typ, which sets vbic_tf and includes a model file with one subcircuit per cell. Each card takes tf
    from vbic_tf and the global temperature. Returns the path of cornerHBT.lib."""
    lib = os.path.join(d, "cornerHBT.lib")
    with open(lib, "w") as fh:
        fh.write(".LIB hbt_typ\n.param vbic_tf = 1.0\n.include sg13g2_hbt_mod.lib\n.ENDL hbt_typ\n")
    with open(os.path.join(d, "sg13g2_hbt_mod.lib"), "w") as fh:
        for cell in cells:
            fh.write(".subckt {0} c b e bn\n.param Nx=1 dtemp=0\nQ{0} c b e bn {0}_vbic dtemp=dtemp\n.model {0}_vbic npn\n"
                     "+ level = 12\n+ tf = '2.0E-13*vbic_tf*{1}'\n.ends {0}\n".format(cell, law))
        fh.write(".subckt pnpMPA c b e\nQ1 c b e pnpMPA_mod\n.model pnpMPA_mod pnp\n+ tf = 1e-11\n.ends pnpMPA\n")
    return lib


class TemperatureMethodTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.d)

    def test_dtemp_tf(self):
        d = self.d
        lib = hbt_library(d)
        with open(os.path.join(d, "core.spice"), "w") as fh:
            fh.write(".subckt core a b\nxq1 a b 0 0 npn13G2 Nx=2\nxq2 a b 0 0 npn13g2 Nx=8 m=1\nr1 a b 10\n.ends core\n")
        circuit = ['.include "%s"' % os.path.join(d, "core.spice"), "xdut n1 n2 core"]
        inputs, libs, flat, msg, err = adapter.apply_dtemp_tf({"temp_c": 125}, [(lib, "hbt_typ"), ("/x/cornerCAP.lib", "cap_typ")], circuit, d)
        self.assertIsNone(err)
        self.assertEqual(inputs["temp_c"], 27)
        self.assertIsNone(libs[0][1])
        self.assertEqual(libs[1], ("/x/cornerCAP.lib", "cap_typ"))
        text = open(libs[0][0]).read()
        k = ((125 + 273.0) / 300.0) ** 0.7
        self.assertIn("{1.0*%.6f}" % k, text)
        self.assertIn('.include "%s"' % os.path.join(d, "sg13g2_hbt_mod.lib"), text)
        self.assertIn("xq1 a b 0 0 npn13G2 Nx=2 dtemp=98", flat)
        self.assertIn("xq2 a b 0 0 npn13g2 Nx=8 m=1 dtemp=98", flat)
        self.assertIn("r1 a b 10", flat)
        self.assertIn("dtemp=98 on 2 HBT instances (npn13g2: 2)", msg)
        # unchanged at 27 C; an instance with its own dtemp is an error
        self.assertEqual(adapter.apply_dtemp_tf({"temp_c": 27}, [(lib, "hbt_typ")], circuit, d)[2], circuit)
        bad = ["xq9 a b 0 0 npn13G2 dtemp=3"]
        self.assertIn("already sets dtemp", adapter.apply_dtemp_tf({"temp_c": 125}, [(lib, "hbt_typ")], bad, d)[4])
        self.assertIn("needs the HBT corner library", adapter.apply_dtemp_tf({"temp_c": 125}, [], circuit, d)[4])

    def test_dtemp_tf_reaches_every_cell_that_takes_tf_from_vbic_tf(self):
        # The scaled vbic_tf acts on every card of the section that uses it. An instance of such a cell without dtemp
        # would have the transit time of 125 C at a junction temperature of 27 C: neither a hot nor a nominal device.
        lib = hbt_library(self.d)
        self.assertEqual(adapter.tf_cells(lib), {"npn13g2": True, "npn13g2l": True})
        circuit = ["x1 c b 0 0 npn13G2l Nx=4 ; the long device", "x2 c b 0 0", "+ npn13G2 Nx=2", "+ m=1", "xc c 0 cap_cmim w=5u l=5u",
                   "q9 c b 0 pnpMPA_mod"]
        _, _, flat, msg, err = adapter.apply_dtemp_tf({"temp_c": 125}, [(lib, "hbt_typ")], circuit, self.d)
        self.assertIsNone(err)
        self.assertEqual(flat, ["x1 c b 0 0 npn13G2l Nx=4 dtemp=98 ; the long device", "x2 c b 0 0", "+ npn13G2 Nx=2", "+ m=1 dtemp=98",
                                "xc c 0 cap_cmim w=5u l=5u", "q9 c b 0 pnpMPA_mod"])
        self.assertIn("dtemp=98 on 2 HBT instances (npn13g2: 1, npn13g2l: 1)", msg)
        self.assertIn("stay at 27 C: cap_cmim (1)", msg)

    def test_dtemp_tf_on_no_device_is_an_error(self):
        lib = hbt_library(self.d)
        # No instance of a cell of the section: the temperature would apply to no device.
        for circuit in (["r1 a b 10", "xc a 0 cap_cmim w=5u l=5u"], ["q1 c b 0 npn13G2_vbic"], ["x1 c b e pnpMPA"]):
            err = adapter.apply_dtemp_tf({"temp_c": 125}, [(lib, "hbt_typ")], circuit, self.d)[4]
            self.assertIn("applies to no device", err)
            self.assertIn("npn13g2, npn13g2l", err)
        # A card that uses vbic_tf with another temperature law: the factor of the method is not valid for it.
        other = os.path.join(self.d, "other")
        os.makedirs(other)
        lib = hbt_library(other, law="((temper+273)/300)**1.2")
        err = adapter.apply_dtemp_tf({"temp_c": 125}, [(lib, "hbt_typ")], ["x1 c b 0 0 npn13G2 Nx=4"], other)[4]
        self.assertIn("does not scale tf by ((temper+273)/300)**0.7", err)
        # Control: the same circuit with the law of the method is accepted.
        lib = hbt_library(self.d)
        self.assertIsNone(adapter.apply_dtemp_tf({"temp_c": 125}, [(lib, "hbt_typ")], ["x1 c b 0 0 npn13G2 Nx=4"], self.d)[4])


if __name__ == "__main__":
    unittest.main()
