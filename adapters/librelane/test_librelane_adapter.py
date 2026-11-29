"""Tests of the LibreLane run reader, the comparison of two runs and the request checks of the replay.
The run directories are made in a temporary directory: small files with the structure of a LibreLane run."""

import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)

import librelane_adapter  # noqa: E402
import librelane_run as reader  # noqa: E402

FIX = os.path.join(os.path.dirname(HERE), "openroad", "fixtures")
CORNERS = ["nom_fast_1p32V_m40C", "nom_slow_1p08V_125C", "nom_typ_1p20V_25C"]
TYP = "nom_typ_1p20V_25C"
SLOW = "nom_slow_1p08V_125C"


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        if isinstance(data, str):
            f.write(data)
        else:
            json.dump(data, f)


def slack(corner, setup, hold):
    return {"timing__setup__ws__corner:" + corner: setup, "timing__hold__ws__corner:" + corner: hold}


def make_run(design, tag, settings=None, netlist="module a; endmodule\n", buffers=17, mid_corners=(TYP,), slow_lib="slow.lib",
             repair_log="hold_closed.log"):
    """A run with the steps: synthesis, timing without wires (all corners), placement, clock tree, repair, timing."""
    run = os.path.join(design, "runs", tag)
    resolved = {"DESIGN_DIR": design, "STA_CORNERS": CORNERS, "DEFAULT_CORNER": TYP, "VERILOG_FILES": [os.path.join(design, "src", "a.v")],
                "CTS_X": None, "SYNTH_Y": 1}
    resolved.update(settings or {})
    write(os.path.join(run, "resolved.json"), resolved)
    metrics = {}

    def step(index, name, sid, variables, fresh=None, views=None, own_metrics=True, log=None):
        directory = os.path.join(run, "{:02d}-{}".format(index, name))
        config = {"meta": {"step": sid}}
        config.update({k: resolved.get(k) for k in variables})
        write(os.path.join(directory, "config.json"), config)
        write(os.path.join(directory, "state_in.json"), {"metrics": dict(metrics)})
        metrics.update(fresh or {})
        state = {"metrics": dict(metrics)}
        for key, text in (views or {}).items():
            path = os.path.join(directory, "a.{}.v".format(key))
            write(path, text)
            state[key] = path
        write(os.path.join(directory, "state_out.json"), state)
        if fresh is not None and own_metrics:
            write(os.path.join(directory, "or_metrics_out.json"), fresh)
        if log:
            shutil.copy(os.path.join(FIX, log), os.path.join(directory, name + ".log"))
        return directory

    step(6, "yosys-synthesis", "Yosys.Synthesis", ["SYNTH_Y", "VERILOG_FILES"], views={"nl": netlist})
    pre = {}
    for corner, values in zip(CORNERS, ((4.3, -0.04), (0.95, 0.23), (3.0, 0.1))):
        pre.update(slack(corner, *values))
    directory = step(12, "openroad-staprepnr", "OpenROAD.STAPrePNR", [], fresh=pre, own_metrics=False)
    for corner in CORNERS:
        lib = os.path.join(FIX, slow_lib if "slow" in corner else "slow.lib")
        text = "Reading cell library for the '{}' corner at '{}'…\n".format(corner, lib) if "slow" in corner else "\n"
        write(os.path.join(directory, corner, "sta.log"), text)
    step(28, "openroad-globalplacement", "OpenROAD.GlobalPlacement", [], fresh={"design__instance__count": 100})
    step(35, "openroad-cts", "OpenROAD.CTS", ["CTS_X"], fresh={"design__instance__count__class:clock_buffer": buffers},
         views={"nl": netlist + "// buffers {}\n".format(buffers)})
    step(37, "openroad-resizertimingpostcts", "OpenROAD.ResizerTimingPostCTS", [], fresh={"design__instance__count": 120}, log=repair_log)
    mid = {}
    for corner in mid_corners:
        mid.update(slack(corner, 1.6, 0.03))
    step(38, "openroad-stamidpnr-2", "OpenROAD.STAMidPNR", ["PNR_CORNERS"] if False else [], fresh=mid)
    return run


POST_SLACK = {"nom_fast_1p32V_m40C": (8.26, 0.118), "nom_slow_1p08V_125C": (1.86, 0.635), "nom_typ_1p20V_25C": (5.86, 0.299)}


def add_post(run, loaded=None, spef_state=None, values=None, state_before=None, failed=()):
    """Step 55 of a run: the timing analysis with extracted wires, with the setup and hold slack of POST_SLACK (or
    values). The sta.log of each corner names the SPEF file that the corner loaded, in the words of the flow
    (loaded: {corner: path, or None for no line}; default: 45-openroad-rcx/nom/a.nom.spef), and has one metric line
    for each slack. spef_state goes into the input state.

    With state_before (the metrics of the input state) the step is written as a timing step of all corners writes
    it: no or_metrics_out.json, and the output state is the input state with the slack values. A corner of
    `failed` has a log with an error line and no metric line."""
    directory = os.path.join(run, "55-openroad-stapostpnr")
    fresh = {}
    for corner, pair in (values or POST_SLACK).items():
        fresh.update(slack(corner, *pair))
        path = (loaded or {}).get(corner, os.path.join(run, "45-openroad-rcx", "nom", "a.nom.spef"))
        text = "Reading top-level design parasitics for the '{0}' corner at '{1}'…\n+ read_spef -corner {0} {1}\n".format(corner, path) if path else "\n"
        if corner in failed:
            text = "Error: no network has been linked.\n"
        else:
            text += "".join("%OL_METRIC_F {} {}\n".format(key, value) for key, value in slack(corner, *pair).items())
        write(os.path.join(directory, corner, "sta.log"), text)
    write(os.path.join(directory, "config.json"), {"meta": {"step": "OpenROAD.STAPostPNR"}, "PNR_CORNERS": CORNERS, "CLOCK_PERIOD": 9.1})
    write(os.path.join(directory, "state_in.json"), {"metrics": state_before or {}, "spef": spef_state or {}})
    write(os.path.join(directory, "state_out.json"), {"metrics": dict(state_before or {}, **fresh)})
    if state_before is None:
        write(os.path.join(directory, "or_metrics_out.json"), fresh)
    return directory


class Design(unittest.TestCase):
    """A design directory in a temporary directory, and one adapter call on it."""

    def setUp(self):
        self.design = tempfile.mkdtemp()
        write(os.path.join(self.design, "src", "a.v"), "module a; endmodule\n")
        old = 1_600_000_000
        os.utime(os.path.join(self.design, "src", "a.v"), (old, old))

    def tearDown(self):
        shutil.rmtree(self.design)

    def call(self, operation, inputs, work=None):
        work = work or tempfile.mkdtemp(dir=self.design)
        request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "librelane", "operation": operation,
                   "inputs": inputs, "root": self.design, "work_dir": work, "response_path": os.path.join(work, "response.json")}
        path = os.path.join(work, "request.json")
        write(path, request)
        self.assertEqual(librelane_adapter.main(["librelane_adapter.py", path]), 0)
        with open(request["response_path"]) as f:
            return json.load(f, parse_constant=lambda token: self.fail("invalid JSON number: " + token))

    def warnings(self, response):
        return [d["message"] for d in response["diagnostics"] if d["severity"] == "warning"]


