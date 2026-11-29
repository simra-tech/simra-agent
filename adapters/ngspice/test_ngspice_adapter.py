"""Unit tests for the ngspice adapter. They do not need ngspice."""

import json
import os
import shutil
import tempfile
import unittest

import ngspice_adapter as adapter

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(HERE, "fixtures")


def read_log(name="ngspice.log"):
    with open(os.path.join(FIXTURES, name)) as f:
        return f.read().splitlines()


class ParseLogTest(unittest.TestCase):
    def test_requested_measurements(self):
        wanted = {"gain_db": "dB", "ugf_hz": "Hz", "ph_rad": "rad", "pm_raw": "rad", "pm_deg": "deg", "noise": "V"}
        m, diags = adapter.parse_log(read_log(), wanted)
        self.assertEqual(m["gain_db"], {"value": 48.3317, "unit": "dB", "status": "measured",
                                        "source": "work/ngspice.log:5"})
        self.assertEqual(m["ugf_hz"]["value"], 1.34562e7)
        self.assertEqual(m["ph_rad"]["status"], "failed")
        self.assertEqual(m["pm_raw"]["status"], "failed")
        self.assertEqual(m["noise"], {"value": None, "unit": "V", "status": "missing"})
        # A repeated name keeps the last value and gives a warning.
        self.assertEqual(m["pm_deg"]["value"], 77.0)
        self.assertTrue(any("pm_deg appears 2 times" in d["message"] for d in diags))

    def test_a_failure_after_a_value_is_failed(self):
        # fixtures/meas-last-failed.log (ngspice 47): two ac runs of an RC low-pass, each with "meas ac f3db". The
        # first gives 158.778 Hz (line 12). The second run ends below the -3 dB point, and its meas fails (line 20).
        m, diags = adapter.parse_log(read_log("meas-last-failed.log"), {"f3db": "Hz"})
        self.assertEqual((m["f3db"]["status"], m["f3db"]["value"], m["f3db"]["unit"]), ("failed", None, "Hz"))
        self.assertEqual(m["f3db"]["source"], "work/ngspice.log:20")
        self.assertIn("work/ngspice.log:12", m["f3db"]["reason"])
        self.assertTrue(any(d["severity"] == "warning" and "f3db" in d["message"] and "not used" in d["message"] for d in diags))
        # Without the map of measurements: the same.
        self.assertEqual(adapter.parse_log(read_log("meas-last-failed.log"), {})[0]["f3db"]["status"], "failed")
        # The control, fixtures/meas-last-measured.log: the same two runs in the other order. The last result counts.
        m, _ = adapter.parse_log(read_log("meas-last-measured.log"), {"f3db": "Hz"})
        self.assertEqual(m["f3db"], {"value": 158.778, "unit": "Hz", "status": "measured", "source": "work/ngspice.log:21"})

    def test_text_after_the_number_is_not_a_scale(self):
        # fixtures/value-trailers.log (ngspice 47): node a has 2 mV. The deck prints it as "v_mv = 2 mV", as
        # "v_text = 2 (millivolt)", as "v_unit = 0.002 V" and, with print, as "v(a) = 2.000000e-03".
        wanted = {"v_mv": "V", "v_text": "V", "v_unit": "V", "v(a)": "V", "vmax": "V", "vavg": "V", "trise": "s", "t50": "s", "vend": "V"}
        m, diags = adapter.parse_log(read_log("value-trailers.log"), wanted)
        for name, text in (("v_mv", "'mV'"), ("v_text", "'(millivolt)'")):
            self.assertEqual((m[name]["status"], m[name]["value"], m[name]["unit"]), ("failed", None, "V"), name)
            self.assertIn(text, m[name]["reason"])
        self.assertEqual(m["v_mv"]["source"], "work/ngspice.log:12")
        self.assertEqual([d["source"] for d in diags if d["severity"] == "warning"], ["work/ngspice.log:12", "work/ngspice.log:13"])
        # The controls. A plain number, and a number with the declared unit as its text: the value.
        self.assertEqual(m["v(a)"], {"value": 0.002, "unit": "V", "status": "measured", "source": "work/ngspice.log:15"})
        self.assertEqual(m["v_unit"], {"value": 0.002, "unit": "V", "status": "measured", "source": "work/ngspice.log:14"})
        # What "meas" prints after its value (at=, from= to=, targ= trig=) is not text of the value.
        self.assertEqual([m[n]["value"] for n in ("vmax", "vavg", "trise", "t50", "vend")],
                         [0.999955, 0.899955, 2.19721e-06, 6.93653e-07, 0.999877])
        # Without a declared unit, a text after the number is never read.
        auto, _ = adapter.parse_log(read_log("value-trailers.log"), {})
        self.assertEqual([auto[n]["status"] for n in ("v_mv", "v_text", "v_unit", "v(a)", "vmax")],
                         ["failed", "failed", "failed", "measured", "measured"])
        # Another unit than the declared one is not read either.
        self.assertEqual(adapter.parse_log(["v_unit = 0.002 V"], {"v_unit": "mV"})[0]["v_unit"]["status"], "failed")

    def test_all_values_without_request(self):
        m, _ = adapter.parse_log(read_log(), {})
        # Each name of the output: the values, and the two measurements that failed.
        self.assertEqual(sorted(m), ["gain_db", "inoise_spectrum[0]", "ph_rad", "pm_deg", "pm_raw", "ugf_hz"])
        self.assertIsNone(m["gain_db"]["unit"])
        self.assertEqual([m[n]["status"] for n in ("ph_rad", "pm_raw")], ["failed", "failed"])

    def test_without_request_a_failed_meas_is_reported_and_the_memory_report_is_not(self):
        # fixtures/meas-no-control.log (ngspice 47): a deck without a control block. ".meas tran vend" has a value,
        # ".meas tran tcross" has no crossing, and ngspice ends with its memory report ("Stack = 0 bytes.").
        lines = read_log("meas-no-control.log")
        self.assertIn("Stack = 0 bytes.", lines)
        self.assertFalse(any("DRAM" in line or "program size" in line for line in lines))
        m, diags = adapter.parse_log(lines, {})
        self.assertEqual(sorted(m), ["tcross", "vend"])
        self.assertEqual(m["tcross"], {"value": None, "unit": None, "status": "failed", "source": "work/ngspice.log:5"})
        self.assertEqual(m["vend"], {"value": 1.0, "unit": None, "status": "measured", "source": "work/ngspice.log:7"})
        self.assertFalse(any("Stack" in d["message"] or "bytes" in d["message"] for d in diags))
        # The control: with the map of measurements, the same two results, and a name that is not there is missing.
        m, _ = adapter.parse_log(read_log("meas-no-control.log"), {"vend": "V", "tcross": "s", "Stack": None, "tfall": "s"})
        self.assertEqual([(n, m[n]["status"], m[n]["value"]) for n in sorted(m)],
                         [("Stack", "missing", None), ("tcross", "failed", None), ("tfall", "missing", None), ("vend", "measured", 1.0)])

    def test_diagnostics(self):
        _, diags = adapter.parse_log(read_log(), {})
        severities = [(d["severity"], d["source"]) for d in diags]
        self.assertIn(("error", "work/ngspice.log:7"), severities)
        self.assertIn(("warning", "work/ngspice.log:11"), severities)

    def test_analysis_banner_is_not_a_value(self):
        m, _ = adapter.parse_log(["Doing analysis at TEMP = 27.000000 and TNOM = 27.000000"], {})
        self.assertEqual(m, {})


