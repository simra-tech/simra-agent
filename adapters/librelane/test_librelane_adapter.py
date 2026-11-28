"""Tests of the LibreLane run reader, the comparison of two runs and the request checks of the replay.
The run directories are made in a temporary directory: small files with the structure of a LibreLane run."""

import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)

import librelane_adapter  # noqa: E402
import librelane_run as reader  # noqa: E402

FIX = os.path.join(os.path.dirname(HERE), "openroad", "fixtures")
CORNERS = ["nom_fast_1p32V_m40C", "nom_slow_1p08V_125C", "nom_typ_1p20V_25C"]
TYP = "nom_typ_1p20V_25C"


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
            return json.load(f)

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

    def test_repair_pattern_and_unfinished_step(self):
        run = make_run(self.design, "r1", mid_corners=CORNERS, repair_log="hold_one_sweep.log")
        os.remove(os.path.join(run, "38-openroad-stamidpnr-2", "state_out.json"))
        found = self.warnings(self.call("read", {"run": "runs/r1"}))
        self.assertTrue(any("one pass for each violating end point" in w for w in found))
        self.assertTrue(any("has no state_out.json" in w for w in found))

    def add_rcx(self, run, spef):
        """An extraction step with one SPEF file for each corner directory, as the flow writes it."""
        for corner in ("nom", "max"):
            target = os.path.join(run, "45-openroad-rcx", corner, "a.{}.spef".format(corner))
            os.makedirs(os.path.dirname(target), exist_ok=True)
            shutil.copy(os.path.join(FIX, spef), target)
        write(os.path.join(run, "45-openroad-rcx", "config.json"), {"meta": {"step": "OpenROAD.RCX"}})
        write(os.path.join(run, "45-openroad-rcx", "state_in.json"), {"metrics": {}})
        write(os.path.join(run, "45-openroad-rcx", "state_out.json"), {"metrics": {}})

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

    def test_compare_other_input(self):
        make_run(self.design, "base", mid_corners=CORNERS)
        make_run(self.design, "d4", settings={"CTS_X": 50}, netlist="module a; wire w; endmodule\n", mid_corners=CORNERS)
        response = self.call("compare", {"run": "runs/d4", "against": "runs/base"})
        self.assertEqual(response["measurements"]["effect"]["status"], "failed")
        self.assertIn("another input differs", self.warnings(response)[0])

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
SIMRA_TEST_STEP selects a fault: "cut_state" (a state_out.json that ends after its first byte) or "exit" (the
files of a completed step, and the exit code 255)."""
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
for corner in config.get("PNR_CORNERS") or []:
    own["timing__setup__ws__corner:" + corner] = round(config.get("CLOCK_PERIOD", 9.1) - 7.5, 6)
    own["timing__hold__ws__corner:" + corner] = 0.03
metrics = dict(state.get("metrics") or {})
metrics.update(own)
fault = os.environ.get("SIMRA_TEST_STEP")
for name, text in (("or_metrics_out.json", json.dumps(own)), ("sta.log", "\n"),
                   ("state_out.json", "{" if fault == "cut_state" else json.dumps({"metrics": metrics}))):
    with open(os.path.join(out, name), "w") as f:
        f.write(text)
sys.exit(255 if fault == "exit" else 0)
'''
SLOW = "nom_slow_1p08V_125C"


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


if __name__ == "__main__":
    unittest.main()