class Reader(Design):
    def test_levels_and_carried_corners(self):
        make_run(self.design, "r1")
        response = self.call("read", {"run": "runs/r1"})
        m = response["measurements"]
        self.assertEqual(m["setup_ws_ns@" + TYP]["level"], "placement_estimate")
        self.assertEqual(m["setup_ws_ns@nom_slow_1p08V_125C"]["level"], "no_wires")
        self.assertEqual(m["setup_ws_ns@nom_slow_1p08V_125C"]["value"], 0.95)
        self.assertEqual(m["clock_buffers"]["value"], 17)
        roles = {f.get("role"): f["path"] for f in response["input_files"]["files"]}
        self.assertEqual(roles.get("source"), "src/a.v")
        self.assertIn("config", roles)
        carried = [w for w in self.warnings(response) if "carry the old values" in w]
        self.assertEqual(len(carried), 1)
        self.assertIn("nom_slow_1p08V_125C", carried[0])

    def test_negative_control_clean_run_is_silent(self):
        make_run(self.design, "r1", mid_corners=CORNERS)
        response = self.call("read", {"run": "runs/r1", "against": "auto"})
        self.assertEqual(response["status"], "completed")
        self.assertEqual(self.warnings(response), [])

    def test_label_mismatch(self):
        make_run(self.design, "r1", mid_corners=CORNERS, slow_lib="typ_named_slow.lib")
        found = self.warnings(self.call("read", {"run": "runs/r1"}))
        self.assertEqual(len(found), 1)
        self.assertIn("the corner name says 1.08 V", found[0])

    def test_record_has_the_files_behind_the_results(self):
        # The slack comes from the timing step 55, which loaded the SPEF file of step 45. The corner name check read
        # the library that the slow corner loaded.
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res.spef")
        self.add_post(run)
        record = self.call("read", {"run": "runs/r1"})["input_files"]
        files = {f["path"]: f for f in record["files"]}
        self.assertEqual(len(files), len(record["files"]))  # each file once
        self.assertTrue(record["complete"])
        for path, role in (("runs/r1/45-openroad-rcx/nom/a.nom.spef", "parasitics"), ("runs/r1/45-openroad-rcx/max/a.max.spef", "parasitics"),
                           ("runs/r1/55-openroad-stapostpnr/or_metrics_out.json", "metrics"),
                           ("runs/r1/55-openroad-stapostpnr/{}/sta.log".format(SLOW), "log")):
            self.assertEqual(files[path]["role"], role, path)
            self.assertEqual(files[path]["sha256"], reader.sha256(os.path.join(self.design, path)))
        self.assertEqual([os.path.basename(f["path"]) for f in record["files"] if f["role"] == "library"], ["slow.lib"])
        # Negative control: a run without an extraction has no SPEF file in its record. Its slack comes from the
        # steps 12 (no metric file: the two states) and 38, its clock buffer count from step 35.
        make_run(self.design, "r2")
        record = self.call("read", {"run": "runs/r2"})["input_files"]
        self.assertEqual([f["path"] for f in record["files"] if f["role"] == "parasitics"], [])
        for name in ("12-openroad-staprepnr/state_in.json", "12-openroad-staprepnr/state_out.json",
                     "35-openroad-cts/or_metrics_out.json", "38-openroad-stamidpnr-2/or_metrics_out.json"):
            self.assertIn(("runs/r2/" + name, "metrics"), [(f["path"], f["role"]) for f in record["files"]])
        self.assertTrue(record["complete"])

    def test_a_named_input_that_is_not_there_makes_the_record_incomplete(self):
        # The run names a second source file and a launcher that are not there, and the slow corner loaded a library
        # that is not there.
        sources = [os.path.join(self.design, "src", name) for name in ("a.v", "absent.v")]
        make_run(self.design, "r1", settings={"VERILOG_FILES": sources}, slow_lib="absent.lib")
        response = self.call("read", {"run": "runs/r1", "launcher": ["flow.sh"]})
        self.assertFalse(response["input_files"]["complete"])
        self.assertIn("src/a.v", [f["path"] for f in response["input_files"]["files"]])
        found = self.warnings(response)
        for name, words in (("absent.v", "its hash is not in the record"), ("flow.sh", "its hash is not in the record"),
                            ("absent.lib", "the check of the corner name against the header of the library did not run")):
            self.assertEqual(len([w for w in found if name in w and "is not there" in w and words in w]), 1, name)
        # Negative control: with all named files there, the record is complete and no warning names a missing file.
        make_run(self.design, "r2")
        write(os.path.join(self.design, "flow.sh"), "librelane config.json\n")
        response = self.call("read", {"run": "runs/r2", "launcher": ["flow.sh"]})
        self.assertTrue(response["input_files"]["complete"])
        self.assertEqual([w for w in self.warnings(response) if "is not there" in w], [])
        self.assertIn("launcher", [f.get("role") for f in response["input_files"]["files"]])

    def test_repair_pattern_and_unfinished_step(self):
        run = make_run(self.design, "r1", mid_corners=CORNERS, repair_log="hold_one_sweep.log")
        os.remove(os.path.join(run, "38-openroad-stamidpnr-2", "state_out.json"))
        found = self.warnings(self.call("read", {"run": "runs/r1"}))
        self.assertTrue(any("one pass for each violating end point" in w for w in found))
        self.assertTrue(any("has no state_out.json" in w for w in found))

    def test_extracted_slack_of_an_extraction_without_resistance_is_not_a_measured_value(self):
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res_no_resistance.spef")
        self.add_post(run)
        response = self.call("read", {"run": "runs/r1"})
        self.assertEqual(response["measurements"]["spef_files_invalid"]["value"], 2)
        for corner, values in POST_SLACK.items():
            for check, value in zip(("setup", "hold"), values):
                m = response["measurements"]["{}_ws_ns@{}".format(check, corner)]
                self.assertEqual((m["value"], m["status"], m["level"]), (None, "failed", "extracted"), corner)
                self.assertIn("45-openroad-rcx/nom/a.nom.spef of this timing run is invalid", m["reason"])
                # The number of the tool stays in the reason and in the report, for the diagnosis.
                self.assertIn("The tool gave {:+} ns.".format(value), m["reason"])
        self.assertIn("{}  setup  +1.8600  extracted (SPEF invalid: no result)  55-openroad-stapostpnr".format(SLOW), response["report"])

    def test_negative_control_extracted_slack_of_an_extraction_with_resistance_is_measured(self):
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res.spef")
        self.add_post(run)
        response = self.call("read", {"run": "runs/r1"})
        for corner, values in POST_SLACK.items():
            for check, value in zip(("setup", "hold"), values):
                m = response["measurements"]["{}_ws_ns@{}".format(check, corner)]
                self.assertEqual((m["value"], m["status"], m["level"]), (value, "measured", "extracted"), corner)
                self.assertNotIn("reason", m)
        self.assertEqual(self.warnings(response), [])
        self.assertIn("{}  setup  +1.8600  extracted  55-openroad-stapostpnr".format(SLOW), response["report"])

    def test_extraction_check_follows_the_spef_file_that_each_corner_loaded(self):
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res.spef", max_spef="acc_lef_res_no_resistance.spef")
        rcx = os.path.join(run, "45-openroad-rcx")
        # The fast corner loaded the file without resistance; the typical corner names a file that is not there.
        self.add_post(run, {"nom_fast_1p32V_m40C": os.path.join(rcx, "max", "a.max.spef"), TYP: os.path.join(rcx, "gone.spef")})
        response = self.call("read", {"run": "runs/r1"})
        m = response["measurements"]
        self.assertEqual((m["setup_ws_ns@" + SLOW]["status"], m["setup_ws_ns@" + SLOW]["value"]), ("measured", 1.86))
        self.assertEqual((m["setup_ws_ns@nom_fast_1p32V_m40C"]["status"], m["setup_ws_ns@nom_fast_1p32V_m40C"]["value"]), ("failed", None))
        self.assertIn("max/a.max.spef", m["hold_ws_ns@nom_fast_1p32V_m40C"]["reason"])
        self.assertEqual((m["setup_ws_ns@" + TYP]["status"], m["setup_ws_ns@" + TYP]["value"]), ("missing", None))
        self.assertIn("not run", m["setup_ws_ns@" + TYP]["reason"])
        self.assertTrue(any("gone.spef that step 55-openroad-stapostpnr loaded" in w and "is not there" in w for w in self.warnings(response)))

    def test_extracted_slack_without_a_named_spef_file_uses_the_files_of_the_run(self):
        # The logs of the timing step name no SPEF file: the SPEF files of the earlier steps count.
        for tag, spef, status in (("valid", "acc_lef_res.spef", "measured"), ("invalid", "acc_lef_res_no_resistance.spef", "failed"),
                                  ("none", None, "missing")):
            with self.subTest(tag=tag):
                run = make_run(self.design, tag, mid_corners=CORNERS)
                if spef:
                    self.add_rcx(run, spef)
                self.add_post(run, {corner: None for corner in CORNERS})
                response = self.call("read", {"run": "runs/" + tag})
                m = response["measurements"]["setup_ws_ns@" + SLOW]
                self.assertEqual((m["status"], m["level"]), (status, "extracted"))
                self.assertEqual(m["value"], 1.86 if status == "measured" else None)
                if tag == "none":
                    self.assertIn("not run: no SPEF file of this timing run is known", m["reason"])
                    self.assertTrue(any("name no SPEF file" in w for w in self.warnings(response)))

    def test_spef_size_limit_of_the_request(self):
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res.spef")
        self.add_post(run)
        small = self.call("read", {"run": "runs/r1", "max_spef_mb": 0.0001})
        self.assertEqual(small["measurements"]["spef_files_not_checked"]["value"], 2)
        self.assertEqual((small["measurements"]["setup_ws_ns@" + SLOW]["status"], small["measurements"]["setup_ws_ns@" + SLOW]["value"]), ("missing", None))
        self.assertIn("did not run", small["measurements"]["setup_ws_ns@" + SLOW]["reason"])
        self.assertTrue(any("max_spef_mb" in w for w in self.warnings(small)))
        # Negative control: the default limit, and a wrong value.
        self.assertEqual(self.call("read", {"run": "runs/r1"})["measurements"]["setup_ws_ns@" + SLOW]["status"], "measured")
        self.assertEqual(self.call("read", {"run": "runs/r1", "max_spef_mb": "all"})["status"], "failed")

    def test_step_with_a_cut_output_state_did_not_end(self):
        # The last timing step wrote its metrics (or_metrics_out.json: 1.6 ns) and a state_out.json that ends after
        # its first byte: the step did not end, and its numbers are not numbers of the run.
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.assertEqual(self.call("read", {"run": "runs/r1"})["measurements"]["steps_not_done"]["value"], 0)
        self.assertEqual(self.call("read", {"run": "runs/r1"})["measurements"]["setup_ws_ns@" + TYP]["value"], 1.6)
        write(os.path.join(run, "38-openroad-stamidpnr-2", "state_out.json"), "{")
        response = self.call("read", {"run": "runs/r1"})
        m = response["measurements"]
        self.assertEqual(m["steps_not_done"]["value"], 1)
        typ = m["setup_ws_ns@" + TYP]
        self.assertEqual((typ["value"], typ["level"]), (3.0, "no_wires"))
        self.assertIn("12-openroad-staprepnr", typ["source"])
        self.assertTrue(any(line.split()[:2] == ["38", "NO"] for line in response["report"]))
        found = [w for w in self.warnings(response) if "38-openroad-stamidpnr-2" in w]
        self.assertEqual(len(found), 1)
        self.assertIn("state_out.json that is not a JSON object", found[0])
        # The record names the state of the last step that ended, not the cut file.
        states = [f["path"] for f in response["input_files"]["files"] if f.get("role") == "state"]
        self.assertEqual(states, ["runs/r1/37-openroad-resizertimingpostcts/state_out.json"])
        # Negative control: an empty state object is a complete state file.
        write(os.path.join(run, "38-openroad-stamidpnr-2", "state_out.json"), {})
        self.assertEqual(self.call("read", {"run": "runs/r1"})["measurements"]["steps_not_done"]["value"], 0)

    def test_corner_log_without_a_metric_does_not_make_a_carried_slack_a_new_one(self):
        # Step 38 gave 1.6 and 0.03 ns for each corner (wires estimated from the placement). The timing step with
        # extracted wires has the same numbers in its input state and in its output state. The log of the slow
        # corner has an error line and no metric line; the logs of the other corners print the metrics.
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res.spef")
        carried = {}
        for corner in CORNERS:
            carried.update(slack(corner, 1.6, 0.03))
        add_post(run, values={corner: (1.6, 0.03) for corner in CORNERS}, state_before=carried, failed=(SLOW,))
        response = self.call("read", {"run": "runs/r1"})
        m = response["measurements"]
        for check in ("setup", "hold"):
            slow = m["{}_ws_ns@{}".format(check, SLOW)]
            self.assertEqual((slow["level"], slow["status"]), ("placement_estimate", "measured"))
            self.assertIn("38-openroad-stamidpnr-2", slow["source"])
        found = [w for w in self.warnings(response) if "did not run" in w]
        self.assertEqual(len(found), 1, self.warnings(response))
        self.assertIn("55-openroad-stapostpnr", found[0])
        self.assertIn(SLOW + "/sta.log", found[0])
        self.assertIn("line 1: Error: no network has been linked.", found[0])
        self.assertTrue(any("carry the old values" in w and SLOW in w for w in self.warnings(response)))
        # Negative control: a corner whose log prints the metric has a new number, also with the value of before.
        typ = m["setup_ws_ns@" + TYP]
        self.assertEqual((typ["level"], typ["status"], typ["value"]), ("extracted", "measured", 1.6))
        self.assertIn("55-openroad-stapostpnr", typ["source"])

    def add_rcx(self, run, spef, max_spef=None):
        """An extraction step with one SPEF file for each corner directory, as the flow writes it."""
        for corner, name in (("nom", spef), ("max", max_spef or spef)):
            target = os.path.join(run, "45-openroad-rcx", corner, "a.{}.spef".format(corner))
            os.makedirs(os.path.dirname(target), exist_ok=True)
            shutil.copy(os.path.join(FIX, name), target)
        write(os.path.join(run, "45-openroad-rcx", "config.json"), {"meta": {"step": "OpenROAD.RCX"}})
        write(os.path.join(run, "45-openroad-rcx", "state_in.json"), {"metrics": {}})
        write(os.path.join(run, "45-openroad-rcx", "state_out.json"), {"metrics": {}})

    def add_post(self, run, loaded=None):
        """The timing step after the extraction, as the flow writes it: one directory with sta.log for each corner.
        The log names the SPEF file that the corner loaded (loaded: {corner: path, or None for no line}; default: the
        nom file of add_rcx)."""
        add_post(run, loaded)

    def test_extracted_spef_without_resistance(self):
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res_no_resistance.spef")
        response = self.call("read", {"run": "runs/r1"})
        self.assertEqual(response["measurements"]["spef_files"]["value"], 2)
        self.assertEqual(response["measurements"]["spef_files_invalid"]["value"], 2)
        found = [w for w in self.warnings(response) if "is invalid" in w]
        self.assertEqual(len(found), 2)
        self.assertIn("45-openroad-rcx/max/a.max.spef is invalid: all ", found[0])
        self.assertIn("are 0 ohm", found[0])
        self.assertIn("technology LEF", found[0])

    def test_negative_control_extracted_spef_with_resistance_is_silent(self):
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res.spef")
        response = self.call("read", {"run": "runs/r1"})
        self.assertEqual(response["measurements"]["spef_files"]["value"], 2)
        self.assertEqual(response["measurements"]["spef_files_invalid"]["value"], 0)
        self.assertEqual(self.warnings(response), [])
        make_run(self.design, "r2", mid_corners=CORNERS)
        self.assertNotIn("spef_files", self.call("read", {"run": "runs/r2"})["measurements"])

    def test_large_spef_is_reported_as_not_run(self):
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res.spef")
        limit = reader.MAX_SPEF_BYTES
        reader.MAX_SPEF_BYTES = 100
        try:
            found = reader.spef_findings(reader.steps_of(run))
        finally:
            reader.MAX_SPEF_BYTES = limit
        self.assertEqual([f["status"] for f in found], ["not run", "not run"])
        self.assertIn("did not run", found[0]["message"])

    def test_spef_file_that_cannot_be_read_is_reported_as_not_run(self):
        import gzip
        run = make_run(self.design, "r1", mid_corners=CORNERS)
        self.add_rcx(run, "acc_lef_res.spef")
        step = os.path.join(run, "45-openroad-rcx")
        # A file with the name .gz that is plain text, and a gzip file that is cut in the middle.
        shutil.copy(os.path.join(FIX, "acc_lef_res.spef"), os.path.join(step, "nom", "plain.spef.gz"))
        with open(os.path.join(FIX, "acc_lef_res.spef"), "rb") as f:
            packed = gzip.compress(f.read())
        with open(os.path.join(step, "max", "cut.spef.gz"), "wb") as f:
            f.write(packed[:len(packed) // 2])
        # A gzip file with a valid header and a damaged block.
        damaged = bytearray(packed)
        for k in range(40, 400):
            damaged[k] ^= 0xFF
        with open(os.path.join(step, "max", "damaged.spef.gz"), "wb") as f:
            f.write(bytes(damaged))
        response = self.call("read", {"run": "runs/r1"})
        self.assertEqual(response["measurements"]["spef_files"]["value"], 5)
        self.assertEqual(response["measurements"]["spef_files_invalid"]["value"], 0)
        self.assertEqual(response["measurements"]["spef_files_not_checked"]["value"], 3)
        found = sorted(w for w in self.warnings(response) if "did not run" in w)
        self.assertEqual(len(found), 3)
        self.assertIn("max/damaged.spef.gz did not run", found[1])
        found = [found[0], found[2]]
        self.assertIn("max/cut.spef.gz did not run: the file cannot be read", found[0])
        self.assertIn("nom/plain.spef.gz did not run: the file cannot be read", found[1])

    def test_newer_source(self):
        make_run(self.design, "r1", mid_corners=CORNERS)
        os.utime(os.path.join(self.design, "src", "a.v"), None)
        future = os.path.getmtime(os.path.join(self.design, "src", "a.v")) + 100
        os.utime(os.path.join(self.design, "src", "a.v"), (future, future))
        found = self.warnings(self.call("read", {"run": "runs/r1"}))
        self.assertTrue(any("newer than the run" in w and "src/a.v" in w for w in found))

    def test_compare_no_effect(self):
        make_run(self.design, "base", mid_corners=CORNERS)
        make_run(self.design, "d4", settings={"CTS_X": 50}, mid_corners=CORNERS)
        response = self.call("compare", {"run": "runs/d4", "against": "runs/base"})
        self.assertEqual(response["measurements"]["effect"]["value"], 0)
        self.assertEqual(response["measurements"]["settings_changed"]["value"], 1)
        self.assertIn("had no effect", self.warnings(response)[0])
        auto = self.warnings(self.call("read", {"run": "runs/d4", "against": "auto"}))
        self.assertTrue(any("had no effect" in w for w in auto))

    def test_negative_control_compare_effect_is_silent(self):
        make_run(self.design, "base", mid_corners=CORNERS)
        make_run(self.design, "d5", settings={"CTS_X": 60}, buffers=21, mid_corners=CORNERS)
        response = self.call("compare", {"run": "runs/d5", "against": "runs/base"})
        self.assertEqual(response["measurements"]["effect"]["value"], 1)
        self.assertEqual(self.warnings(response), [])
        self.assertEqual(self.warnings(self.call("read", {"run": "runs/d5", "against": "auto"})), [])

    def test_compare_record_has_the_files_of_the_steps_that_decide(self):
        # The clock tree step reads the changed setting and gives another netlist and another buffer count.
        make_run(self.design, "base", mid_corners=CORNERS)
        make_run(self.design, "d5", settings={"CTS_X": 60}, buffers=21, mid_corners=CORNERS)
        record = self.call("compare", {"run": "runs/d5", "against": "runs/base"})["input_files"]
        paths = [f["path"] for f in record["files"]]
        self.assertEqual(len(paths), len(set(paths)))
        self.assertTrue(record["complete"])
        for tag in ("base", "d5"):
            for name in ("resolved.json", "35-openroad-cts/config.json", "35-openroad-cts/or_metrics_out.json", "35-openroad-cts/a.nl.v"):
                self.assertIn("runs/{}/{}".format(tag, name), paths)
        # Negative control: two runs with the same settings and the same results: the record has the two configurations.
        make_run(self.design, "same", mid_corners=CORNERS)
        record = self.call("compare", {"run": "runs/same", "against": "runs/base"})["input_files"]
        self.assertEqual([f["path"] for f in record["files"]], ["runs/same/resolved.json", "runs/base/resolved.json"])

    def test_compare_other_input(self):
        make_run(self.design, "base", mid_corners=CORNERS)
        make_run(self.design, "d4", settings={"CTS_X": 50}, netlist="module a; wire w; endmodule\n", mid_corners=CORNERS)
        response = self.call("compare", {"run": "runs/d4", "against": "runs/base"})
        self.assertEqual(response["measurements"]["effect"]["status"], "failed")
        self.assertIn("another input differs", self.warnings(response)[0])

    def test_compare_without_a_common_step_that_reads_the_setting_gives_no_verdict(self):
        make_run(self.design, "base", mid_corners=CORNERS)
        # 1. No step reads the changed setting, and the clock tree step has another result.
        make_run(self.design, "unread", settings={"FLOW_Z": 2}, buffers=21, mid_corners=CORNERS)
        response = self.call("compare", {"run": "runs/unread", "against": "runs/base"})
        effect = response["measurements"]["effect"]
        self.assertEqual((effect["value"], effect["status"]), (None, "missing"))
        self.assertIn("no step of the two runs reads", effect["reason"])
        self.assertEqual(response["measurements"]["steps_different"]["value"], 1)
        found = self.warnings(response)
        self.assertEqual(len(found), 1)
        self.assertIn("FLOW_Z", found[0])
        self.assertIn("differ from step 35-openroad-cts on", found[0])
        self.assertIn("not shown to be an effect", found[0])
        # 2. No step reads the changed setting, and no step differs: this does not show that the setting has no effect.
        make_run(self.design, "same", settings={"FLOW_Z": 2}, mid_corners=CORNERS)
        effect = self.call("compare", {"run": "runs/same", "against": "runs/base"})["measurements"]["effect"]
        self.assertEqual((effect["value"], effect["status"]), (None, "missing"))
        # 3. The step that reads the setting did not end in one of the runs.
        run = make_run(self.design, "cut", settings={"CTS_X": 50}, mid_corners=CORNERS)
        os.remove(os.path.join(run, "35-openroad-cts", "state_out.json"))
        response = self.call("compare", {"run": "runs/cut", "against": "runs/base"})
        effect = response["measurements"]["effect"]
        self.assertEqual((effect["value"], effect["status"]), (None, "missing"))
        self.assertIn("35-openroad-cts", effect["reason"])
        self.assertEqual(response["measurements"]["steps_not_compared"]["value"], 2)
        # 4. The two runs have no step in common.
        run = make_run(self.design, "apart", settings={"CTS_X": 50}, mid_corners=CORNERS)
        for name in sorted(n for n in os.listdir(run) if n[0].isdigit()):
            os.rename(os.path.join(run, name), os.path.join(run, "1" + name))
        response = self.call("compare", {"run": "runs/apart", "against": "runs/base"})
        self.assertEqual(response["measurements"]["steps_compared"]["value"], 0)
        self.assertEqual(response["measurements"]["effect"]["value"], None)
        self.assertFalse(any("had no effect" in w for w in self.warnings(response)))
        # Negative control: with a common step that reads the setting, the comparison gives its verdict.
        make_run(self.design, "d5", settings={"CTS_X": 60}, buffers=21, mid_corners=CORNERS)
        response = self.call("compare", {"run": "runs/d5", "against": "runs/base"})
        self.assertEqual((response["measurements"]["effect"]["value"], response["measurements"]["steps_not_compared"]["value"]), (1, 0))
        make_run(self.design, "d4", settings={"CTS_X": 50}, mid_corners=CORNERS)
        self.assertEqual(self.call("compare", {"run": "runs/d4", "against": "runs/base"})["measurements"]["effect"]["value"], 0)

    def test_replay_preserves_finite_slack_and_explains_nonfinite_metrics(self):
        make_run(self.design, "r1")

        def run_step(argv, **kwargs):
            out = argv[argv.index("-o") + 1]
            write(os.path.join(out, "state_in.json"), {"metrics": {}})
            # Reduced post-route state. Exercise both signs of infinity and NaN at the JSON boundary.
            write(os.path.join(out, "state_out.json"), {"metrics": {
                "timing__setup__ws": 0.005718981006192936,
                "timing__setup_r2r__ws": float("inf"),
                "timing__hold_r2r__ws": float("-inf"),
                "other_metric": float("nan"),
            }})
            return 0

        with patch.object(librelane_adapter.subprocess, "call", side_effect=run_step):
            response = self.call("replay", {"run": "runs/r1", "step": 38})
        self.assertEqual(response["status"], "completed")
        metrics = response["measurements"]
        self.assertEqual(metrics["timing__setup__ws"]["value"], 0.005718981006192936)
        for key in ("timing__setup_r2r__ws", "timing__hold_r2r__ws", "other_metric"):
            self.assertEqual((metrics[key]["value"], metrics[key]["status"]), (None, "missing"))
            self.assertIn("finite", metrics[key]["reason"])

    def test_replay_rejects_a_variable_that_the_step_does_not_read(self):
        make_run(self.design, "r1")
        response = self.call("replay", {"run": "runs/r1", "step": 38, "set": {"CTS_X": 300}})
        self.assertEqual(response["status"], "failed")
        message = response["diagnostics"][0]["message"]
        self.assertIn("does not read CTS_X", message)
        self.assertIn("35-openroad-cts", message)

    def test_replay_unknown_step_and_not_a_run(self):
        make_run(self.design, "r1")
        self.assertEqual(self.call("replay", {"run": "runs/r1", "step": 99})["status"], "failed")
        self.assertEqual(self.call("read", {"run": "src"})["status"], "failed")


# A stand-in for the step runner of LibreLane. The tests of the replay put it first in PYTHONPATH.
STEP_RUNNER = r'''"""A stand-in for `python3 -m librelane.steps run` in the tests of the replay. No tool runs.

It reads the configuration and the input state of the step and writes an output directory with the files of a
timing step: for each corner of PNR_CORNERS a setup slack of CLOCK_PERIOD - 7.5 ns and a hold slack of 0.03 ns.
With a SPEF file in the input state (the value of "nom_*" in "spef"), the sta.log of each corner names it in the
words of the flow. For the step OpenROAD.CTS it writes the files of a clock tree step: the netlist a.nl.v, the
database a.odb, the layout a.def and nom/a.nom.spef, with CTS_X (default 17) clock buffers. SIMRA_TEST_STEP selects
a fault: "cut_state" (a state_out.json that ends after its first byte), "exit" (the files of a completed step, and
the exit code 255) or "no_netlist" (the clock tree step writes no netlist)."""
import json
import os
import sys

args = sys.argv[1:]
with open(args[args.index("-c") + 1]) as f:
    config = json.load(f)
with open(args[args.index("-i") + 1]) as f:
    state = json.load(f)  # a damaged input state ends the process here, before it makes the output directory
out = args[args.index("-o") + 1]
os.makedirs(out, exist_ok=True)
own = {}
spef = (state.get("spef") or {}).get("nom_*")
for corner in config.get("PNR_CORNERS") or []:
    own["timing__setup__ws__corner:" + corner] = round(config.get("CLOCK_PERIOD", 9.1) - 7.5, 6)
    own["timing__hold__ws__corner:" + corner] = 0.03
    if spef:
        os.makedirs(os.path.join(out, corner))
        with open(os.path.join(out, corner, "sta.log"), "w") as f:
            f.write("Reading top-level design parasitics for the '{}' corner at '{}'…\n".format(corner, spef))
fault = os.environ.get("SIMRA_TEST_STEP")
views = {}
if (config.get("meta") or {}).get("step") == "OpenROAD.CTS":
    buffers = config.get("CTS_X") or 17
    own["design__instance__count__class:clock_buffer"] = buffers
    os.makedirs(os.path.join(out, "nom"))
    for key, name, data in (("nl", "a.nl.v", "module a; endmodule\n// buffers {}\n".format(buffers)),
                            ("odb", "a.odb", "\0ODB {}\n".format(buffers)), ("def", "a.def", "DESIGN a ;\n"),
                            ("spef", os.path.join("nom", "a.nom.spef"), "*SPEF \"IEEE 1481-1998\"\n")):
        if key == "nl" and fault == "no_netlist":
            continue
        with open(os.path.join(out, name), "w") as f:
            f.write(data)
        views[key] = os.path.join(out, name)
metrics = dict(state.get("metrics") or {})
metrics.update(own)
for name, text in (("or_metrics_out.json", json.dumps(own)), ("sta.log", "\n"),
                   ("state_out.json", "{" if fault == "cut_state" else json.dumps(dict(views, metrics=metrics)))):
    with open(os.path.join(out, name), "w") as f:
        f.write(text)
sys.exit(255 if fault == "exit" else 0)
'''


class Replay(Design):
    """The replay of a step with STEP_RUNNER in the place of LibreLane."""

    def setUp(self):
        super().setUp()
        self.tools = tempfile.mkdtemp()
        for name, text in (("__init__.py", ""), ("steps/__init__.py", ""), ("steps/__main__.py", STEP_RUNNER)):
            write(os.path.join(self.tools, "librelane", name), text)
        self.saved = {k: os.environ.get(k) for k in ("PYTHONPATH", "PYTHONDONTWRITEBYTECODE", "SIMRA_TEST_STEP")}
        os.environ.update({"PYTHONPATH": self.tools, "PYTHONDONTWRITEBYTECODE": "1"})
        os.environ.pop("SIMRA_TEST_STEP", None)
        # A run whose last timing step reads PNR_CORNERS and CLOCK_PERIOD, and analysed the typical corner.
        self.run_dir = make_run(self.design, "r1")
        self.step = os.path.join(self.run_dir, "38-openroad-stamidpnr-2")
        write(os.path.join(self.step, "config.json"), {"meta": {"step": "OpenROAD.STAMidPNR"}, "PNR_CORNERS": [TYP], "CLOCK_PERIOD": 9.1})

    def tearDown(self):
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tools)
        super().tearDown()

    def files(self, directory):
        return {name: reader.sha256(os.path.join(directory, name)) for name in sorted(os.listdir(directory))}

    def test_failed_replay_in_a_used_work_directory_has_no_result_of_the_replay_before(self):
        work = tempfile.mkdtemp(dir=self.design)
        first = self.call("replay", {"run": "runs/r1", "step": 38, "set": {"PNR_CORNERS": [SLOW]}}, work)
        self.assertEqual(first["status"], "completed")
        self.assertEqual(first["measurements"]["timing__setup__ws__corner:" + SLOW]["value"], 1.6)
        kept = self.files(os.path.join(work, "out"))
        # The second replay has the same work directory and an input state that is cut: the step runner fails.
        write(os.path.join(self.design, "cut.json"), "{")
        second = self.call("replay", {"run": "runs/r1", "step": 38, "state_in": "cut.json"}, work)
        self.assertNotEqual(second["commands"][0]["exit_code"], 0)
        self.assertEqual(second["status"], "failed")
        self.assertEqual([k for k in second["measurements"] if k.startswith("timing__")], [])
        for name in ("metrics_changed", "views_changed"):
            self.assertEqual((second["measurements"][name]["value"], second["measurements"][name]["status"]), (None, "failed"))
        self.assertIn("not run", second["diagnostics"][0]["message"])
        self.assertIn("exit code 1", second["diagnostics"][0]["message"])
        self.assertNotIn("report", second)
        # No file of the first replay is an output of the second one, and the first replay is still there.
        self.assertEqual([o["path"] for o in second["outputs"] if "/out/" in o["path"]], [])
        self.assertEqual(self.files(os.path.join(work, "out")), kept)
        # Negative control: a third replay in the same work directory completes, with its own numbers in its own files.
        third = self.call("replay", {"run": "runs/r1", "step": 38, "set": {"CLOCK_PERIOD": 10}}, work)
        self.assertEqual(third["status"], "completed")
        slack = third["measurements"]["timing__setup__ws__corner:" + TYP]
        self.assertEqual(slack["value"], 2.5)
        self.assertTrue(slack["source"].endswith("out-3"), slack["source"])
        self.assertIn("out-3/state_out.json", third["report"][-1])
        self.assertTrue(all("/out/" not in o["path"] for o in third["outputs"]))
        self.assertEqual(self.files(os.path.join(work, "out")), kept)

    def test_replay_needs_exit_code_0_and_a_complete_output_state(self):
        for fault, text in (("cut_state", "state_out.json is not a JSON object"), ("exit", "exit code 255")):
            with self.subTest(fault=fault):
                os.environ["SIMRA_TEST_STEP"] = fault
                response = self.call("replay", {"run": "runs/r1", "step": 38, "set": {"CLOCK_PERIOD": 10}})
                self.assertEqual(response["status"], "failed")
                self.assertEqual([k for k in response["measurements"] if k.startswith("timing__")], [])
                self.assertEqual(response["measurements"]["metrics_changed"]["status"], "failed")
                self.assertIn("not run", response["diagnostics"][0]["message"])
                self.assertIn(text, response["diagnostics"][0]["message"])
        # Negative control: the same request without the fault.
        os.environ.pop("SIMRA_TEST_STEP")
        response = self.call("replay", {"run": "runs/r1", "step": 38, "set": {"CLOCK_PERIOD": 10}})
        self.assertEqual(response["status"], "completed")
        self.assertEqual(response["commands"][0]["exit_code"], 0)
        self.assertEqual(response["measurements"]["timing__setup__ws__corner:" + TYP]["value"], 2.5)
        self.assertEqual(response["measurements"]["metrics_changed"]["value"], 1)
        self.assertTrue(response["measurements"]["timing__setup__ws__corner:" + TYP]["source"].endswith("/out"))

    def test_replay_counts_the_metrics_that_it_no_longer_computes(self):
        # The step in the run analysed three corners. The replay analyses one: the numbers of the two other corners
        # are in the step of the run and not in the replay.
        run = make_run(self.design, "r3", mid_corners=CORNERS)
        write(os.path.join(run, "38-openroad-stamidpnr-2", "config.json"), {"meta": {"step": "OpenROAD.STAMidPNR"}, "PNR_CORNERS": CORNERS, "CLOCK_PERIOD": 9.1})
        response = self.call("replay", {"run": "runs/r3", "step": 38, "set": {"PNR_CORNERS": [TYP]}})
        m = response["measurements"]
        self.assertEqual((m["metrics_changed"]["value"], m["metrics_removed"]["value"]), (4, 4))
        gone = m["timing__setup__ws__corner:" + SLOW]
        self.assertEqual((gone["value"], gone["status"]), (None, "missing"))
        self.assertIn("the step in the run gave 1.6", gone["reason"])
        self.assertNotIn("timing__setup__ws__corner:" + TYP, m)
        self.assertIn("timing__hold__ws__corner:{}: 0.03 -> not computed by the replay".format(SLOW), response["report"])
        self.assertEqual([w for w in self.warnings(response) if "no effect" in w], [])
        # Negative control: the replay with all corners and another clock period changes three numbers and removes none.
        response = self.call("replay", {"run": "runs/r3", "step": 38, "set": {"CLOCK_PERIOD": 10}})
        m = response["measurements"]
        self.assertEqual((m["metrics_changed"]["value"], m["metrics_removed"]["value"]), (3, 0))
        self.assertEqual(m["timing__setup__ws__corner:" + SLOW]["value"], 2.5)
        # A replay with a setting that changes nothing still gives the warning.
        response = self.call("replay", {"run": "runs/r3", "step": 38, "set": {"CLOCK_PERIOD": 9.1}})
        self.assertEqual(response["measurements"]["metrics_changed"]["value"], 0)
        self.assertEqual(len([w for w in self.warnings(response) if "no effect" in w]), 1)

    def test_replay_counts_a_netlist_view_that_it_did_not_write(self):
        # The clock tree step of the run wrote the netlist a.nl.v. The replay writes none.
        os.environ["SIMRA_TEST_STEP"] = "no_netlist"
        response = self.call("replay", {"run": "runs/r1", "step": 35, "set": {"CTS_X": 17}})
        self.assertEqual(response["measurements"]["views_changed"]["value"], 1)
        self.assertIn("different netlist views: nl (not written by the replay)", response["report"])
        self.assertEqual([w for w in self.warnings(response) if "no effect" in w], [])
        # Negative control: the replay writes the same netlist as the step in the run.
        os.environ.pop("SIMRA_TEST_STEP")
        response = self.call("replay", {"run": "runs/r1", "step": 35, "set": {"CTS_X": 17}})
        self.assertEqual(response["measurements"]["views_changed"]["value"], 0)
        self.assertEqual(response["measurements"]["metrics_changed"]["value"], 0)

    def test_replay_outputs_have_each_file_that_the_step_wrote(self):
        # The clock tree step writes a netlist, a database, a layout and a SPEF file in a corner directory.
        response = self.call("replay", {"run": "runs/r1", "step": 35, "set": {"CTS_X": 17}})
        work = os.path.dirname(os.path.join(self.design, response["outputs"][0]["path"]))
        outputs = {os.path.relpath(os.path.join(self.design, o["path"]), work): o for o in response["outputs"]}
        written = sorted(os.path.relpath(os.path.join(base, name), work) for base, _, names in os.walk(os.path.join(work, "out")) for name in names)
        self.assertEqual(sorted(outputs), sorted(["config.json", "replay.log"] + written))
        for name in ("out/a.odb", "out/a.def", "out/a.nl.v", "out/nom/a.nom.spef"):
            self.assertEqual(outputs[name].get("role"), "view", name)
            self.assertEqual(outputs[name]["sha256"], reader.sha256(os.path.join(work, name)))
        self.assertNotIn("role", outputs["out/state_out.json"])
        # Negative control: a timing step writes no view, and no output has the role.
        response = self.call("replay", {"run": "runs/r1", "step": 38})
        self.assertEqual([o["path"] for o in response["outputs"] if o.get("role") == "view"], [])
        self.assertEqual(len(response["outputs"]), 5)  # config.json, replay.log, and the three files in out

    def test_replay_record_has_the_views_of_its_input_state(self):
        # The input state names a netlist that is there and a database that is not there.
        netlist = os.path.join(self.run_dir, "06-yosys-synthesis", "a.nl.v")
        write(os.path.join(self.design, "state.json"), {"metrics": {}, "nl": netlist, "odb": os.path.join(self.run_dir, "35-openroad-cts", "a.odb"),
                                                        "spef": {"nom_*": None}})
        response = self.call("replay", {"run": "runs/r1", "step": 38, "state_in": "state.json"})
        record = response["input_files"]
        self.assertEqual([(f["path"], f["sha256"]) for f in record["files"] if f.get("role") == "view"],
                         [("runs/r1/06-yosys-synthesis/a.nl.v", reader.sha256(netlist))])
        self.assertFalse(record["complete"])
        self.assertEqual(len([w for w in self.warnings(response) if "35-openroad-cts/a.odb" in w and "is not there" in w]), 1)
        # Negative control: the input state of the step names no view.
        response = self.call("replay", {"run": "runs/r1", "step": 38})
        self.assertTrue(response["input_files"]["complete"])
        self.assertEqual([f for f in response["input_files"]["files"] if f.get("role") == "view"], [])

    def test_replay_with_extracted_wires_needs_an_extraction_with_resistance(self):
        # Step 55 is the timing step with extracted wires; its input state names the SPEF file of the replay.
        for spef, status in (("acc_lef_res_no_resistance.spef", "failed"), ("acc_lef_res.spef", "measured")):
            with self.subTest(spef=spef):
                path = os.path.join(self.design, spef)
                shutil.copy(os.path.join(FIX, spef), path)
                add_post(self.run_dir, spef_state={"nom_*": path})
                response = self.call("replay", {"run": "runs/r1", "step": 55, "set": {"CLOCK_PERIOD": 10}})
                self.assertEqual(response["status"], "completed")
                self.assertEqual(response["measurements"]["metrics_changed"]["value"], 6)
                m = response["measurements"]["timing__setup__ws__corner:" + SLOW]
                self.assertEqual((m["status"], m["level"]), (status, "extracted"))
                self.assertEqual(m["value"], 2.5 if status == "measured" else None)
                invalid = [w for w in self.warnings(response) if "is invalid" in w]
                self.assertEqual(len(invalid), 0 if status == "measured" else 1)
                if status == "failed":
                    self.assertIn(spef + " of this timing run is invalid", m["reason"])
                    self.assertIn("The tool gave +2.5.", m["reason"])
                    self.assertIn("SPEF invalid: no result", response["report"][0])


class Preflight(unittest.TestCase):
    def test_preflight_reports_a_tool_that_does_not_start(self):
        base = tempfile.mkdtemp()
        try:
            tools = os.path.join(base, "bin")
            for name, body in (("yosys", "echo 'Yosys 0.0'"), ("vvp", "echo 'vvp: error while loading shared libraries' >&2; exit 127")):
                write(os.path.join(tools, name), "#!/bin/sh\n{}\n".format(body))
                os.chmod(os.path.join(tools, name), 0o755)
            write(os.path.join(base, "pdk", "demo", "libs.ref", "cells", "lib", "a.lib"), "library (a) {}\n")
            write(os.path.join(base, "pdk", "demo", "libs.ref", "README"), "not a library\n")
            work = os.path.join(base, "work")
            os.makedirs(work)
            request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "librelane", "operation": "preflight",
                       "inputs": {"tools": ["yosys", "vvp", "magic"], "pdk_root": os.path.join(base, "pdk"), "pdk": "demo"},
                       "root": base, "work_dir": work, "response_path": os.path.join(work, "response.json")}
            write(os.path.join(work, "request.json"), request)
            saved = os.environ["PATH"]
            os.environ["PATH"] = tools + ":/usr/bin:/bin"
            try:
                self.assertEqual(librelane_adapter.main(["librelane_adapter.py", os.path.join(work, "request.json")]), 0)
            finally:
                os.environ["PATH"] = saved
            with open(request["response_path"]) as f:
                response = json.load(f)
            m = response["measurements"]
            self.assertEqual((m["tools_ok"]["value"], m["tools_failed"]["value"], m["pdk_libraries"]["value"]), (1, 2, 1))
            messages = " ".join(d["message"] for d in response["diagnostics"])
            self.assertIn("vvp", messages)
            self.assertIn("does not start (exit code 127)", messages)
            self.assertIn("magic is not on PATH", messages)
            self.assertTrue(any(line.startswith("pdk demo library cells: lib 1") for line in response["report"]))
        finally:
            shutil.rmtree(base)

    def preflight(self, base, inputs):
        """One preflight call with the directory base/bin as the tools on PATH."""
        work = tempfile.mkdtemp(dir=base)
        request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "librelane", "operation": "preflight",
                   "inputs": inputs, "root": base, "work_dir": work, "response_path": os.path.join(work, "response.json")}
        write(os.path.join(work, "request.json"), request)
        saved = os.environ["PATH"]
        os.environ["PATH"] = os.path.join(base, "bin") + ":/usr/bin:/bin"
        try:
            self.assertEqual(librelane_adapter.main(["librelane_adapter.py", os.path.join(work, "request.json")]), 0)
        finally:
            os.environ["PATH"] = saved
        with open(request["response_path"]) as f:
            return json.load(f)

    def test_preflight_rejects_a_tool_name_that_it_does_not_know(self):
        base = tempfile.mkdtemp()
        try:
            write(os.path.join(base, "bin", "yosys"), "#!/bin/sh\necho 'Yosys 0.0'\n")
            os.chmod(os.path.join(base, "bin", "yosys"), 0o755)
            write(os.path.join(base, "pdk", "demo", "libs.ref", "cells", "lib", "a.lib"), "library (a) {}\n")
            kit = {"pdk_root": os.path.join(base, "pdk"), "pdk": "demo"}
            # A name with a wrong spelling: no tool was checked under this name.
            response = self.preflight(base, dict(kit, tools=["yosys", "yosyyys"]))
            self.assertEqual(response["status"], "failed")
            self.assertNotIn("tools_failed", response["measurements"])
            message = response["diagnostics"][0]["message"]
            self.assertIn("'yosyyys'", message)
            self.assertIn("yosys, ", message)  # the names that the check knows
            # A value that is no list of names.
            for value in ("yosys", ["yosys", 3], {"yosys": True}):
                response = self.preflight(base, dict(kit, tools=value))
                self.assertEqual(response["status"], "failed", value)
                self.assertIn("must be a list of tool names", response["diagnostics"][0]["message"])
            # Negative control: a known name is checked. An empty list is the default: all tools.
            response = self.preflight(base, dict(kit, tools=["yosys"]))
            m = response["measurements"]
            self.assertEqual((response["status"], m["tools_ok"]["value"], m["tools_failed"]["value"]), ("completed", 1, 0))
            self.assertEqual(self.preflight(base, dict(kit, tools=[]))["measurements"]["tools_ok"]["value"], 1)
        finally:
            shutil.rmtree(base)


    def test_preflight_counts_compressed_and_systemverilog_views(self):
        base = tempfile.mkdtemp()
        try:
            cells = os.path.join(base, "pdk", "demo", "libs.ref", "cells")
            # A kit with a compressed LEF file, a SystemVerilog library, a GDS archive of another kind and a view
            # directory that the check does not know.
            for name in ("lef/demo.lef.gz", "lef/demo.TLEF", "verilog/demo.sv", "gds/demo.gds.zip", "spice/demo.spice", "spice/demo.cdl"):
                write(os.path.join(cells, name), "x\n")
            response = self.preflight(base, {"tools": ["yosys"], "pdk_root": os.path.join(base, "pdk"), "pdk": "demo"})
            self.assertIn("pdk demo library cells: lib 0, lef 2, gds 0 (1 other file), verilog 1; other views: spice 2", response["report"])
            other = [d["message"] for d in response["diagnostics"] if "gds" in d["message"] and "not counted" in d["message"]]
            self.assertEqual(len(other), 1)
            self.assertIn("demo.gds.zip", other[0])
            # Negative control: a kit with the plain names has one file in each view and no warning about a view.
            plain = os.path.join(base, "pdk", "plain", "libs.ref", "cells")
            for name in ("lib/a.lib", "lef/a.lef", "gds/a.gds", "verilog/a.v"):
                write(os.path.join(plain, name), "x\n")
            response = self.preflight(base, {"tools": ["yosys"], "pdk_root": os.path.join(base, "pdk"), "pdk": "plain"})
            self.assertIn("pdk plain library cells: lib 1, lef 1, gds 1, verilog 1", response["report"])
            self.assertEqual([d["message"] for d in response["diagnostics"] if "not counted" in d["message"]], [])
        finally:
            shutil.rmtree(base)


if __name__ == "__main__":
    unittest.main()