class SweepTest(unittest.TestCase):
    """fixtures/sweep.log has three ROW lines (vcm = 0.4, 0.55, 0.7). pm_deg has no value at vcm = 0.55, and
    only the last line has the key "extra"."""

    def test_table(self):
        table, sources = adapter.parse_rows(read_log("sweep.log"))
        self.assertEqual(table["sweep"], "vcm")
        self.assertEqual(table["columns"], ["idd_a", "gain_db", "pm_deg", "extra"])
        self.assertEqual(table["rows"][1], {"vcm": 0.55, "idd_a": 1.25e-4, "gain_db": 50.0, "pm_deg": None, "extra": None})
        self.assertEqual(table["rows"][2]["extra"], 1.0)
        self.assertEqual(sources, ["work/ngspice.log:4", "work/ngspice.log:7", "work/ngspice.log:9"])
        self.assertEqual(adapter.parse_rows(read_log()), (None, []))

    def test_row_values(self):
        self.assertEqual([adapter.plain_number(t) for t in ("1k", "2.5e-3", "1meg", "", "nan", "$&x", "1e999", "4kx")],
                         [1e3, 2.5e-3, 1e6, None, None, None, None, None])

    def test_min_and_max_with_the_sweep_point(self):
        m, diags = adapter.parse_log(read_log("sweep.log"), {"gain_db": "dB", "pm_deg": "deg"})
        self.assertEqual(m["gain_db.min"], {"value": 48.51, "unit": "dB", "status": "measured",
                                            "source": "work/ngspice.log:4", "at": {"vcm": 0.4}})
        self.assertEqual(m["gain_db.max"], {"value": 50.0, "unit": "dB", "status": "measured",
                                            "source": "work/ngspice.log:7", "at": {"vcm": 0.55}})
        # A point without a value: never a value, and one warning.
        self.assertEqual(m["pm_deg.min"], {"value": None, "unit": "deg", "status": "failed",
                                           "source": "work/ngspice.log:7", "at": None,
                                           "reason": "1 of 3 sweep points have no value"})
        self.assertEqual(m["pm_deg.max"]["status"], "failed")
        self.assertEqual([d["message"] for d in diags], ["pm_deg: 1 of 3 sweep points have no value"])
        # A wanted ROW column is not a missing scalar; columns that are not wanted are not reported.
        self.assertEqual(sorted(m), ["gain_db.max", "gain_db.min", "pm_deg.max", "pm_deg.min"])

    def test_all_columns_without_request(self):
        m, diags = adapter.parse_log(read_log("sweep.log"), {})
        self.assertEqual(sorted(m), ["extra.max", "extra.min", "gain", "gain_db.max", "gain_db.min", "idd_a.max",
                                     "idd_a.min", "pm_deg.max", "pm_deg.min"])
        self.assertIsNone(m["idd_a.max"]["unit"])
        self.assertEqual(m["idd_a.max"]["at"], {"vcm": 0.7})
        self.assertEqual(m["extra.min"]["status"], "failed")
        self.assertIn("extra: 2 of 3 sweep points have no value", [d["message"] for d in diags])

    def test_scalar_and_column_are_independent(self):
        log = read_log("sweep.log") + ["gain_db = 4.7e+01"]
        m, _ = adapter.parse_log(log, {"gain_db": "dB", "noise": "V"})
        self.assertEqual(m["gain_db"]["value"], 47.0)
        self.assertEqual(m["gain_db.min"]["value"], 48.51)
        self.assertEqual(m["noise"]["status"], "missing")


class ClosureTest(unittest.TestCase):
    def test_include_tree(self):
        root = os.path.join(FIXTURES, "tree")
        c = adapter.Closure(root)
        c.add_netlist(os.path.join(root, "deck.spice"), "deck", "include")
        self.assertEqual([(f["path"], f["role"]) for f in c.files],
                         [("deck.spice", "deck"), ("sub/a.spice", "include"), ("b.spice", "include"),
                          ("models.lib", "include")])
        self.assertEqual(c.missing, ["missing.spice (from deck.spice)"])
        self.assertEqual(c.files[0]["sha256"], adapter.sha256(os.path.join(root, "deck.spice")))

    def test_sourcepath_of_spiceinit(self):
        # ngspice finds ".lib models.lib" in a directory that .spiceinit adds to sourcepath.
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        os.makedirs(os.path.join(d, "pdk", "models"))
        with open(os.path.join(d, "pdk", "models", "models.lib"), "w") as f:
            f.write("* models\n")
        with open(os.path.join(d, ".spiceinit"), "w") as f:
            f.write("setcs sourcepath = ( $sourcepath $SIMRA_TEST_PDK/models )\n")
        with open(os.path.join(d, "deck.spice"), "w") as f:
            f.write(".lib models.lib tt\n")
        os.environ["SIMRA_TEST_PDK"] = os.path.join(d, "pdk")
        self.addCleanup(os.environ.pop, "SIMRA_TEST_PDK")
        self.assertEqual(adapter.sourcepath(os.path.join(d, ".spiceinit")), [os.path.join(d, "pdk", "models")])
        c = adapter.Closure(d, adapter.sourcepath(os.path.join(d, ".spiceinit")))
        c.add_netlist(os.path.join(d, "deck.spice"), "deck", "include")
        self.assertEqual(c.missing, [])
        self.assertEqual([f["role"] for f in c.files], ["deck", "include"])

    def test_root_through_a_link(self):
        # On macOS the temporary directory /var/folders is a link to /private/var/folders.
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        os.makedirs(os.path.join(d, "real"))
        os.symlink(os.path.join(d, "real"), os.path.join(d, "link"))
        root = os.path.join(d, "link")
        with open(os.path.join(root, "deck.spice"), "w") as f:
            f.write("* deck\n.option rshunt=5e5\n")
        c = adapter.Closure(root)
        c.add_netlist(os.path.join(root, "deck.spice"), "deck", "include")
        self.assertEqual([f["path"] for f in c.files], ["deck.spice"])
        self.assertEqual([w["source"] for w in adapter.lint_netlist(os.path.join(root, "deck.spice"), root)], ["deck.spice:2"])


class LintTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        # No .spiceinit of the machine: HOME and SPICE_USERINIT_DIR are an empty directory.
        self.saved = {k: os.environ.get(k) for k in ("HOME", "SPICE_USERINIT_DIR")}
        os.environ["HOME"] = self.root
        os.environ.pop("SPICE_USERINIT_DIR", None)

    def tearDown(self):
        shutil.rmtree(self.root)
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def write(self, name, text):
        os.makedirs(os.path.dirname(os.path.join(self.root, name)) or self.root, exist_ok=True)
        with open(os.path.join(self.root, name), "w") as f:
            f.write(text)

    def lint(self, files):
        return adapter.lint({"contract": adapter.CONTRACT, "operation": "lint", "root": self.root,
                             "inputs": {"files": files}})

    def test_options_that_add_elements(self):
        lines = ["* tb", ".option rshunt=5e5", ".options gmin=1e-12 reltol=1e-4", ".control",
                 "option gmin=1n cshunt=1f", ".endc", "* .option rshunt=1"]
        d = adapter.lint_lines(lines, "tb.spice")
        self.assertEqual([x["source"] for x in d], ["tb.spice:2", "tb.spice:5", "tb.spice:5"])
        self.assertIn("connects a 500 kΩ resistor from each node to ground", d[0]["message"])
        self.assertIn("a conductance of 1 nS", d[1]["message"])
        self.assertIn("a 1 fF capacitor", d[2]["message"])
        self.assertTrue(all(x["severity"] == "warning" for x in d))

    def test_spice_numbers(self):
        self.assertEqual([adapter.spice_number(t) for t in ("5e5", "500k", "1meg", "2.2Meg", "1m", "x")],
                         [5e5, 5e5, 1e6, 2.2e6, 1e-3, None])

    def test_lint_follows_design_includes(self):
        self.write("tb.spice", '* tb\n.include "sub/opts.inc"\n.lib /pdk/models.lib tt\n')
        self.write("sub/opts.inc", "* opts\n.option rshunt=1meg\n")
        r = self.lint(["tb.spice"])
        self.assertEqual(r["status"], "completed")
        self.assertEqual([(x["severity"], x["source"]) for x in r["diagnostics"]],
                         [("warning", os.path.join("sub", "opts.inc") + ":2")])
        # The files that lint read, with their hashes. A library outside the design root is not read.
        self.assertTrue(r["input_files"]["complete"])
        self.assertEqual([(f["path"], f["role"]) for f in r["input_files"]["files"]],
                         [("tb.spice", "deck"), (os.path.join("sub", "opts.inc"), "include")])
        self.assertEqual(r["input_files"]["files"][0]["sha256"], adapter.sha256(os.path.join(self.root, "tb.spice")))

    def test_lint_fails_when_a_file_is_not_found(self):
        # A named file that is not there: lint cannot say that the netlists have no warning.
        self.write("tb.spice", '* tb\n.option rshunt=5e5\n')
        r = self.lint(["tb.spice", "nope.spice"])
        self.assertEqual(r["status"], "failed")
        self.assertFalse(r["input_files"]["complete"])
        self.assertEqual([f["path"] for f in r["input_files"]["files"]], ["tb.spice"])
        self.assertEqual([(x["severity"], x["source"]) for x in r["diagnostics"]], [("warning", "tb.spice:2"), ("error", "adapter")])
        self.assertIn("file not found: nope.spice", r["diagnostics"][1]["message"])

    def test_lint_fails_when_an_include_is_not_found(self):
        self.write("top.spice", '* top\n.include "absent.inc"\n.include "sub/there.inc"\n')
        self.write("sub/there.inc", "* there\n")
        r = self.lint(["top.spice"])
        self.assertEqual(r["status"], "failed")
        self.assertFalse(r["input_files"]["complete"])
        self.assertEqual([f["path"] for f in r["input_files"]["files"]], ["top.spice", os.path.join("sub", "there.inc")])
        errors = [x for x in r["diagnostics"] if x["severity"] == "error"]
        self.assertEqual([x["source"] for x in errors], ["top.spice:2"])
        self.assertIn("absent.inc", errors[0]["message"])

    def test_lint_finds_an_include_as_ngspice_does(self):
        # The controls: a name relative to the design root (ngspice reads it through NGSPICE_INPUT_DIR), and a library
        # in a directory that .spiceinit adds to sourcepath (a PDK file: found, not read).
        self.write("tb/tb.spice", '* tb\n.include "lib/opts.inc"\n.lib models.lib tt\n')
        self.write("lib/opts.inc", "* opts\n.option cshunt=1f\n")
        pdk = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, pdk)
        with open(os.path.join(pdk, "models.lib"), "w") as f:
            f.write("* models\n.option rshunt=1\n")
        with open(os.path.join(pdk, ".spiceinit"), "w") as f:
            f.write("setcs sourcepath = ( $sourcepath {} )\n".format(pdk))
        os.environ["SPICE_USERINIT_DIR"] = pdk
        r = self.lint([os.path.join("tb", "tb.spice")])
        self.assertEqual((r["status"], r["input_files"]["complete"]), ("completed", True))
        self.assertEqual([f["path"] for f in r["input_files"]["files"]], [os.path.join("tb", "tb.spice"), os.path.join("lib", "opts.inc")])
        self.assertEqual([x["source"] for x in r["diagnostics"]], [os.path.join("lib", "opts.inc") + ":2"])

    def test_lint_needs_files(self):
        self.assertEqual(self.lint("tb.spice")["status"], "failed")


class SimulateInputTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.work = os.path.join(self.root, "work")
        os.mkdir(self.work)

    def tearDown(self):
        shutil.rmtree(self.root)
        os.environ.pop("SIMRA_TEST_LIBDIR", None)

    def request(self, inputs):
        return {"contract": adapter.CONTRACT, "experiment": "t", "operation": "simulate", "root": self.root,
                "work_dir": self.work, "inputs": inputs}

    def test_missing_deck_is_a_failed_run(self):
        r = adapter.simulate(self.request({"deck": "nope.spice"}))
        self.assertEqual(r["status"], "failed")
        self.assertIn("deck not found", r["diagnostics"][0]["message"])

    def test_missing_library_is_a_failed_run(self):
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* tb\n")
        os.environ["SIMRA_TEST_LIBDIR"] = "/nonexistent"
        r = adapter.simulate(self.request({"deck": "tb.spice", "libs": [{"path": "$SIMRA_TEST_LIBDIR/x.lib",
                                                                          "section": "tt"}]}))
        self.assertEqual(r["status"], "failed")
        self.assertIn("/nonexistent/x.lib", r["diagnostics"][0]["message"])

    def test_a_run_that_does_not_start_keeps_the_requested_measurements(self):
        wanted = {"gain": "dB", "ugf": "Hz", "count": None}
        # The deck is not there: each requested name is in the response, without a value, and the input list is not complete.
        r = adapter.simulate(self.request({"deck": "nope.spice", "measurements": wanted}))
        self.assertEqual(r["status"], "failed")
        self.assertEqual(sorted(r["measurements"]), ["count", "gain", "ugf"])
        self.assertEqual(r["measurements"]["gain"], {"value": None, "unit": "dB", "status": "failed",
                                                     "reason": "the run did not start: deck not found: nope.spice"})
        self.assertEqual(r["measurements"]["count"]["unit"], None)
        self.assertEqual(r["input_files"], {"files": [], "complete": False})
        # A library is not there: the deck that was found is in the list with its hash.
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* tb\n")
        r = adapter.simulate(self.request({"deck": "tb.spice", "libs": [{"path": "no.lib", "section": "tt"}], "measurements": wanted}))
        self.assertEqual((r["status"], r["measurements"]["ugf"]["status"], r["measurements"]["ugf"]["unit"]), ("failed", "failed", "Hz"))
        self.assertFalse(r["input_files"]["complete"])
        self.assertEqual([(f["path"], f["role"], f["sha256"]) for f in r["input_files"]["files"]],
                         [("tb.spice", "deck", adapter.sha256(os.path.join(self.root, "tb.spice")))])
        # A wrong input, and ngspice that does not start: the names are there too.
        r = adapter.simulate(self.request({"deck": "tb.spice", "temp_c": "hot", "measurements": wanted}))
        self.assertEqual([(n, m["status"], m["value"]) for n, m in sorted(r["measurements"].items())],
                         [("count", "failed", None), ("gain", "failed", None), ("ugf", "failed", None)])
        path = os.environ["PATH"]
        os.environ["PATH"] = os.path.join(self.root, "no-such-dir")
        try:
            r = adapter.simulate(self.request({"deck": "tb.spice", "measurements": wanted}))
        finally:
            os.environ["PATH"] = path
        self.assertEqual((r["status"], r["measurements"]["gain"]["status"]), ("failed", "failed"))
        self.assertIn("could not start ngspice", r["measurements"]["gain"]["reason"])
        # The deck is the first file. In a tool image the list also has the files of the PDK that ngspice reads at
        # its start (.spiceinit, the OSDI models); they are outside the design root, with absolute paths.
        paths = [f["path"] for f in r["input_files"]["files"]]
        self.assertEqual(paths[0], "tb.spice")
        self.assertTrue(all(os.path.isabs(p) for p in paths[1:]), paths)
        # Without the map of measurements a failed start has no measurement, as before.
        self.assertEqual(adapter.simulate(self.request({"deck": "nope.spice"}))["measurements"], {})
        # The control: the run that starts gives the value and a complete input list.
        self.fake_ngspice("echo 'gain = 46.1'\n")
        r = adapter.simulate(self.request({"deck": "tb.spice", "measurements": wanted}))
        self.assertEqual((r["status"], r["input_files"]["complete"]), ("completed", True))
        self.assertEqual(r["measurements"]["gain"], {"value": 46.1, "unit": "dB", "status": "measured", "source": "work/ngspice.log:1"})
        self.assertEqual(r["measurements"]["ugf"], {"value": None, "unit": "Hz", "status": "missing"})

    def test_simulate_warns_about_options(self):
        # A stand-in for ngspice that prints one value: the test does not need ngspice.
        bin_dir = os.path.join(self.root, "bin")
        os.mkdir(bin_dir)
        with open(os.path.join(bin_dir, "ngspice"), "w") as f:
            f.write("#!/bin/sh\necho 'gain_db = 46.1'\necho \"input_dir = $NGSPICE_INPUT_DIR\"\n")
        os.chmod(os.path.join(bin_dir, "ngspice"), 0o755)
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* tb\n.option rshunt=5e5\n")
        path = os.environ["PATH"]
        os.environ["PATH"] = bin_dir + os.pathsep + path
        try:
            r = adapter.simulate(self.request({"deck": "tb.spice", "measurements": {"gain_db": "dB"}}))
        finally:
            os.environ["PATH"] = path
        self.assertEqual(r["status"], "completed")
        self.assertEqual(r["measurements"]["gain_db"]["value"], 46.1)
        # Includes relative to the design root are found, as in the input hashes.
        with open(os.path.join(self.work, "ngspice.log")) as log:
            self.assertEqual(log.read().splitlines()[1], "input_dir = " + os.path.realpath(self.root))
        self.assertEqual([(d["severity"], d["source"]) for d in r["diagnostics"]], [("warning", "tb.spice:2")])


    def fake_ngspice(self, script):
        """A stand-in for ngspice on PATH, for this test only."""
        bin_dir = os.path.join(self.root, "bin")
        os.mkdir(bin_dir)
        with open(os.path.join(bin_dir, "ngspice"), "w") as f:
            f.write("#!/bin/sh\n" + script)
        os.chmod(os.path.join(bin_dir, "ngspice"), 0o755)
        path = os.environ["PATH"]
        os.environ["PATH"] = bin_dir + os.pathsep + path
        self.addCleanup(os.environ.__setitem__, "PATH", path)

    def test_params_and_temp_follow_the_include(self):
        self.fake_ngspice("cat '{}'\n".format(os.path.join(FIXTURES, "sweep.log")))
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* tb\n.param cl=1p\n.temp 27\n")
        r = adapter.simulate(self.request({"deck": "tb.spice", "temp_c": -40,
                                           "params": {"vdd": 1.2, "cl": "2p", "vcm": "{vdd/2}", "n": 3}}))
        self.assertEqual(r["status"], "completed")
        with open(os.path.join(self.work, "top.cir")) as f:
            body = f.read().splitlines()
        self.assertEqual(body[1:], ['.include "{}"'.format(os.path.realpath(os.path.join(self.root, "tb.spice"))),
                                    ".param cl=2p", ".param n=3", ".param vcm={vdd/2}", ".param vdd=1.2", ".temp -40",
                                    ".end"])
        # The sweep table is a hashed output.
        with open(os.path.join(self.work, "sweep.json")) as f:
            table = json.load(f)
        self.assertEqual(table, adapter.parse_rows(read_log("sweep.log"))[0])
        self.assertIn("work/sweep.json", [o["path"] for o in r["outputs"]])
        self.assertEqual(r["measurements"]["gain_db.min"]["at"], {"vcm": 0.4})

    def test_no_sweep_table_without_rows(self):
        self.fake_ngspice("echo 'gain_db = 46.1'\n")
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* tb\n")
        r = adapter.simulate(self.request({"deck": "tb.spice"}))
        self.assertEqual(r["status"], "completed")
        self.assertFalse(os.path.exists(os.path.join(self.work, "sweep.json")))
        with open(os.path.join(self.work, "top.cir")) as f:
            self.assertEqual(f.read().splitlines()[-1], ".end")

    def simulate_log(self, name):
        """simulate with a stand-in for ngspice that prints fixtures/<name>.log and exits with code 0."""
        work = os.path.join(self.root, "work-" + name)
        os.mkdir(work)
        bin_dir = os.path.join(self.root, "bin-" + name)
        os.mkdir(bin_dir)
        with open(os.path.join(bin_dir, "ngspice"), "w") as f:
            f.write("#!/bin/sh\ncat '{}'\n".format(os.path.join(FIXTURES, name + ".log")))
        os.chmod(os.path.join(bin_dir, "ngspice"), 0o755)
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* tb\n")
        path = os.environ["PATH"]
        os.environ["PATH"] = bin_dir + os.pathsep + path
        try:
            return adapter.simulate(dict(self.request({"deck": "tb.spice", "measurements": {"v(a)": "V"}}), work_dir=work))
        finally:
            os.environ["PATH"] = path

    def test_an_aborted_analysis_is_a_failed_run(self):
        # fixtures/op-aborted.log (ngspice 47): two ideal voltage sources on one node, "op" and "quit" in the control
        # block. ngspice prints "op simulation(s) aborted" and exits with code 0.
        r = self.simulate_log("op-aborted")
        self.assertEqual(r["status"], "failed")
        self.assertEqual((r["diagnostics"][0]["severity"], r["diagnostics"][0]["source"]), ("error", "work/ngspice.log:29"))
        self.assertIn("op simulation(s) aborted", r["diagnostics"][0]["message"])
        self.assertEqual((r["measurements"]["v(a)"]["value"], r["measurements"]["v(a)"]["status"]), (None, "missing"))
        # fixtures/op-aborted-second.log: the first "op" gives v(a) = 1 V, the second "op" is aborted, and the log
        # has the one value line. The run fails: the value is not of the last analysis.
        r = self.simulate_log("op-aborted-second")
        self.assertEqual(r["status"], "failed")
        self.assertIn("op simulation(s) aborted", r["diagnostics"][0]["message"])
        # The control, fixtures/op-gmin-stepping.log: Newton fails, dynamic gmin stepping finds the operating point.
        # A fallback that converges is a completed run with its value.
        r = self.simulate_log("op-gmin-stepping")
        self.assertEqual(r["status"], "completed")
        self.assertEqual(r["measurements"]["v(a)"], {"value": 0.8699682, "unit": "V", "status": "measured", "source": "work/ngspice.log:14"})
        self.assertEqual([d for d in r["diagnostics"] if d["severity"] == "error"], [])

    def test_bad_params_and_temp_are_a_failed_run(self):
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* tb\n")
        for inputs, message in (({"params": [1]}, "input 'params' must be an object"),
                                ({"params": {"cl": None}}, "the value of 'cl' must be a finite number"),
                                ({"params": {"cl": True}}, "the value of 'cl' must be a finite number"),
                                ({"params": {"cl": float("inf")}}, "the value of 'cl' must be a finite number"),
                                ({"params": {"cl": "1p\n.option rshunt=1"}}, "one-line string"),
                                ({"params": {"c l": 1}}, "'c l' is not a parameter name"),
                                ({"temp_c": "27"}, "input 'temp_c' must be a finite number"),
                                ({"temp_c": float("nan")}, "input 'temp_c' must be a finite number")):
            r = adapter.simulate(self.request(dict(inputs, deck="tb.spice")))
            self.assertEqual(r["status"], "failed", inputs)
            self.assertIn(message, r["diagnostics"][0]["message"])
            self.assertFalse(os.path.exists(os.path.join(self.work, "top.cir")))


class MalformedInputTest(unittest.TestCase):
    """A request with a valid envelope and an input of the wrong type: the adapter writes a response with the status
    "failed" and a message that names the input, and exits with code 0. The exit code is not 0 for a fault of the adapter only."""

    def setUp(self):
        self.root = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        os.mkdir(os.path.join(self.root, "bin"))
        with open(os.path.join(self.root, "bin", "ngspice"), "w") as f:
            f.write("#!/bin/sh\necho 'gain = 46.1'\n")
        os.chmod(os.path.join(self.root, "bin", "ngspice"), 0o755)
        for name in ("tb.spice", "corner.lib"):
            with open(os.path.join(self.root, name), "w") as f:
                f.write("* {}\n".format(name))
        path = os.environ["PATH"]
        os.environ["PATH"] = os.path.join(self.root, "bin") + os.pathsep + path
        self.addCleanup(os.environ.__setitem__, "PATH", path)
        self.count = 0

    def call(self, operation, inputs):
        """Run the adapter as the runner does: (exit code, the response or None when the adapter wrote none)."""
        self.count += 1
        base = os.path.join(self.root, "run{}".format(self.count))
        os.makedirs(os.path.join(base, "work"))
        request = {"contract": adapter.CONTRACT, "experiment": "t", "operation": operation, "root": self.root,
                   "work_dir": os.path.join(base, "work"), "response_path": os.path.join(base, "response.json"), "inputs": inputs}
        with open(os.path.join(base, "request.json"), "w") as f:
            json.dump(request, f)
        code = adapter.main(["ngspice_adapter.py", os.path.join(base, "request.json")])
        if not os.path.exists(request["response_path"]):
            return code, None
        with open(request["response_path"]) as f:
            return code, json.load(f)

    def test_an_input_of_the_wrong_type_is_a_failed_run_with_a_response(self):
        lib = {"path": "corner.lib", "section": "tt"}
        cases = (
            ("simulate", {"deck": "tb.spice", "measurements": ["gain"]}, "input 'measurements' must be an object"),
            ("simulate", {"deck": "tb.spice", "measurements": 7}, "input 'measurements' must be an object"),
            ("simulate", {"deck": "tb.spice", "measurements": {"gain": 7}}, "input 'measurements' must be an object"),
            ("simulate", {"deck": "tb.spice", "libs": 7}, "input 'libs' must be a list"),
            ("simulate", {"deck": "tb.spice", "libs": {"path": "corner.lib"}}, "input 'libs' must be a list"),
            ("simulate", {"deck": "tb.spice", "libs": ["corner.lib"]}, "input 'libs': entry 1"),
            ("simulate", {"deck": "tb.spice", "libs": [lib, {"path": 7}]}, "input 'libs': entry 2"),
            ("simulate", {"deck": "tb.spice", "libs": [{"path": "corner.lib", "section": 7}]}, "input 'libs': entry 1"),
            ("simulate", ["tb.spice"], "the inputs of the request must be an object"),
            ("operating_point", {"deck": "tb.spice", "libs": [{"section": "tt"}]}, "input 'libs': entry 1"),
            ("operating_point", 7, "the inputs of the request must be an object"),
            ("lint", "tb.spice", "the inputs of the request must be an object"),
            ("monte_carlo", {"deck": "tb.spice", "libs": "corner.lib", "measurements": {"gain": "dB"}}, "input 'libs' must be a list"),
            ("device_limits", {"deck": "tb.spice", "libs": [7]}, "input 'libs': entry 1"),
        )
        for operation, inputs, message in cases:
            with self.subTest(operation=operation, inputs=inputs):
                code, r = self.call(operation, inputs)
                self.assertEqual(code, 0)
                self.assertEqual(r["status"], "failed")
                self.assertEqual([d["severity"] for d in r["diagnostics"]], ["error"])
                self.assertIn(message, r["diagnostics"][0]["message"])
        # A list of names in the place of the map: each name is in the response, without a value.
        _, r = self.call("simulate", {"deck": "tb.spice", "measurements": ["gain", "ugf"]})
        self.assertEqual(sorted(r["measurements"]), ["gain", "ugf"])
        self.assertEqual((r["measurements"]["gain"]["value"], r["measurements"]["gain"]["unit"], r["measurements"]["gain"]["status"]),
                         (None, None, "failed"))
        # The control: the same request with the inputs of the right types gives the value.
        code, r = self.call("simulate", {"deck": "tb.spice", "libs": [lib, {"path": "corner.lib"}], "measurements": {"gain": "dB", "n": None}})
        self.assertEqual((code, r["status"]), (0, "completed"))
        self.assertEqual(r["measurements"]["gain"], {"value": 46.1, "unit": "dB", "status": "measured", "source": "work/ngspice.log:1"})

    def test_a_fault_of_the_adapter_is_not_a_failed_run(self):
        # The control of the other side: an error in the adapter itself is not reported as a wrong input. It leaves
        # no response, and the runner records the run as an error.
        def broken(request):
            raise RuntimeError("a fault of the adapter")
        saved = adapter.simulate
        adapter.simulate = broken
        self.addCleanup(setattr, adapter, "simulate", saved)
        with self.assertRaises(RuntimeError):
            self.call("simulate", {"deck": "tb.spice"})
        self.assertFalse(os.path.exists(os.path.join(self.root, "run1", "response.json")))


class OperatingPointTest(unittest.TestCase):
    """The show tables in fixtures/op-*.log are from ngspice 47: the OTA of evals/ota-sizing at ss, IHP SG13CMOS5L
    (PSP, VCM = 0.55 V) and SKY130 (BSIM4, VCM = 1.0 V)."""

    def setUp(self):
        self.root = os.path.realpath(tempfile.mkdtemp())  # macOS: /var/folders is a link
        self.work = os.path.join(self.root, "work")
        os.mkdir(self.work)
        self.saved = {k: os.environ.get(k) for k in ("PATH", "PDK", "SIMRA_TECHNOLOGY_DIR")}
        os.environ.pop("SIMRA_TECHNOLOGY_DIR", None)

    def tearDown(self):
        shutil.rmtree(self.root)
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def pack(self, pdk):
        return adapter.find_technology(None, pdk)[1]["ngspice"]["operating_point"]

    def show(self, name, pdk):
        op = self.pack(pdk)
        with open(os.path.join(FIXTURES, name)) as f:
            return adapter.parse_show(f.read().splitlines(), op["device_letter"], op["params"])

    def test_the_packs_of_the_repository(self):
        self.assertEqual(adapter.find_technology(None, "ihp-sg13cmos5l")[1]["name"], "ihp-sg13")
        self.assertEqual(adapter.find_technology(None, "ihp-sg13g2")[1]["name"], "ihp-sg13")
        self.assertEqual(adapter.find_technology(None, "sky130A")[1]["name"], "sky130")
        self.assertEqual(adapter.find_technology("sky130", "ihp-sg13g2")[1]["name"], "sky130")
        _, _, error = adapter.find_technology(None, "gf180mcuD")
        self.assertIn("no technology pack for PDK 'gf180mcuD'", error)
        self.assertIn("sky130 (sky130A, sky130B)", error)
        # The input technology is the pack name or one of its PDK names.
        self.assertEqual(adapter.find_technology("sky130A", "ihp-sg13g2")[1]["name"], "sky130")
        self.assertEqual(adapter.find_technology("ihp-sg13cmos5l", None)[1]["name"], "ihp-sg13")
        _, _, error = adapter.find_technology("sky130X", "sky130A")
        self.assertIn("no technology pack 'sky130X'", error)
        for pdk in ("ihp-sg13g2", "sky130A"):
            self.assertEqual(sorted(self.pack(pdk)["params"]), sorted(adapter.OP_QUANTITIES))

    def test_psp_show_table(self):
        devices, warnings = self.show("op-psp.log", "ihp-sg13cmos5l")
        self.assertEqual(warnings, [])
        self.assertEqual([d["device"] for d in devices], ["xdut.xm" + n for n in "76432158"])
        xm5 = devices[6]["values"]
        self.assertEqual((xm5["vds"], xm5["vdsat"], xm5["id"]), (0.139311, 0.190882, 1.85412e-05))
        vov, margin, region = adapter.classify(xm5)
        self.assertEqual(region, "triode")
        self.assertAlmostEqual(margin, 0.139311 - 0.190882)
        self.assertAlmostEqual(vov, 0.466599 - 0.285853)
        self.assertEqual([adapter.classify(d["values"])[2] for d in devices].count("saturation"), 7)

    def test_bsim4_show_table(self):
        devices, warnings = self.show("op-bsim4.log", "sky130A")
        self.assertEqual(warnings, [])
        self.assertEqual(len(devices), 8)
        self.assertEqual({adapter.classify(d["values"])[2] for d in devices}, {"saturation"})
        self.assertEqual(sorted(devices[0]["values"]), sorted(adapter.OP_QUANTITIES))

    def test_regions_use_magnitudes(self):
        pmos = {"vgs": -0.5, "vth": -0.4, "vds": -0.05, "vdsat": -0.1}
        self.assertEqual(adapter.classify(pmos)[2], "triode")
        self.assertEqual(adapter.classify(dict(pmos, vgs=-0.3))[2], "subthreshold")
        self.assertEqual(adapter.classify(dict(pmos, vds=-0.5))[2], "saturation")
        self.assertEqual(adapter.classify({"vgs": 0.5}), (None, None, None))

    def test_a_name_without_path_gives_a_warning(self):
        lines = ["device m.xverylongname_abcdefgh", "model sky130_fd_pr__nfet_", "vgs 0.7", "vth 0.5", "vds 0.1",
                 "vdsat 0.2", "id 1e-6", "gm 1e-5", "gds 1e-7"]
        devices, warnings = adapter.parse_show(lines, "m", self.pack("sky130A")["params"])
        self.assertEqual(devices[0]["device"], "m.xverylongname_abcdefgh")
        self.assertIn("shortened", warnings[0])

    def test_operating_point_removes_the_analyses(self):
        os.mkdir(os.path.join(self.root, "tb"))
        with open(os.path.join(self.root, "ota.spice"), "w") as f:
            f.write("* ota\n")
        with open(os.path.join(self.root, "tb", "tb.spice"), "w") as f:
            f.write("* tb\n.include \"../ota.spice\"\n.param vcm=0.55\nVinp inp 0 dc {vcm} ac 1\n.op\n"
                    ".ac dec 10 1 1G\n.meas ac gain max vdb(out)\n.control\nac dec 10 1 1G\nmeas ac g max vdb(out)\n"
                    ".endc\n.options gmin=1e-12\n.end\n")
        bin_dir = os.path.join(self.root, "bin")
        os.mkdir(bin_dir)
        with open(os.path.join(bin_dir, "ngspice"), "w") as f:
            f.write("#!/bin/sh\ncat '{}'\n".format(os.path.join(FIXTURES, "op-psp.log")))
        os.chmod(os.path.join(bin_dir, "ngspice"), 0o755)
        os.environ["PATH"] = bin_dir + os.pathsep + os.environ["PATH"]
        os.environ["PDK"] = "ihp-sg13cmos5l"
        r = adapter.operating_point({"contract": adapter.CONTRACT, "experiment": "t", "operation": "operating_point",
                                     "root": self.root, "work_dir": self.work, "inputs": {"deck": "tb/tb.spice"}})
        self.assertEqual(r["status"], "completed")
        self.assertEqual(r["tool"]["technology"], "ihp-sg13")
        with open(os.path.join(self.work, "op.cir")) as f:
            body = f.read().splitlines()
        self.assertEqual(body[1:5], ["* tb", '.include "{}"'.format(os.path.join(self.root, "tb", "../ota.spice")),
                                     ".param vcm=0.55", "Vinp inp 0 dc {vcm} ac 1"])
        self.assertEqual(body[5:], [".options gmin=1e-12", ".control", "op", "set width=10000",
                                    "show n : vgs vth vds vdss ids gm gds", ".endc", ".end"])
        self.assertEqual(len(r["measurements"]), 8 * 9)
        self.assertEqual(r["measurements"]["xdut.xm5.vdsat"], {"value": 0.190882, "unit": "V", "status": "measured",
                                                                "source": "work/ngspice.log"})
        warnings = [d["message"] for d in r["diagnostics"] if d["severity"] == "warning"]
        self.assertEqual(warnings, ["xdut.xm5 is in triode: vov = 0.181 V, vds = 0.139 V, vdsat = 0.191 V, margin = -0.052 V"])
        self.assertIn("technology", [f["role"] for f in r["input_files"]["files"]])
        self.assertIn("work/operating_point.json", [o["path"] for o in r["outputs"]])

    def op_request(self, inputs):
        """A bench with a bias parameter and a stand-in for ngspice that prints fixtures/op-psp.log."""
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* tb\n.param vcm=0.55\n.temp 27\nVinp inp 0 dc {vcm}\n.end\n")
        bin_dir = os.path.join(self.root, "bin")
        if not os.path.isdir(bin_dir):
            os.mkdir(bin_dir)
            with open(os.path.join(bin_dir, "ngspice"), "w") as f:
                f.write("#!/bin/sh\ncat '{}'\n".format(os.path.join(FIXTURES, "op-psp.log")))
            os.chmod(os.path.join(bin_dir, "ngspice"), 0o755)
            os.environ["PATH"] = bin_dir + os.pathsep + os.environ["PATH"]
        os.environ["PDK"] = "ihp-sg13cmos5l"
        return {"contract": adapter.CONTRACT, "experiment": "t", "operation": "operating_point", "root": self.root,
                "work_dir": self.work, "inputs": dict(inputs, deck="tb.spice")}

    def test_operating_point_at_the_params_and_the_temperature_of_the_request(self):
        r = adapter.operating_point(self.op_request({"params": {"vcm": 0.9, "cl": "2p"}, "temp_c": 125}))
        self.assertEqual(r["status"], "completed")
        with open(os.path.join(self.work, "op.cir")) as f:
            body = f.read().splitlines()
        # After the circuit lines, as in simulate: ngspice uses the last .param and the last .temp line.
        self.assertEqual(body[1:], ["* tb", ".param vcm=0.55", ".temp 27", "Vinp inp 0 dc {vcm}", ".param cl=2p",
                                    ".param vcm=0.9", ".temp 125", ".control", "op", "set width=10000",
                                    "show n : vgs vth vds vdss ids gm gds", ".endc", ".end"])
        self.assertEqual(len(r["measurements"]), 8 * 9)
        # The control: without params and temp_c the deck has its own values only.
        r = adapter.operating_point(self.op_request({}))
        self.assertEqual(r["status"], "completed")
        with open(os.path.join(self.work, "op.cir")) as f:
            body = f.read().splitlines()
        self.assertEqual(body[1:6], ["* tb", ".param vcm=0.55", ".temp 27", "Vinp inp 0 dc {vcm}", ".control"])

    def test_operating_point_refuses_bad_params_and_temp(self):
        for inputs, message in (({"params": [1]}, "input 'params' must be an object"),
                                ({"params": {"vcm": None}}, "the value of 'vcm' must be a finite number"),
                                ({"temp_c": "125"}, "input 'temp_c' must be a finite number")):
            r = adapter.operating_point(self.op_request(inputs))
            self.assertEqual(r["status"], "failed", inputs)
            self.assertIn(message, r["diagnostics"][0]["message"])
            self.assertFalse(os.path.exists(os.path.join(self.work, "op.cir")))

    def test_operating_point_without_a_pack(self):
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* tb\n")
        os.environ["PDK"] = "gf180mcuD"
        r = adapter.operating_point({"root": self.root, "work_dir": self.work, "inputs": {"deck": "tb.spice"}})
        self.assertEqual(r["status"], "failed")
        self.assertIn("no technology pack for PDK 'gf180mcuD'", r["diagnostics"][0]["message"])


if __name__ == "__main__":
    unittest.main()
