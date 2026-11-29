"""Tests of the OpenROAD log readers and the parse operation. The fixtures are logs of public designs
(examples/acc-sg13g2, examples/shreg-sg13g2), shortened."""

import hashlib
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)

import openroad_adapter  # noqa: E402
import openroad_log as orlog  # noqa: E402
import openroad_spef as orspef  # noqa: E402

FIX = os.path.join(HERE, "fixtures")


def patterns(name):
    text = orlog.read_text(os.path.join(FIX, name))
    found = orlog.messages(text)
    hold = [t for t in orlog.repair_tables(text) if t["kind"] == "hold"]
    return hold, [f["pattern"] for t in hold for f in orlog.diagnose_repair(t, found)]


class RepairTables(unittest.TestCase):
    def test_buffer_limit(self):
        hold, found = patterns("hold_buffer_limit.log")
        self.assertEqual(hold[0]["endpoints_found"], 11976)
        self.assertEqual(hold[0]["final"]["buffers"], 7971)
        self.assertIn("buffer_limit", found)
        self.assertNotIn("one_pass_per_endpoint", found)

    def test_one_sweep(self):
        hold, found = patterns("hold_one_sweep.log")
        self.assertAlmostEqual(hold[0]["final"]["wns"], -0.404)
        self.assertIn("one_pass_per_endpoint", found)
        self.assertNotIn("buffer_limit", found)

    def test_second_sweep_is_margin_only(self):
        _, found = patterns("hold_second_sweep.log")
        self.assertEqual(found, ["margin_only"])

    def test_negative_control_closed_repair_is_silent(self):
        hold, found = patterns("hold_closed.log")
        self.assertTrue(hold)
        self.assertEqual(found, [])

    def test_a_header_of_two_lines_and_the_table_of_another_tool(self):
        """The setup table has a header of two lines: its last row is read. The table of the legalizer is not a
        repair. A message after the setup table is not a message about the hold table."""
        found = orlog.messages(COMBINED_REPAIR_LOG)
        tables = orlog.repair_tables(COMBINED_REPAIR_LOG)
        self.assertEqual([(t["kind"], t["line"], t["endpoints_found"]) for t in tables], [("setup", 5, 19), ("hold", 18, 37)])
        setup, hold = tables
        self.assertEqual(setup["columns"], ["iter", "removed_buffers", "resized_gates", "inserted_buffers", "cloned_gates", "pin_swaps",
                                            "area", "wns", "tns", "viol_endpts", "worst_endpoint"])
        # The second header line is not a row, and the marks after the iteration are not part of the number.
        self.assertEqual([row["iteration"] for row in setup["rows"]], [0, 10, 1144])
        self.assertEqual(setup["final"]["worst_endpoint"], "_5611_/D")
        self.assertEqual(orlog.last_row(setup), {"wns": -1.422, "tns": -9.1, "buffers": 303})
        self.assertEqual(orlog.last_row(hold), {"wns": 0.117, "tns": 0.0, "buffers": 39})
        # RSZ-0062 is in the log one time, after the setup table: it is a message of the setup repair.
        self.assertIn("RSZ-0062", setup["codes"])
        self.assertNotIn("RSZ-0062", hold["codes"])
        self.assertEqual(orlog.diagnose_repair(hold, found), [])
        other = [t for t in orlog.iteration_tables(COMBINED_REPAIR_LOG) if not t["repair"]]
        self.assertEqual([(t["kind"], t["columns"]) for t in other], [("other", ["iteration", "total_violations", "illegal_cells", "illegal_sites"])])
        # Control: the same message after the hold table is about the hold table.
        text = COMBINED_REPAIR_LOG.replace("[INFO RSZ-0032] Inserted 39 hold buffers.\n",
                                           "[INFO RSZ-0032] Inserted 39 hold buffers.\n[WARNING RSZ-0064] Unable to repair all hold checks within margin.\n")
        hold = orlog.repair_tables(text)[1]
        self.assertEqual([f["pattern"] for f in orlog.diagnose_repair(hold, orlog.messages(text))], ["margin_only"])
        # Control: a table that a caller made, without codes, takes the messages of the caller.
        del hold["codes"]
        self.assertEqual([f["pattern"] for f in orlog.diagnose_repair(hold, found)], ["margin_only"])

    def test_the_tables_of_a_real_log(self):
        # A setup table with a header of two lines (its repair closed), then a hold table.
        tables = orlog.repair_tables(orlog.read_text(os.path.join(FIX, "hold_closed.log")))
        self.assertEqual([t["kind"] for t in tables], ["setup", "hold"])
        self.assertEqual(orlog.last_row(tables[0]), {"wns": 0.195, "tns": 0.0, "buffers": 3})
        self.assertEqual(len(tables[0]["rows"]), 5)
        # The table of the global placement (Iteration | Overflow | HPWL) is not a repair; the table of repair_design is.
        text = orlog.read_text(os.path.join(FIX, "placed_repair_before_and_after.log"))
        self.assertEqual([(t["repair"], t["columns"][1]) for t in orlog.iteration_tables(text)], [(False, "overflow"), (True, "area")])
        self.assertEqual(len(orlog.repair_tables(text)), 1)


# A step log with a setup repair that did not close (a header of two lines, rows with a mark after the iteration),
# a hold repair that closed, and the table of the legalizer of the detailed placement. The forms are those of
# OpenROAD 26Q4.
COMBINED_REPAIR_LOG = """+ repair_timing -verbose -setup -setup_margin 0.05 -max_buffer_percent 50.0
[INFO RSZ-0100] Repair move sequence: UnbufferMove SizeUpMove SwapPinsMove BufferMove CloneMove SplitLoadMove
[INFO RSZ-0094] Found 19 endpoints with setup violations.
[INFO RSZ-0099] Repairing 19 out of 19 (100.00%) violating endpoints...
   Iter   | Removed | Resized | Inserted | Cloned |  Pin  |   Area   |    WNS   |    TNS     |  Viol  |  Worst
          | Buffers |  Gates  | Buffers  |  Gates | Swaps |          |          |            | Endpts | Endpoint
------------------------------------------------------------------------------------------------------------------------------
       0* |       0 |       0 |        0 |      0 |     0 |    +0.0% |   -2.769 |      -24.9 |     19 | _5610_/D
      10* |       0 |       0 |        6 |      0 |     4 |    +0.1% |   -2.690 |      -23.7 |     19 | _5610_/D
    1144+ |      25 |     330 |      303 |      0 |   181 |   +11.2% |   -1.422 |       -9.1 |     13 | _5611_/D
    final |      25 |     330 |      303 |      0 |   181 |   +11.2% |   -1.422 |       -9.1 |     13 | _5611_/D
------------------------------------------------------------------------------------------------------------------------------
[INFO RSZ-0059] Removed 25 buffers.
[INFO RSZ-0040] Inserted 303 buffers.
[WARNING RSZ-0062] Unable to repair all setup violations.
+ repair_timing -verbose -hold -setup_margin 0.05 -hold_margin 0.1 -max_buffer_percent 50.0
[INFO RSZ-0046] Found 37 endpoints with hold violations.
Iteration | Resized | Buffers | Cloned Gates |   Area   |   WNS   |   TNS   | Endpoint
--------------------------------------------------------------------------------------
        0 |       0 |       0 |            0 |    +0.0% |  -0.071 |  -1.059 | _5583_/D
    final |       0 |      39 |            0 |    +1.7% |   0.117 |   0.000 | _5598_/D
--------------------------------------------------------------------------------------
[INFO RSZ-0032] Inserted 39 hold buffers.
+ detailed_placement -max_displacement  500 100
[INFO DPL-1102] Legalizing using negotiation legalizer.
          |      Total |  Illegal |  Illegal
Iteration | Violations |    Cells |    Sites
---------------------------------------------
        0 |       1824 |       384 |      1304
        5 |          0 |         0 |         0
Negotiation phase 1 converged at iteration 5.
"""


class OtherReaders(unittest.TestCase):
    def test_global_route(self):
        route = orlog.global_route(orlog.read_text(os.path.join(FIX, "global_route.log")))
        self.assertEqual(route["total"]["demand"], 6949)
        self.assertAlmostEqual(route["total"]["usage_pct"], 17.11)
        self.assertEqual(route["total"]["overflow"], 0)
        self.assertEqual(len(route["congestion"]), 7)
        self.assertEqual(route["wirelength_um"], 78357)

    def test_library_loads(self):
        loads = orlog.library_loads(orlog.read_text(os.path.join(FIX, "global_route.log")))
        self.assertEqual({e["corner"] for e in loads}, {"nom_typ_1p20V_25C"})

    def test_label_mismatch(self):
        header = orlog.liberty_conditions(os.path.join(FIX, "typ_named_slow.lib"))
        self.assertEqual(header["voltage"], 1.2)
        wrong = orlog.label_mismatch("nom_slow_1p08V_125C", header)
        self.assertEqual(len(wrong), 2)

    def test_negative_control_right_label_is_silent(self):
        header = orlog.liberty_conditions(os.path.join(FIX, "slow.lib"))
        self.assertEqual(orlog.label_mismatch("nom_slow_1p08V_125C", header), [])
        self.assertEqual(orlog.label_mismatch("my_corner", header), [])
        self.assertEqual(orlog.corner_conditions("nom_fast_1p32V_m40C")["temperature"], -40)


def liberty_header(path, name, voltage, temperature):
    """A test header, not a PDK file: the nominal conditions of a library."""
    with open(path, "w") as f:
        f.write("library ({}) {{\n  nom_process : 1;\n  nom_temperature : {};\n  nom_voltage : {};\n  cell (demo_inv_1) {{\n  }}\n}}\n".format(
            name, temperature, voltage))


class CornerLabels(unittest.TestCase):
    """The conditions that a corner name states, against the header of the library that the corner loads."""

    def test_corner_names_of_more_than_one_convention(self):
        # The voltage first with 'p' and 'V', or the temperature first with 'v'; 'm' or 'n' for a value below zero;
        # a voltage without 'V' at the end; capital or small letters.
        for name, voltage, temperature in (("nom_slow_1p08V_125C", 1.08, 125), ("nom_fast_1p32V_m40C", 1.32, -40),
                                           ("nom_ss_100C_1v60", 1.6, 100), ("max_tt_025C_1v80", 1.8, 25),
                                           ("min_ff_n40C_1v95", 1.95, -40), ("nom_tt_025C_5v00", 5.0, 25),
                                           ("nom_TT_1P8_25C", 1.8, 25), ("ss_1p08v_125c", 1.08, 125)):
            stated = orlog.corner_conditions(name)
            self.assertIsNotNone(stated, name)
            self.assertAlmostEqual(stated["voltage"], voltage, msg=name)
            self.assertAlmostEqual(stated["temperature"], temperature, msg=name)
        self.assertEqual(orlog.corner_conditions("nom_ss_100C_1v60")["process"], "ss")
        self.assertEqual(orlog.corner_conditions("nom_slow_1p08V_125C")["process"], "slow")
        self.assertIsNone(orlog.corner_conditions("my_corner"))

    def test_a_typical_library_under_a_slow_label_is_a_mismatch(self):
        with tempfile.TemporaryDirectory() as work:
            typical, slow = os.path.join(work, "typical.lib"), os.path.join(work, "slow.lib")
            liberty_header(typical, "demo__tt_025C_1v80", 1.8, 25)
            liberty_header(slow, "demo__ss_100C_1v60", "1.6000000000", "100.00000000")
            check = orlog.label_check("nom_ss_100C_1v60", orlog.liberty_conditions(typical))
            self.assertEqual(check["status"], "mismatch")
            self.assertEqual(len(check["differences"]), 2)
            self.assertIn("1.8 V (the corner name says 1.6 V)", check["differences"][0])
            self.assertIn("25 C (the corner name says 100 C)", check["differences"][1])
            # The function that the librelane adapter calls gives the same differences.
            self.assertEqual(orlog.label_mismatch("nom_ss_100C_1v60", orlog.liberty_conditions(typical)), check["differences"])
            # Negative control: the slow library under the slow label, and the typical one under the typical label.
            self.assertEqual(orlog.label_check("nom_ss_100C_1v60", orlog.liberty_conditions(slow)),
                             {"status": "match", "differences": [], "not_checked": []})
            self.assertEqual(orlog.label_check("max_tt_025C_1v80", orlog.liberty_conditions(typical))["status"], "match")
            self.assertEqual(orlog.label_mismatch("min_ff_n40C_1v95", {"voltage": 1.95, "temperature": -40.0}), [])

    def test_a_name_that_the_reader_cannot_read_is_not_checked(self):
        header = {"voltage": 1.8, "temperature": 25.0}
        check = orlog.label_check("my_corner", header)
        self.assertEqual((check["status"], check["differences"]), ("not checked", []))
        self.assertEqual(len(check["not_checked"]), 2)
        self.assertIn("my_corner", check["not_checked"][0])
        # The list of differences stays empty for such a name: 'not checked' is in label_check only.
        self.assertEqual(orlog.label_mismatch("my_corner", header), [])
        # Two voltages in one name: the reader does not choose one. The temperature is still compared.
        two = orlog.label_check("fast_1p32V_3p6V_m40C", {"voltage": 1.32, "temperature": -40.0})
        self.assertEqual((two["status"], two["differences"]), ("not checked", []))
        self.assertIn("1p32V, 3p6V", two["not_checked"][0])
        wrong = orlog.label_check("fast_1p32V_3p6V_m40C", {"voltage": 1.32, "temperature": 25.0})
        self.assertEqual(wrong["status"], "mismatch")
        # A header without the nominal conditions.
        blank = orlog.label_check("nom_ss_100C_1v60", {"voltage": None, "temperature": None})
        self.assertEqual(blank["status"], "not checked")
        self.assertIn("no nom_voltage line", blank["not_checked"][0])

    def test_a_header_that_states_its_conditions_in_two_places(self):
        # A library can have the nom_ lines and a group of default operating conditions. Some public kits have pad
        # libraries where the two do not agree.
        text = ("library (\"demo_pad_ff_n40C_1v95\") {{\n\tnom_process : 1.000000;\n\tnom_temperature : {};\n\tnom_voltage : {};\n"
                "\t operating_conditions (\"ff_1.95_-40\") {{ \n\t\tprocess          : 1.0\t\t;\n\t\ttemperature      : -40\t\t;\n"
                "\t\tvoltage          : 1.95\t;\n\t\ttree_type        : \"balanced_tree\" ;\n\t}}\n"
                "\t default_operating_conditions : \"ff_1.95_-40\";\n\tcell (\"demo_pad\") {{\n\t}}\n}}\n")
        with tempfile.TemporaryDirectory() as work:
            def header(nom_temperature, nom_voltage):
                with open(os.path.join(work, "pad.lib"), "w") as f:
                    f.write(text.format(nom_temperature, nom_voltage))
                return orlog.liberty_conditions(os.path.join(work, "pad.lib"))

            agree = header("-40.000000", "1.950000")
            self.assertEqual(agree["conditions"], {"name": "ff_1.95_-40", "process": 1.0, "voltage": 1.95, "temperature": -40.0})
            self.assertEqual((agree["voltage"], agree["temperature"], agree["operating_conditions"]), (1.95, -40.0, "ff_1.95_-40"))
            self.assertEqual(orlog.label_check("nom_ff_n40C_1v95", agree)["status"], "match")
            # The two places differ, and one agrees with the corner name: neither a pass nor a mismatch.
            split = orlog.label_check("nom_ff_n40C_1v95", header("100.000000", "1.800000"))
            self.assertEqual((split["status"], split["differences"]), ("not checked", []))
            self.assertIn("states two voltages: 1.8 V (nom_voltage) and 1.95 V (operating_conditions ff_1.95_-40)", split["not_checked"][0])
            self.assertEqual(orlog.label_mismatch("nom_ff_n40C_1v95", header("100.000000", "1.800000")), [])
            # Both places differ from the corner name: a mismatch.
            wrong = orlog.label_check("nom_ss_100C_1v60", header("-40.000000", "1.950000"))
            self.assertEqual(wrong["status"], "mismatch")
            self.assertEqual(wrong["differences"][0], "voltage 1.95 V (the corner name says 1.6 V)")
            # A header with the group only (no nom_ lines) is compared with the group.
            with open(os.path.join(work, "group.lib"), "w") as f:
                f.write("library (demo) {\n  operating_conditions (slow) { process : 1; temperature : 125; voltage : 1.08; }\n"
                        "  default_operating_conditions : slow;\n  cell (x) {\n  }\n}\n")
            only = orlog.liberty_conditions(os.path.join(work, "group.lib"))
            self.assertEqual((only["voltage"], only["conditions"]["voltage"], only["conditions"]["temperature"]), (None, 1.08, 125.0))
            self.assertEqual(orlog.label_check("nom_slow_1p08V_125C", only)["status"], "match")
            self.assertEqual(orlog.label_check("nom_typ_1p20V_25C", only)["status"], "mismatch")


class ParseOperation(unittest.TestCase):
    def run_parse(self, inputs, root=FIX):
        with tempfile.TemporaryDirectory() as work:
            request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "openroad", "operation": "parse",
                       "inputs": inputs, "root": root, "work_dir": work, "response_path": os.path.join(work, "response.json")}
            path = os.path.join(work, "request.json")
            with open(path, "w") as f:
                json.dump(request, f)
            self.assertEqual(openroad_adapter.main(["openroad_adapter.py", path]), 0)
            with open(request["response_path"]) as f:
                return json.load(f)

    def test_parse_buffer_limit(self):
        response = self.run_parse({"log": "hold_buffer_limit.log", "liberty": ["slow.lib"]})
        self.assertEqual(response["status"], "completed")
        self.assertEqual(response["measurements"]["errors"]["value"], 1)
        severities = [d["severity"] for d in response["diagnostics"]]
        self.assertIn("error", severities)
        self.assertTrue(any("buffer_limit" in d["message"] for d in response["diagnostics"]))
        self.assertTrue(any(line.startswith("liberty slow.lib") for line in response["report"]))

    def test_parse_route(self):
        response = self.run_parse({"log": "global_route.log"})
        self.assertEqual(response["measurements"]["route_overflow"]["value"], 0)
        self.assertEqual(response["diagnostics"], [])

    def test_missing_log_fails(self):
        self.assertEqual(self.run_parse({"log": "none.log"})["status"], "failed")

    def test_parse_hashes_requested_liberty_files(self):
        with tempfile.TemporaryDirectory() as root:
            with open(os.path.join(root, "step.log"), "w") as f:
                f.write("worst slack max 1\n")
            libraries = {"first.lib": b"library(first) {\n}\n", "second.lib": b"library(second) {\n}\n",
                         "broken.lib.gz": b"damaged gzip data"}
            for name, data in libraries.items():
                with open(os.path.join(root, name), "wb") as f:
                    f.write(data)

            def parse(names):
                return self.run_parse({"log": "step.log", "liberty": names}, root)

            self.assertTrue(parse(["first.lib", "second.lib"])["input_files"]["complete"])
            self.assertFalse(parse(["first.lib", "missing.lib"])["input_files"]["complete"])
            response = parse(["first.lib", "missing.lib", "broken.lib.gz", "second.lib"])
            self.assertEqual(response["status"], "completed")
            inputs = response["input_files"]
            self.assertFalse(inputs["complete"])
            entries = {f["path"]: f for f in inputs["files"]}
            self.assertEqual(set(entries), {"step.log", *libraries})
            for name, data in libraries.items():
                self.assertEqual(entries[name], {"path": name, "role": "liberty", "bytes": len(data),
                                                 "sha256": hashlib.sha256(data).hexdigest()})
            warnings = [d["message"] for d in response["diagnostics"] if d["severity"] == "warning"]
            self.assertIn("the Liberty file missing.lib is not there", warnings)
            self.assertTrue(any("broken.lib.gz cannot be read" in w for w in warnings))

    def test_corner_labels_of_the_loaded_libraries(self):
        load = "Reading timing library for the '{}' corner at '/pdk/lib/{}'\u2026\n"
        with tempfile.TemporaryDirectory() as root:
            liberty_header(os.path.join(root, "demo__tt_025C_1v80.lib"), "demo__tt_025C_1v80", 1.8, 25)
            liberty_header(os.path.join(root, "demo__ss_100C_1v60.lib"), "demo__ss_100C_1v60", 1.6, 100)

            def parse(text, liberty=None):
                with open(os.path.join(root, "sta.log"), "w") as f:
                    f.write(text)
                return self.run_parse(dict({"log": "sta.log"}, **({"liberty": liberty} if liberty else {})), root=root)

            # The slow corner loaded the typical library.
            both = ["demo__tt_025C_1v80.lib", "demo__ss_100C_1v60.lib"]
            wrong = parse(load.format("nom_tt_025C_1v80", "demo__tt_025C_1v80.lib") + load.format("nom_ss_100C_1v60", "demo__tt_025C_1v80.lib"), both)
            check = wrong["measurements"]["corner_label_check"]
            self.assertEqual((check["status"], check["value"]), ("failed", None))
            self.assertTrue(check["reason"].startswith("mismatch: "))
            warnings = [d["message"] for d in wrong["diagnostics"] if d["severity"] == "warning"]
            self.assertEqual(len(warnings), 1)
            self.assertIn("nom_ss_100C_1v60", warnings[0])
            self.assertIn("1.8 V (the corner name says 1.6 V)", warnings[0])
            self.assertIn("corner label nom_tt_025C_1v80 with demo__tt_025C_1v80.lib: match", wrong["report"])
            self.assertEqual([f["role"] for f in wrong["input_files"]["files"]], ["log", "liberty", "liberty"])
            # Negative control: each corner with its library. A log names a .lib file that the kit has as .lib.gz.
            right = parse(load.format("nom_tt_025C_1v80", "demo__tt_025C_1v80.lib") + load.format("nom_ss_100C_1v60", "demo__ss_100C_1v60.lib.gz"), both)
            self.assertEqual(right["measurements"]["corner_label_check"]["value"], 1)
            self.assertEqual(right["diagnostics"], [])
            # A name that the reader cannot read is 'not checked', with a warning: never a pass.
            unread = parse(load.format("my_corner", "demo__tt_025C_1v80.lib"), both)
            check = unread["measurements"]["corner_label_check"]
            self.assertEqual((check["status"], check["value"]), ("missing", None))
            self.assertTrue(check["reason"].startswith("not checked: "))
            self.assertIn("my_corner", check["reason"])
            self.assertEqual([d["severity"] for d in unread["diagnostics"]], ["warning"])
            # Without the library as an input the check did not run: the measurement says so.
            alone = parse(load.format("nom_ss_100C_1v60", "demo__tt_025C_1v80.lib"))
            check = alone["measurements"]["corner_label_check"]
            self.assertEqual(check["status"], "missing")
            self.assertIn("not checked: ", check["reason"])
            self.assertIn("demo__tt_025C_1v80.lib is not an input", check["reason"])
            # A log that loads no library has no such check.
            self.assertNotIn("corner_label_check", parse("[INFO GRT-0001] nothing\n")["measurements"])


    def test_the_messages_of_opensta_are_counted(self):
        """OpenSTA prints 'Error: 171 ...' and 'Warning 1212: ...', without brackets. They are messages."""
        # A run of OpenSTA 3.1.0 that could not read its netlist: one error, in line 1.
        response = self.run_parse({"log": "sta_signed_syntax_error.log"})
        self.assertEqual((response["measurements"]["errors"]["value"], response["measurements"]["warnings"]["value"]), (1, 0))
        self.assertEqual([(d["severity"], d["message"], d["source"]) for d in response["diagnostics"]],
                         [("error", "[STA-0171] fir.nl.v line 8, syntax error", "sta_signed_syntax_error.log:1")])
        # A run with 10 warnings of one number about its library.
        response = self.run_parse({"log": "sta_library_ps.log"})
        self.assertEqual((response["measurements"]["errors"]["value"], response["measurements"]["warnings"]["value"]), (0, 10))
        self.assertIn("warning STA-1212 x10 (line 1)", " ".join(response["report"]))
        with tempfile.TemporaryDirectory() as root:
            def errors(text):
                with open(os.path.join(root, "x.log"), "w") as f:
                    f.write(text)
                response = self.run_parse({"log": "x.log"}, root=root)
                return response["measurements"]["errors"]["value"], [d["message"] for d in response["diagnostics"]]

            # The same message as OpenROAD prints it and as OpenSTA prints it: one code, two messages.
            self.assertEqual(errors("[ERROR STA-0171] a.v line 8, syntax error\nError: 171 b.v line 9, syntax error\n"),
                             (2, ["[STA-0171] a.v line 8, syntax error"]))
            # A message without a number is counted for each text.
            self.assertEqual(errors("Error: cannot open file a.sdc\nError: cannot open file b.sdc\n"),
                             (2, ["cannot open file a.sdc", "cannot open file b.sdc"]))
            # The line of a Tcl script after an error names the code of that error. It is not a second error.
            self.assertEqual(errors("[ERROR RSZ-0060] Max buffer count reached.\nError: resizer.tcl, 58 RSZ-0060\n"),
                             (1, ["[RSZ-0060] Max buffer count reached."]))
            # Without the message before it, that line is the only mark of the error.
            self.assertEqual(errors("Error: resizer.tcl, 58 RSZ-0060\n"), (1, ["[RSZ-0060] resizer.tcl, 58 RSZ-0060"]))
            # Control: a line that only has the word in it is no message.
            self.assertEqual(errors("Errors: 0\nNo Error: all checks met\nWarnings found: 0\n"), (0, []))
        # Control: a real step log with one error message and its Tcl line has one error, as before.
        self.assertEqual(self.run_parse({"log": "hold_buffer_limit.log"})["measurements"]["errors"]["value"], 1)

    def test_a_combined_repair_log(self):
        with tempfile.TemporaryDirectory() as root:
            with open(os.path.join(root, "resizer.log"), "w") as f:
                f.write(COMBINED_REPAIR_LOG)
            response = self.run_parse({"log": "resizer.log"}, root=root)
        m = response["measurements"]
        self.assertEqual((m["repair1_rows"]["value"], m["repair1_wns_ns"]["value"], m["repair1_tns_ns"]["value"], m["repair1_buffers"]["value"]),
                         (3, -1.422, -9.1, 303))
        self.assertEqual((m["repair2_wns_ns"]["value"], m["repair2_buffers"]["value"]), (0.117, 39))
        # Two repairs. The table of the legalizer is in the report, and it is not a third repair.
        self.assertNotIn("repair3_rows", m)
        self.assertIn("table at line 27 is not a repair table (columns: total violations, illegal cells, illegal sites): not counted as a repair",
                      response["report"])
        self.assertEqual([d for d in response["diagnostics"] if "margin_only" in d["message"]], [])
        self.assertIn("repair table 1 (setup) at line 5: 3 rows, end points found 19, last row wns -1.422 tns -9.1 buffers 303.0", response["report"])


class TimingCheck(unittest.TestCase):
    """The logs are of public designs (see fixtures/README.md)."""

    def check(self, name, time_unit=None, text=None, **limits):
        text = orlog.read_text(os.path.join(FIX, name)) if text is None else text
        report = orlog.timing_report(text, time_unit)
        return report, orlog.design_violations(text), orlog.check_timing(report, orlog.design_violations(text), **limits)

    def test_signed_netlist_is_not_run(self):
        report, _, (status, reasons) = self.check("sta_signed_syntax_error.log")
        self.assertEqual(status, "not run")
        self.assertEqual(report["paths"], 0)
        self.assertIn("line 1: Error: 171 fir.nl.v line 8, syntax error", reasons[0])

    def test_renamed_module_is_not_run(self):
        _, _, (status, reasons) = self.check("sta_not_a_module.log")
        self.assertEqual(status, "not run")
        self.assertIn("acc is not a verilog module", reasons[0])

    def test_negative_control_a_timing_log_is_valid(self):
        report, violations, (status, reasons) = self.check("sta_valid.log")
        self.assertEqual((status, reasons), ("valid", []))
        # The worst slack is the slack of the path report. The wns line is 0 for each slack that is not negative.
        self.assertAlmostEqual(report["worst_slack"], 2.052)
        self.assertAlmostEqual(report["wns"], 0.0)
        self.assertAlmostEqual(report["slack_lines"][0]["value"], 2.052)
        self.assertEqual((report["period"], report["period_source"], report["time_unit"], report["time_unit_source"]), (None, None, "ns", "assumed"))
        self.assertAlmostEqual(report["window"], 7.1)
        self.assertEqual(report["worst_path"]["stages"], 21)
        self.assertEqual(report["worst_path"]["logic_depth"], 20)
        self.assertEqual(violations["remaining"], {})

    def test_check_before_placement_is_invalid(self):
        report, violations, (status, reasons) = self.check("prelayout_no_buffers.log")
        self.assertEqual(status, "invalid check")
        self.assertAlmostEqual(report["worst_slack"], -158.792)
        self.assertAlmostEqual(report["window"], 10.0)
        self.assertEqual(violations["buffers"], 0)
        self.assertEqual(violations["remaining"], {"slew": 25, "fanout": 1, "capacitance": 1})
        self.assertIn("15.9 clock periods negative", reasons[0])
        self.assertIn("25 max slew", reasons[1])
        self.assertIn("the repair inserted 0 buffers", reasons[1])
        # The reading that the run gives: the worst path is one flip-flop and one cell.
        self.assertEqual((report["worst_path"]["stages"], report["worst_path"]["logic_depth"]), (2, 1))
        self.assertEqual(report["worst_path"]["cells"], ["sg13g2_dfrbpq_2", "sg13g2_mux2_1"])

    def test_limits_are_inputs(self):
        # A higher multiple of the period and a higher count: the same log gives no finding.
        _, _, (status, _) = self.check("prelayout_no_buffers.log", max_slack_periods=20, max_violations=30)
        self.assertEqual(status, "valid")
        # A period given by the caller replaces the period of the path report.
        _, _, (status, reasons) = self.check("prelayout_no_buffers.log", time_unit="ns", clock_period=100, max_violations=30)
        self.assertEqual(status, "valid")
        _, _, (status, reasons) = self.check("prelayout_no_buffers.log", time_unit="ns", clock_period=1, max_slack_periods=100, max_violations=30)
        self.assertEqual(status, "invalid check")
        _, _, (status, reasons) = self.check("sta_valid.log", clock_period=0.1, max_slack_periods=0)
        self.assertEqual(status, "valid", "a slack that is not negative is never beyond the limit")

    def test_violations_left_after_a_repair(self):
        # The accumulator before the placement: the repair inserted buffers, fanout violations remain, the slack is small.
        report, violations, (status, reasons) = self.check("prelayout_fanout_left.log")
        self.assertEqual(violations["found"], {"fanout": 200})
        self.assertEqual(violations["buffers"], 66)
        self.assertEqual(violations["remaining"], {"fanout": 25})
        self.assertEqual((status, reasons), ("valid", []))
        _, _, (status, _) = self.check("prelayout_fanout_left.log", max_violations=25)
        self.assertEqual(status, "valid")

    def test_negative_control_repair_logs_without_timing_reports(self):
        # A log of a flow step with a hold repair table has slack numbers in the table only: no violation tables.
        text = orlog.read_text(os.path.join(FIX, "hold_closed.log"))
        self.assertEqual(orlog.design_violations(text)["remaining"], {})


class TimingEvidence(unittest.TestCase):
    """What counts as a timing result, the clock period, the time unit, the violation tables and the path."""

    check = TimingCheck.check

    def test_a_path_header_without_a_slack_line_is_not_run(self):
        report, _, (status, reasons) = self.check(None, text="Startpoint: u0 (rising edge-triggered flip-flop clocked by clk)\n")
        self.assertEqual((report["paths"], report["incomplete_paths"]), (0, 1))
        self.assertEqual(status, "not run")
        self.assertIn("1 path header without a slack line", reasons[0])
        # A header, then an error, then nothing: the path is not complete.
        report, _, (status, _) = self.check(None, text="Startpoint: u0\nEndpoint: u1\nError: out of memory\n")
        self.assertEqual(status, "not run")
        # A text that only starts like a summary line is not one.
        _, _, (status, _) = self.check(None, text="wns max 0 paths reported\n")
        self.assertEqual(status, "not run")

    def test_compact_report_formats(self):
        """One run (ca at 20 ns, cb at 2 ns; setup slack -0.030 ns on cb, hold slack 0.390 ns) in the compact formats
        of report_checks and in the summary lines of a flow script. Each of them is a timing result."""
        end, _, (status, _) = self.check("sta_format_end.log")
        self.assertEqual(status, "valid")
        self.assertEqual([(s["form"], s["check"], s["group"], s["endpoint"], s["met"]) for s in end["slack_lines"]], [
            ("end", "setup", "ca", "_154_/D", True), ("end", "setup", "cb", "_138_/D", False),
            ("end", "hold", "ca", "_147_/D", True), ("end", "hold", "cb", "_131_/D", True)])
        self.assertEqual((end["worst_slack"], end["worst_check"], end["setup_slack"], end["hold_slack"]), (-0.030, "setup", -0.030, 0.390))
        # A row of a compact table is not a path report: no count of paths, no stages.
        self.assertEqual((end["paths"], end["worst_path"]), (0, None))
        for name in ("sta_format_summary.log", "sta_format_slack_only.log"):
            with self.subTest(name=name):
                report, _, (status, _) = self.check(name)
                self.assertEqual(status, "valid")
                self.assertEqual([s["value"] for s in report["slack_lines"]], [17.970, -0.030, 0.390, 0.390])
                # These two tables do not name their check.
                self.assertEqual((report["worst_slack"], report["worst_check"], report["setup_slack"], report["hold_slack"]),
                                 (-0.030, None, None, None))
        flow, _, (status, _) = self.check("sta_flow_summary.log")
        self.assertEqual(status, "valid")
        self.assertEqual([(s["kind"], s["check"], s["corner"]) for s in flow["summaries"]], [
            (kind, check, "nom_slow_1p08V_125C") for kind in ("worst_slack", "wns", "tns") for check in ("max", "min")])
        self.assertAlmostEqual(flow["setup_slack"], -0.030458636, places=9)
        self.assertAlmostEqual(flow["hold_slack"], 0.390373439, places=9)
        self.assertEqual((flow["worst_check"], flow["slack_lines"]), ("setup", []))
        # The clocks of the log have two periods and a compact row does not show its launch clock: no period.
        self.assertIsNone(end["period"])
        self.assertFalse(orlog.slack_limit(end)["evaluated"])
        # Control: a format without a slack (-format short) and a table without a row are no timing result, and a
        # line '<name>: <value>' is a slack only below its title.
        short = ("Startpoint: _139_ (rising edge-triggered flip-flop clocked by cb)\n"
                 "Endpoint: _138_ (rising edge-triggered flip-flop clocked by cb)\nPath Group: cb\nPath Type: max\n\n")
        for text in (short, "Startpoint                           Endpoint                                Slack\n" + "-" * 81 + "\n\n",
                     "Group                                   Slack\n" + "-" * 45 + "\n\n", "nom_slow_1p08V_125C: -0.03\n",
                     "Worst Slack (Setup)\n" + "=" * 76 + "\n\nnom_slow_1p08V_125C: -0.03\n"):
            with self.subTest(text=text[:20]):
                report, _, (status, _) = self.check(None, text=text)
                self.assertEqual((status, report["worst_slack"]), ("not run", None))
        # Control: the rows after the empty line that ends a table are not rows of it.
        report, _, _ = self.check(None, text="Group                                   Slack\n" + "-" * 45 + "\nclk   1.5\n\nwidth 0.25\n")
        self.assertEqual([s["value"] for s in report["slack_lines"]], [1.5])

    def test_a_flow_summary_of_a_design_without_a_path_is_not_run(self):
        """The worst slack of a design without a constrained path is 1e+39 in the summary of a flow script, with a
        wns of 0: no timing check was made."""
        def block(title, value):
            return "\n" + "=" * 75 + "\n" + title + "\n" + "=" * 76 + "\nnom_tt_025C_1v80: " + value + "\n"

        text = block("Worst Slack (Setup)", "1.0000000433293989e+39") + block("Worst Negative Slack (Setup)", "0.0")
        report, _, (status, reasons) = self.check(None, text=text)
        self.assertEqual((status, report["worst_slack"]), ("not run", None))
        self.assertIn("found no constrained path (line 5: a worst slack of 1e+39)", reasons[0])
        # Control: the same lines with a slack value are a result.
        report, _, (status, _) = self.check(None, text=block("Worst Slack (Setup)", "0.7016347701433042") + block("Worst Negative Slack (Setup)", "0.0"))
        self.assertEqual((status, report["worst_slack"], report["worst_check"]), ("valid", 0.7016347701433042, "setup"))

    def test_slack_with_an_exponent(self):
        report, _, (status, _) = self.check(None, text="Startpoint: a\nEndpoint: b\n   1e-3   slack (MET)\n")
        self.assertEqual(status, "valid")
        self.assertAlmostEqual(report["worst_slack"], 0.001)
        report, _, _ = self.check(None, text="  -2.5E+01   slack (VIOLATED)\nworst slack max -2.5e1\n")
        self.assertAlmostEqual(report["worst_slack"], -25.0)

    def test_a_failed_run_appended_to_a_valid_log_is_not_run(self):
        # The fixture is sta_valid.log with sta_not_a_module.log appended: a script that writes its log with '>>'.
        report, _, (status, reasons) = self.check("sta_valid_then_not_a_module.log")
        self.assertEqual(status, "not run")
        self.assertEqual(report["stale"]["last_result_line"], 49)
        self.assertEqual(report["stale"]["problem"]["line"], 50)
        self.assertIn("acc is not a verilog module", reasons[0])
        self.assertIn("older run", reasons[0])
        # Negative control: an error line before the results (a first try, then a good run) does not hide them.
        good = orlog.read_text(os.path.join(FIX, "sta_valid.log"))
        _, _, (status, _) = self.check(None, text="Error: 1390 acc is not a verilog module.\n" + good)
        self.assertEqual(status, "valid")

    def test_a_rise_and_a_fall_edge_do_not_give_the_period(self):
        # A path from a rising-edge to a falling-edge flip-flop at a period of 10 ns: the edges are 5 ns apart.
        report, _, (status, _) = self.check("sta_half_cycle.log")
        self.assertEqual(status, "valid")
        self.assertAlmostEqual(report["worst_slack"], 4.346)
        self.assertIsNone(report["period"])
        self.assertIsNone(report["window"])
        self.assertIsNone(report["worst_path"]["window"])
        # With the create_clock line of the script in the log, the period is the declared one.
        text = "create_clock -name clk -period 10 [get_ports clk]\n" + orlog.read_text(os.path.join(FIX, "sta_half_cycle.log"))
        report, _, _ = self.check(None, text=text)
        self.assertEqual((report["period"], report["period_source"]), (10.0, "create_clock"))
        # The same edge of one clock two times gives the time between the launch and the capture edge. It is not
        # the period (see the multicycle test). A create_clock line of that clock gives the period.
        report, _, _ = self.check("sta_valid.log")
        self.assertEqual((report["period"], round(report["window"], 6)), (None, 7.1))
        report, _, _ = self.check(None, text="create_clock -name clk -period 14.2 [get_ports clk]\ncreate_clock -name other -period 3 [get_ports c2]\n"
                                  + orlog.read_text(os.path.join(FIX, "sta_valid.log")))
        self.assertEqual((report["period"], report["period_source"]), (14.2, "create_clock"))

    def test_a_negative_slack_without_a_period_leaves_the_limit_unchecked(self):
        text = orlog.read_text(os.path.join(FIX, "sta_half_cycle.log")).replace("4.346   slack (MET)", "-60.000   slack (VIOLATED)")
        report, violations, (status, reasons) = self.check(None, text=text)
        limit = orlog.slack_limit(report)
        self.assertEqual((limit["evaluated"], limit["beyond"]), (False, False))
        self.assertIn("does not state the period of the clock clk", limit["why"])
        self.assertEqual(status, "valid", "an unchecked limit is not a reason; the adapter reports it as not run")
        # With the period from the caller and the unit of the log: -60 ns at 10 ns is 6 periods, inside the limit.
        _, _, (status, _) = self.check(None, text=text, time_unit="ns", clock_period=10)
        self.assertEqual(status, "valid")
        _, _, (status, _) = self.check(None, text=text, time_unit="ns", clock_period=5)
        self.assertEqual(status, "invalid check")

    def test_report_in_ps(self):
        # The log has the output of report_units ('time 1ps'): slack -104.2 ps at a period of 7100 ps.
        report, _, (status, _) = self.check("sta_units_ps.log", clock_period=7.1)
        self.assertEqual((report["time_unit"], report["time_unit_source"]), ("ps", "log"))
        self.assertAlmostEqual(report["worst_slack"], -0.1042)
        self.assertAlmostEqual(report["window"], 7.1)
        self.assertEqual(status, "valid")
        limit = orlog.slack_limit(report, 7.1)
        self.assertTrue(limit["evaluated"])
        self.assertAlmostEqual(limit["periods"], 0.1042 / 7.1)

    def test_period_from_the_caller_needs_the_unit_of_the_log(self):
        text = "wns max -200\nworst slack max -200\n"
        report, _, (status, _) = self.check(None, text=text, clock_period=10)
        self.assertEqual(report["time_unit_source"], "assumed")
        limit = orlog.slack_limit(report, 10)
        self.assertFalse(limit["evaluated"])
        self.assertIn("time_unit", limit["why"])
        self.assertEqual(status, "valid")
        _, _, (status, _) = self.check(None, text=text, time_unit="ps", clock_period=10)
        self.assertEqual(status, "valid")
        _, _, (status, reasons) = self.check(None, text=text, time_unit="ns", clock_period=10)
        self.assertEqual(status, "invalid check")
        self.assertIn("20.0 clock periods negative", reasons[0])
        # The boundary: 10 periods negative is inside the limit, more is beyond it.
        _, _, (status, _) = self.check(None, text="worst slack max -100\n", time_unit="ns", clock_period=10)
        self.assertEqual(status, "valid")
        _, _, (status, _) = self.check(None, text="worst slack max -100.001\n", time_unit="ns", clock_period=10)
        self.assertEqual(status, "invalid check")

    def test_the_table_after_the_repair_replaces_the_table_before_it(self):
        # The accumulator after the placement: 200 fanout violators before repair_design (25 rows kept), 2 after it.
        _, violations, (status, reasons) = self.check("placed_repair_before_and_after.log")
        self.assertEqual(violations["found"], {"fanout": 200})
        self.assertEqual(violations["buffers"], 201)
        self.assertEqual(violations["before_repair"], {"fanout": 25})
        self.assertEqual(violations["remaining"], {"fanout": 2})
        self.assertEqual((status, reasons), ("valid", []))
        _, _, (status, _) = self.check("placed_repair_before_and_after.log", max_violations=2)
        self.assertEqual(status, "valid")
        # The same log without the table after the repair (a clean report prints no table): no violation remains.
        text = orlog.read_text(os.path.join(FIX, "placed_repair_before_and_after.log"))
        head, tail = text.split("report after the repair\n")
        clean = head + "report after the repair\n" + tail[tail.index("Startpoint:"):]
        _, violations, (status, _) = self.check(None, text=clean)
        self.assertEqual((violations["before_repair"], violations["remaining"]), ({"fanout": 25}, {}))
        self.assertEqual(status, "valid")
        # Two tables of one kind with no repair between them: the newest one counts.
        table = "max slew\n\nPin  Limit  Slew  Slack\n-----\n{}\n[INFO] next\n"
        row = "u{}/A  2.51  3.00  -0.49 (VIOLATED)\n"
        two = table.format("".join(row.format(k) for k in range(5))) + table.format(row.format(0))
        self.assertEqual(orlog.design_violations(two)["remaining"], {"slew": 1})

    def test_a_create_clock_line_of_another_clock_is_not_the_period(self):
        # A clk path at 7.1 ns with a slack of -80 ns: more than 10 periods negative.
        base = orlog.read_text(os.path.join(FIX, "sta_valid.log")).replace("2.052   slack (MET)", "-80.000   slack (VIOLATED)")
        report, _, (status, _) = self.check(None, text=base)
        self.assertEqual(status, "invalid check")
        report, _, (status, _) = self.check(None, text="create_clock -name other -period 100 [get_ports c2]\n" + base)
        self.assertEqual((report["period"], report["period_source"], status), (None, None, "invalid check"))
        self.assertAlmostEqual(report["window"], 7.1)
        # A declaration without -name has the name of its port.
        report, _, _ = self.check(None, text="create_clock -period 14.2 [get_ports clk]\ncreate_clock -period 100 [get_ports c2]\n" + base)
        self.assertEqual((report["period"], report["period_source"]), (14.2, "create_clock"))
        # Without a path report the clock is not known: one declared period is used, two different ones are not.
        report, _, _ = self.check(None, text="create_clock -name a -period 5 [get_ports a]\nwns max -1\n")
        self.assertEqual(report["period"], 5.0)
        report, _, _ = self.check(None, text="create_clock -name a -period 5 [get_ports a]\ncreate_clock -name b -period 9 [get_ports b]\nwns max -1\n")
        self.assertIsNone(report["period"])

    def test_the_period_is_the_period_of_the_clock_of_the_worst_slack(self):
        # A run of the tool on a block with two clocks, ca at 20 ns and cb at 0.1 ns. The log has the path report of
        # ca (slack 17.970 ns) and the worst slack of the design, -1.930 ns, which is on cb: 19.3 periods of cb.
        report, _, (status, _) = self.check("sta_two_clocks_one_path.log")
        self.assertAlmostEqual(report["worst_slack"], -1.930)
        self.assertEqual((report["period"], report["period_source"], report["limit_clock"]), (None, None, None))
        self.assertFalse(report["worst_path"]["is_worst"])
        limit = orlog.slack_limit(report)
        self.assertEqual((limit["evaluated"], limit["beyond"]), (False, False))
        self.assertIn("its clock is not known", limit["why"])
        self.assertIn("ca 20 ns, cb 0.1 ns", limit["why"])
        self.assertEqual(status, "valid", "an unchecked limit is not a reason; the adapter reports it as not run")
        # Negative control: the same run with the path report of each clock. The path of cb has the worst slack.
        report, _, (status, reasons) = self.check("sta_two_clocks.log")
        self.assertEqual((report["period"], report["period_source"], report["limit_clock"]), (0.1, "create_clock", "cb"))
        self.assertTrue(report["worst_path"]["is_worst"])
        self.assertEqual(status, "invalid check")
        self.assertIn("19.3 clock periods negative (period 0.1 ns", reasons[0])
        # A summary line that prints fewer digits than the path report is the same slack.
        text = orlog.read_text(os.path.join(FIX, "sta_two_clocks.log")).replace("worst slack max -1.930", "worst slack max -1.93")
        self.assertEqual(self.check(None, text=text)[0]["limit_clock"], "cb")
        # The worst slack of the log is a hold slack on cb, and the worst setup path is on ca: the period is of cb.
        path = ("Startpoint: {0}\nEndpoint: {1}\nPath Type: {2}\n\n   0.000    0.000   clock {3} (rise edge)\n"
                "   0.000    0.000 ^ {0}/CLK (demo_dff)\n   0.300    0.300 ^ {0}/Q (demo_dff)\n   0.000    0.300 ^ {1}/D (demo_dff)\n"
                "            0.300   data arrival time\n\n   {5}    {5}   clock {4} (rise edge)\n            {5} ^ {1}/CLK (demo_dff)\n"
                "   {6}   slack ({7})\n\n")
        clocks = "create_clock -name ca -period 20 [get_ports ca]\ncreate_clock -name cb -period 1 [get_ports cb]\n"
        setup_a = path.format("ra", "ya", "max", "ca", "ca", "20.000", "19.500", "MET")
        hold_b = path.format("rb", "yb", "min", "cb", "cb", "0.000", "-3.000", "VIOLATED")
        report, _, _ = self.check(None, text=clocks + setup_a + hold_b)
        self.assertEqual((report["worst_check"], report["limit_clock"], report["period"]), ("hold", "cb", 1.0))
        self.assertEqual(report["worst_path"]["startpoint"], "ra", "the stages are those of the worst setup path")
        self.assertAlmostEqual(orlog.slack_limit(report)["periods"], 3.0)
        # A path report without clock edge rows that the reader knows: its clock is not known. The one period that
        # all create_clock lines have is used, as for a log without a path report; two different periods are not.
        bare = "Startpoint: ra\nEndpoint: ya\nPath Type: max\n   0.300    0.300 ^ ya/D (demo_dff)\n  -3.000   slack (VIOLATED)\n"
        report, _, _ = self.check(None, text="create_clock -name ca -period 20 [get_ports ca]\n" + bare)
        self.assertEqual((report["period"], report["period_source"], report["limit_clock"]), (20.0, "create_clock", None))
        report, _, _ = self.check(None, text=clocks + bare)
        self.assertIsNone(report["period"])
        self.assertIn("has no clock edge rows that the reader knows", orlog.slack_limit(report)["why"])
        # A path from one clock to another clock has no period of its own.
        report, _, _ = self.check(None, text=clocks + path.format("ra", "yb", "max", "ca", "cb", "1.000", "-30.000", "VIOLATED"))
        self.assertEqual((report["period"], report["limit_clock"]), (None, None))
        self.assertIn("from clock ca to clock cb", orlog.slack_limit(report)["why"])

    def test_the_time_between_the_edges_of_a_path_is_not_the_clock_period(self):
        # A run of the tool: the clock cb has a period of 0.1 ns, and the path has three periods (set_multicycle_path
        # 3 -setup). The path report shows two rise edges of cb that are 0.3 ns apart, as a path of one cycle at a
        # period of 0.3 ns does. The slack is -1.730 ns: 17.3 periods, and 5.8 times the 0.3 ns.
        whole = orlog.read_text(os.path.join(FIX, "sta_multicycle.log"))
        path_only = whole[:whole.index("Clock ")]
        report, _, (status, _) = self.check(None, text=path_only)
        self.assertEqual((report["period"], report["period_source"], report["limit_clock"]), (None, None, "cb"))
        self.assertAlmostEqual(report["window"], 0.3)
        limit = orlog.slack_limit(report)
        self.assertEqual((limit["evaluated"], limit["beyond"], limit["period"]), (False, False, None))
        self.assertIn("0.3 ns apart", limit["why"])
        self.assertIn("set_multicycle_path", limit["why"])
        self.assertEqual(status, "valid", "an unchecked limit is not a reason; the adapter reports it as not run")
        # The table of report_clock_properties has the period: 17.3 periods negative.
        report, _, (status, reasons) = self.check("sta_multicycle.log")
        self.assertEqual((report["period"], report["period_source"]), (0.1, "clock_properties"))
        self.assertEqual(status, "invalid check")
        self.assertIn("17.3 clock periods negative (period 0.1 ns", reasons[0])
        self.assertEqual(self.check("sta_multicycle.log", max_slack_periods=20)[2][0], "valid")
        # A create_clock line of the clock goes before the table.
        report, _, _ = self.check(None, text="create_clock -name cb -period 0.125 [get_ports cb]\n" + whole)
        self.assertEqual((report["period"], report["period_source"]), (0.125, "create_clock"))
        # The time between the edges is an upper limit of the period: a slack beyond the limit for that time is
        # beyond it for the period too. -1.730 ns is 5.8 times 0.3 ns.
        report, _, (status, reasons) = self.check(None, text=path_only, max_slack_periods=5)
        limit = orlog.slack_limit(report, max_slack_periods=5)
        self.assertEqual((limit["evaluated"], limit["beyond"], limit["at_least"]), (True, True, True))
        self.assertEqual(status, "invalid check")
        self.assertIn("5.8 clock periods negative or more", reasons[0])
        self.assertIn("0.3 ns apart", reasons[0])
        # Negative control: a slack that is not negative needs no period.
        met = path_only.replace("-1.730   slack (VIOLATED)", "0.250   slack (MET)")
        self.assertEqual(orlog.slack_limit(self.check(None, text=met)[0])["evaluated"], True)

    def test_clock_edge_rows_with_a_slew_column(self):
        # A run of the tool with the fields slew, capacitance, input pins, nets and fanout, as the reports of a flow
        # have them. The clock edge rows have three numbers (slew, delay, time): '0.150  1.500  1.500  clock ca'.
        # The edges are 1.5 ns apart, and the slack is -0.559 ns: 0.37 times that.
        report, _, (status, reasons) = self.check("sta_path_with_fields.log", max_slack_periods=0.3)
        self.assertEqual((report["worst_path"]["clock"], report["worst_path"]["capture_clock"], report["limit_clock"]), ("ca", "ca", "ca"))
        self.assertAlmostEqual(report["window"], 1.5)
        self.assertEqual(status, "invalid check")
        self.assertIn("0.4 clock periods negative or more", reasons[0])
        self.assertIn("1.5 ns apart", reasons[0])
        # The cells of the path are read as before: the rows of nets and of input pins are not stages.
        self.assertEqual((report["worst_path"]["stages"], report["worst_path"]["logic_depth"]), (9, 8))
        # A period from the caller: 0.559 ns of 1.5 ns.
        limit = orlog.slack_limit(self.check("sta_path_with_fields.log", time_unit="ns")[0], 1.5)
        self.assertAlmostEqual(limit["periods"], 0.559 / 1.5)
        # Negative control: the rows with two numbers (the same path of the same netlist at 20 ns, and the block acc).
        report, _, _ = self.check("sta_two_clocks.log")
        self.assertEqual((report["worst_path"]["stages"], report["worst_path"]["logic_depth"]), (9, 8))
        self.assertAlmostEqual(self.check("sta_valid.log")[0]["window"], 7.1)
        # A clock edge row with the time only.
        text = ("Startpoint: a\nEndpoint: b\nPath Type: max\n   0.000   clock k (rise edge)\n   0.300 ^ b/D (demo_dff)\n"
                "   4.000   clock k (rise edge)\n  -1.000   slack (VIOLATED)\n")
        self.assertAlmostEqual(self.check(None, text=text)[0]["window"], 4.0)

    def test_spaced_capacitance_rows(self):
        # Excerpt of report_check_types -max_slew -max_capacitance -max_fanout -violators.
        table = """max slew

Pin                                        Limit        Slew       Slack
------------------------------------------------------------------------
_116_/X                                 1.494935    3.202734   -1.707799 (VIOLATED)
_052_/X                                 1.494935    2.832969   -1.338034 (VIOLATED)

max capacitance

Pin                                        Limit         Cap       Slack
------------------------------------------------------------------------
_116_/X                                 0.186778    0.405537   -0.218759 (VIOLATED)

bus_w[14]                               0.353403    0.535444   -0.182041 (VIOLATED)

_052_/X                                 0.186778    0.358230   -0.171452 (VIOLATED)

"""
        self.assertEqual(orlog.design_violations(table)["remaining"], {"slew": 2, "capacitance": 3})
        following_slack = "   -0.250   slack (VIOLATED)\n"
        self.assertEqual(orlog.design_violations(table + following_slack)["remaining"]["capacitance"], 3)
        cut = orlog.design_violations(table.rstrip())
        self.assertEqual((cut["remaining"]["capacitance"], cut["incomplete"][0]["rows"]), (3, 3))

    def test_a_table_that_is_cut_off_does_not_erase_a_count(self):
        table = "max fanout\n\nPin  Limit Fanout  Slack\n-----------------\nu1/X  8  12  -4 (VIOLATED)\n\n"
        self.assertEqual(orlog.design_violations(table)["remaining"], {"fanout": 1})
        # The log ends after the heading of a second table: the first count stays.
        _, violations, (status, _) = self.check(None, text=table + "wns max 0.1\nmax fanout\n")
        self.assertEqual(violations["remaining"], {"fanout": 1})
        self.assertEqual(status, "invalid check")
        # A complete second table without rows replaces the count.
        empty = "max fanout\n\nPin  Limit Fanout  Slack\n-----------------\n\n[INFO] next\n"
        self.assertEqual(orlog.design_violations(table + empty)["remaining"], {"fanout": 0})

    def test_a_table_that_ends_with_the_log_does_not_clear_a_count(self):
        # The tool prints a violator table as a heading, an empty line, a column line, a rule line, the rows and an
        # empty line. It prints no table for a clean check: a table without rows is a table that was cut.
        table = "max fanout\n\nPin  Limit Fanout  Slack\n-----------------\n"
        row = "u{}/X  8  12  -4 (VIOLATED)\n"
        # Three violations, then a newer table that ends with the log after its rule line.
        _, violations, (status, reasons) = self.check(None, text="worst slack max 0.5\nmax fanout violation count 3\n" + table)
        self.assertEqual(violations["remaining"], {"fanout": 3})
        self.assertEqual(violations["incomplete"], [{"kind": "fanout", "line": 3, "rows": 0, "corner": None}])
        self.assertEqual(status, "invalid check")
        self.assertEqual(len(reasons), 1)
        self.assertIn("the max fanout table at line 3 is cut off", reasons[0])
        # Without an older count, a cut table is not a count of 0: the check is invalid.
        _, violations, (status, reasons) = self.check(None, text="worst slack max 0.5\n" + table)
        self.assertEqual((violations["remaining"], len(violations["incomplete"])), ({}, 1))
        self.assertEqual(status, "invalid check")
        # A table that is cut after two rows has two violations or more.
        _, violations, (status, _) = self.check(None, text="worst slack max 0.5\n" + table + row.format(1) + row.format(2), max_violations=5)
        self.assertEqual(violations["remaining"], {"fanout": 2})
        self.assertEqual(violations["incomplete"][0]["rows"], 2)
        self.assertEqual(status, "invalid check", "a cut table is a reason also below the limit")
        # Negative control: the same table with its empty line at the end of the log is complete.
        _, violations, (status, _) = self.check(None, text="worst slack max 0.5\n" + table + row.format(1) + row.format(2) + "\n", max_violations=5)
        self.assertEqual((violations["remaining"], violations["incomplete"]), ({"fanout": 2}, []))
        self.assertEqual(status, "valid")
        # Negative control: a complete newer table replaces an older count.
        complete = "max fanout violation count 3\n" + table + row.format(1) + "\n"
        self.assertEqual(orlog.design_violations(complete)["remaining"], {"fanout": 1})

    def test_the_violations_of_each_corner_count(self):
        # A run of the tool with two corners, in the form of a flow script: a line with the corner name, then the
        # violator table of that corner. The slow corner has 56 max slew violators; the fast corner, last in the
        # log, has 18.
        _, violations, (status, reasons) = self.check("sta_two_corners_slew.log", max_violations=20)
        self.assertEqual(violations["by_corner"], {"slew": {"slow": 56, "fast": 18}})
        self.assertEqual(violations["remaining"], {"slew": 56})
        self.assertEqual(status, "invalid check")
        self.assertIn("56 max slew (corner slow)", reasons[0])
        _, _, (status, _) = self.check("sta_two_corners_slew.log", max_violations=56)
        self.assertEqual(status, "valid")
        # The count lines of a flow script: the 0 of the fast corner does not clear the 3 of the slow corner.
        counts = "worst slack max 0.1\n=== slow corner ===\nmax capacitance violation count {}\n=== fast corner ===\nmax capacitance violation count {}\n"
        _, violations, (status, _) = self.check(None, text=counts.format(3, 0))
        self.assertEqual((violations["remaining"], status), ({"capacitance": 3}, "invalid check"))
        # Negative control: each corner clean; and a second report of one corner replaces its first report.
        _, violations, (status, _) = self.check(None, text=counts.format(0, 0))
        self.assertEqual((violations["remaining"], status), ({"capacitance": 0}, "valid"))
        again = counts.format(3, 0) + "=== slow corner ===\nmax capacitance violation count 0\n"
        self.assertEqual(orlog.design_violations(again)["remaining"], {"capacitance": 0})
        # A repair between two reports starts a new state for each corner.
        repaired = counts.format(3, 0) + "[INFO RSZ-0058] Inserted 4 buffers in 3 nets.\n=== fast corner ===\nmax capacitance violation count 0\n"
        violations = orlog.design_violations(repaired)
        self.assertEqual((violations["remaining"], violations["before_repair"]), ({"capacitance": 0}, {"capacitance": 3}))

    def test_clock_network_cells_are_not_stages(self):
        text = orlog.read_text(os.path.join(FIX, "sta_valid.log"))
        launch = "   0.000    0.000 ^ _910_/CLK (sg13g2_dfrbpq_1)\n"
        self.assertIn(launch, text)
        buffered = text.replace(launch, "   0.100    0.100 ^ clkbuf_0_clk/X (sg13g2_buf_8)\n   0.100    0.200 ^ clkbuf_1_0__f_clk/X (sg13g2_buf_8)\n" + launch)
        report, _, _ = self.check(None, text=buffered)
        self.assertEqual((report["worst_path"]["stages"], report["worst_path"]["logic_depth"]), (21, 20))
        self.assertEqual(report["worst_path"]["cells"][0], "sg13g2_dfrbpq_1")


class SpefCheck(unittest.TestCase):
    def test_triplets_are_segments(self):
        # A hand-written file: 5 segments, 2 of them '0:0:0'. The share of 0 ohm segments is 2/5.
        counts = orspef.read_spef(os.path.join(FIX, "hand_triplets.spef"))
        self.assertEqual((counts["nets"], counts["res_segments"], counts["res_zero_segments"], counts["res_bad_rows"]), (2, 5, 2, 0))
        self.assertAlmostEqual(counts["res_zero_fraction"], 0.4)
        self.assertAlmostEqual(counts["res_total_ohm"], 1 + 12.0 + 4.0)  # the typical value of each triplet
        self.assertAlmostEqual(counts["cap_total_pf"], 0.003)
        status, reason = orspef.check_spef(counts)
        self.assertEqual(status, "invalid")
        self.assertIn("2 of 5 resistance segments are 0 ohm", reason)
        self.assertEqual(orspef.check_spef(counts, 0.5)[0], "valid")
        self.assertEqual(orspef.spef_value("0.5:0.6:0.7"), [0.5, 0.6, 0.7])
        self.assertIsNone(orspef.spef_value("0.5:0.6"))

    def test_a_corner_without_resistance_is_invalid(self):
        net = "*D_NET n1 2.0\n*CONN\n*I u1:A I\n*CAP\n1 n1:1 2.0\n*RES\n{}*END\n"
        with tempfile.TemporaryDirectory() as work:
            counts = self.spef(work, net.format("".join("{} n1:{} n1:{} 0:0:1\n".format(k, k, k + 1) for k in range(1, 5))))
            self.assertEqual(counts["res_segments"], 4)
            self.assertEqual(counts["res_zero_by_corner"], [4, 4, 0])
            self.assertEqual(counts["res_zero_segments"], 4)
            status, reason = orspef.check_spef(counts)
            self.assertEqual(status, "invalid")
            self.assertIn("best and typical", reason)
            # One corner with too many 0 ohm segments, the other corners fine.
            mixed = self.spef(work, net.format("1 n1:1 n1:2 1:1:0\n2 n1:2 n1:3 1:1:0\n3 n1:3 n1:4 1:1:1\n4 n1:4 n1:5 2\n"))
            self.assertEqual(mixed["res_zero_by_corner"], [0, 0, 2])
            status, reason = orspef.check_spef(mixed)
            self.assertEqual(status, "invalid")
            self.assertIn("worst corner", reason)
            self.assertEqual(orspef.check_spef(mixed, 0.5)[0], "valid")

    def test_small_negative_values(self):
        net = "*D_NET n1 2.0\n*CONN\n*I u1:A I\n*CAP\n1 n1:1 2.0\n*RES\n{}*END\n"
        with tempfile.TemporaryDirectory() as work:
            # -5e-7 ohm is not the noise of an extraction without resistance (about 1e-16): it is a negative value.
            small = self.spef(work, net.format("1 n1:1 n1:2 -5e-7\n2 n1:2 n1:3 1\n3 n1:3 n1:4 1\n4 n1:4 n1:5 1\n"))
            self.assertEqual(small["res_negative_segments"], 1)
            self.assertEqual(orspef.check_spef(small)[0], "invalid")
            noise = self.spef(work, net.format("1 n1:1 n1:2 -5e-16\n2 n1:2 n1:3 1\n3 n1:3 n1:4 1\n4 n1:4 n1:5 1\n"))
            self.assertEqual((noise["res_negative_segments"], noise["res_zero_segments"]), (0, 1))
            self.assertEqual(orspef.check_spef(noise)[0], "valid")

    def test_damaged_gzip_data_is_an_error_of_the_read(self):
        import gzip
        with tempfile.TemporaryDirectory() as work:
            with open(os.path.join(FIX, "acc_lef_res.spef"), "rb") as f:
                packed = bytearray(gzip.compress(f.read()))
            for k in range(40, 400):
                packed[k] ^= 0xFF  # a valid header, then a damaged block
            path = os.path.join(work, "x.spef.gz")
            with open(path, "wb") as f:
                f.write(bytes(packed))
            with self.assertRaises(OSError):
                orspef.read_spef(path)

    def test_unknown_unit_is_invalid(self):
        counts = orspef.read_spef(os.path.join(FIX, "hand_unknown_unit.spef"))
        self.assertEqual(counts["unit_errors"], ["*R_UNIT 1 BOGUS"])
        status, reason = orspef.check_spef(counts)
        self.assertEqual(status, "invalid")
        self.assertIn("*R_UNIT 1 BOGUS", reason)

    def spef(self, work, body, units="*C_UNIT 1 FF\n*R_UNIT 1 OHM\n"):
        path = os.path.join(work, "x.spef")
        with open(path, "w") as f:
            f.write('*SPEF "ieee 1481-1999"\n*DESIGN "x"\n' + units + "\n" + body)
        return orspef.read_spef(path)

    def test_negative_values_bad_rows_and_missing_units_are_invalid(self):
        net = "*D_NET n1 2.0\n*CONN\n*I u1:A I\n*CAP\n1 n1:1 2.0\n*RES\n{}*END\n"
        with tempfile.TemporaryDirectory() as work:
            negative = self.spef(work, net.format("1 n1:1 n1:2 -1\n"))
            self.assertEqual((negative["res_segments"], negative["res_negative_segments"], negative["res_zero_segments"]), (1, 1, 0))
            self.assertIn("negative", orspef.check_spef(negative)[1])
            triplet = self.spef(work, net.format("1 n1:1 n1:2 -2:5:8\n2 n1:2 n1:3 5\n"))
            self.assertEqual(triplet["res_negative_segments"], 1)
            self.assertEqual(orspef.check_spef(triplet)[0], "invalid")
            bad = self.spef(work, net.format("1 n1:1 n1:2 12.5\n2 n1:2 n1:3 abc\n3 n1:3\n"))
            self.assertEqual((bad["res_segments"], bad["res_bad_rows"]), (1, 2))
            status, reason = orspef.check_spef(bad)
            self.assertEqual(status, "invalid")
            self.assertIn("2 rows of the *RES sections are not a resistance", reason)
            no_unit = self.spef(work, net.format("1 n1:1 n1:2 12.5\n"), units="*C_UNIT 1 FF\n")
            self.assertEqual(no_unit["unit_errors"], ["no *R_UNIT line"])
            self.assertEqual(orspef.check_spef(no_unit)[0], "invalid")
            # Negative control: the same net with a plain value and the units is valid.
            self.assertEqual(orspef.check_spef(self.spef(work, net.format("1 n1:1 n1:2 12.5\n")))[0], "valid")

    def test_a_file_that_ends_inside_a_net_is_invalid(self):
        # The extraction of the fixture, cut after the first resistance row of its first net: a file that a tool
        # did not finish, or a copy that stopped. The part that is there has one net with resistance.
        text = orlog.read_text(os.path.join(FIX, "acc_lef_res.spef"))
        first_row = text.index("\n", text.index("*RES\n") + 5) + 1
        with tempfile.TemporaryDirectory() as work:
            path = os.path.join(work, "cut.spef")
            with open(path, "w") as f:
                f.write(text[:first_row])
            counts = orspef.read_spef(path)
            self.assertEqual((counts["nets"], counts["res_segments"], counts["nets_unclosed"]), (1, 1, 1))
            self.assertEqual(counts["cut"]["net"], "_0000_")
            status, reason = orspef.check_spef(counts)
            self.assertEqual(status, "invalid")
            self.assertIn("the file ends inside the net _0000_", reason)
            self.assertIn("no *END line", reason)
            # A cut inside the header of a later net, and a net that starts before the net before it has ended.
            second = text.index("*D_NET", text.index("*D_NET") + 1)
            with open(path, "w") as f:
                f.write(text[:second] + "*D_NET *71 0.0005\n*CONN\n")
            self.assertIn("the file ends inside the net _0001_", orspef.check_spef(orspef.read_spef(path))[1])
            net = "*D_NET n{0} 2.0\n*CONN\n*I u{0}:A I\n*CAP\n1 n{0}:1 2.0\n*RES\n1 n{0}:1 n{0}:2 12.5\n{1}"
            open_net = self.spef(work, net.format(1, "") + net.format(2, "*END\n"))
            self.assertEqual((open_net["nets"], open_net["nets_unclosed"], open_net["cut"]), (2, 1, None))
            status, reason = orspef.check_spef(open_net)
            self.assertEqual(status, "invalid")
            self.assertIn("1 of 2 nets have no *END line (first: n1, line 6)", reason)
            # Negative control: the same two nets, each with its *END line; and the complete fixture.
            closed = self.spef(work, net.format(1, "*END\n") + net.format(2, "*END\n"))
            self.assertEqual((closed["nets_unclosed"], closed["cut"]), (0, None))
            self.assertEqual(orspef.check_spef(closed), ("valid", None))
        self.assertEqual(orspef.read_spef(os.path.join(FIX, "acc_lef_res.spef"))["nets_unclosed"], 0)

    def test_a_gz_file_that_is_not_gzip_data_is_an_error_of_the_read(self):
        with tempfile.TemporaryDirectory() as work:
            path = os.path.join(work, "x.spef.gz")
            with open(path, "w") as f:
                f.write(orlog.read_text(os.path.join(FIX, "acc_lef_res.spef")))
            with self.assertRaises(OSError):
                orspef.read_spef(path)

    def test_extraction_with_layer_resistance_is_valid(self):
        counts = orspef.read_spef(os.path.join(FIX, "acc_lef_res.spef"))
        self.assertEqual((counts["design"], counts["nets"], counts["nets_with_res"]), ("acc", 12, 12))
        self.assertEqual(counts["res_zero_segments"], 0)
        self.assertGreater(counts["res_total_ohm"], 100)
        self.assertEqual(orspef.check_spef(counts), ("valid", None))

    def test_extraction_without_layer_resistance_is_invalid(self):
        counts = orspef.read_spef(os.path.join(FIX, "acc_lef_res_no_resistance.spef"))
        self.assertEqual(counts["nets"], 12)
        self.assertGreaterEqual(counts["res_segments"], counts["nets"])
        self.assertEqual(counts["res_zero_segments"], counts["res_segments"])
        self.assertLess(counts["res_total_ohm"], 1e-9)
        self.assertGreater(counts["cap_total_pf"], 0)
        status, reason = orspef.check_spef(counts)
        self.assertEqual(status, "invalid")
        self.assertIn("are 0 ohm", reason)

    def test_share_of_zero_segments_and_files_without_segments(self):
        with tempfile.TemporaryDirectory() as work:
            def spef(body):
                path = os.path.join(work, "x.spef")
                with open(path, "w") as f:
                    f.write('*SPEF "ieee 1481-1999"\n*DESIGN "x"\n*C_UNIT 1 FF\n*R_UNIT 1 KOHM\n\n' + body)
                return orspef.read_spef(path)
            net = "*D_NET n{0} 2.0\n*CONN\n*I u{0}:A I\n*CAP\n1 n{0}:1 2.0\n*RES\n1 n{0}:1 n{0}:2 {1}\n2 n{0}:2 n{0}:3 {2}\n*END\n\n"
            mixed = spef(net.format(1, 0.5, 0) + net.format(2, 0.25, 0.25))
            self.assertEqual((mixed["res_segments"], mixed["res_zero_segments"], mixed["nets_all_zero"]), (4, 1, 0))
            self.assertAlmostEqual(mixed["res_total_ohm"], 1000.0)
            self.assertAlmostEqual(mixed["cap_total_pf"], 0.004)
            self.assertEqual(orspef.check_spef(mixed)[0], "valid")
            self.assertEqual(orspef.check_spef(mixed, 0.1)[0], "invalid")
            half = spef(net.format(1, 0, 0) + net.format(2, 0.25, 0.25))
            status, reason = orspef.check_spef(half)
            self.assertEqual(status, "invalid")
            self.assertIn("1 nets have only such segments (first: n1)", reason)
            no_res = spef("*D_NET n1 2.0\n*CONN\n*I u1:A I\n*CAP\n1 n1:1 2.0\n*END\n")
            self.assertIn("no resistance segment", orspef.check_spef(no_res)[1])
            self.assertIn("no net", orspef.check_spef(spef(""))[1])


def run_files(work, operation, inputs, files):
    """One run of the adapter on files that the test writes into work: the response, read as strict JSON (a token
    such as Infinity is an error)."""
    for name, content in files.items():
        with open(os.path.join(work, name), "w") as f:
            f.write(content)
    request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "openroad", "operation": operation,
               "inputs": inputs, "root": work, "work_dir": work, "response_path": os.path.join(work, "response.json")}
    with open(os.path.join(work, "request.json"), "w") as f:
        json.dump(request, f)
    code = openroad_adapter.main(["openroad_adapter.py", os.path.join(work, "request.json")])
    if code != 0:
        raise AssertionError("exit code {}".format(code))

    def reject(token):
        raise AssertionError("the response has the token {}, which is not JSON".format(token))

    with open(request["response_path"]) as f:
        return json.load(f, parse_constant=reject)


SPEF_HEAD = '*SPEF "ieee 1481-1999"\n*DESIGN "two_nets"\n*T_UNIT 1 NS\n*C_UNIT 1 PF\n*R_UNIT 1 OHM\n*L_UNIT 1 HENRY\n\n'
SPEF_NET = "*D_NET {name} {cap}\n*CONN\n*I u1:Y O\n*I u2:A I\n*CAP\n1 {name}:1 0.5\n*RES\n1 u1:Y {name}:1 {res}\n2 {name}:1 u2:A 7.5\n*END\n\n"


class TimingAndSpefOperations(unittest.TestCase):
    def run_op(self, operation, inputs):
        with tempfile.TemporaryDirectory() as work:
            request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "openroad", "operation": operation,
                       "inputs": inputs, "root": FIX, "work_dir": work, "response_path": os.path.join(work, "response.json")}
            path = os.path.join(work, "request.json")
            with open(path, "w") as f:
                json.dump(request, f)
            self.assertEqual(openroad_adapter.main(["openroad_adapter.py", path]), 0)
            with open(request["response_path"]) as f:
                return json.load(f)

    def test_timing_not_run(self):
        response = self.run_op("timing", {"log": "sta_signed_syntax_error.log"})
        self.assertEqual(response["status"], "failed")
        self.assertEqual(response["measurements"]["timing_check"]["status"], "failed")
        self.assertTrue(response["measurements"]["timing_check"]["reason"].startswith("not run: "))
        self.assertEqual(response["measurements"]["worst_slack_ns"]["status"], "missing")
        self.assertIsNone(response["measurements"]["worst_slack_ns"]["value"])
        self.assertEqual(response["report"][0], "timing check: not run")
        self.assertTrue(response["diagnostics"][0]["message"].startswith("not run: "))

    def test_silent_placed_electrical_check(self):
        # Lines from a placed OpenROAD run with the electrical and following commands echoed.
        placed = """[INFO RSZ-0034] Found 1 slew violations.
[INFO RSZ-0035] Found 1 fanout violations.
[INFO RSZ-0038] Inserted 112 buffers in 1 nets.
worst slack max 5.349
"""
        command = "+ report_check_types -max_slew -max_capacitance -max_fanout -violators\n"
        following = "+ report_worst_slack -max -digits 3\nworst slack max 5.349\n"
        with tempfile.TemporaryDirectory() as work:
            def timing(log):
                return run_files(work, "timing", {"log": "placed.log", "time_unit": "ns"}, {"placed.log": log})

            complete = timing(placed + command + following)
            self.assertEqual(complete["status"], "completed")
            m = complete["measurements"]
            self.assertEqual(m["worst_slack_ns"]["value"], 5.349)
            for kind in ("slew", "capacitance", "fanout"):
                count = m["max_{}_violations".format(kind)]
                self.assertEqual((count["status"], count["value"]), ("measured", 0))

            partial = timing(placed + "+ report_check_types -max_slew -violators -digits 3\n" + following)
            m = partial["measurements"]
            self.assertEqual(m["max_slew_violations"]["value"], 0)
            for kind in ("capacitance", "fanout"):
                count = m["max_{}_violations".format(kind)]
                self.assertEqual((count["status"], count["value"]), ("missing", None))
                self.assertIn("not run", count["reason"])

            # An unfiltered report with no rule selection checks all electrical rules.
            again = timing(placed + "max slew violation count 8\n+ report_check_types -violators\n\n" + following)
            self.assertEqual(again["measurements"]["max_slew_violations"]["value"], 0)
            self.assertEqual(again["status"], "completed")

            for tail in ("", command, command + "Error: failed\n" + following,
                         "+ report_check_types -max_capacitance -violators\n" + following,
                         command.rstrip() + " > other.rpt\n" + following,
                         command.rstrip() + " -net one_net\n" + following):
                with self.subTest(tail=tail):
                    result = timing(placed + tail)
                    self.assertEqual(result["report"][0], "timing check: not run")
                    self.assertIsNone(result["measurements"]["worst_slack_ns"]["value"])
                    self.assertIsNone(result["measurements"]["max_slew_violations"]["value"])

    def test_repair_without_a_violation_report(self):
        text = orlog.read_text(os.path.join(FIX, "seeded_repair.log"))
        cut = text.split("max slew\n")[0]
        with tempfile.TemporaryDirectory() as work:
            def timing(log):
                return run_files(work, "timing", {"log": "repair.log"}, {"repair.log": log})

            unchecked = timing(cut)
            self.assertEqual(unchecked["report"][0], "timing check: not run")
            self.assertEqual(unchecked["status"], "failed")
            m = unchecked["measurements"]
            self.assertEqual((m["worst_slack_ns"]["value"], m["worst_slack_ns"]["status"]), (None, "missing"))
            self.assertEqual((m["repair_buffers"]["value"], m["worst_path_stages"]["value"]), (0, 2))
            for kind in ("slew", "capacitance"):
                count = m["max_{}_violations".format(kind)]
                self.assertEqual((count["value"], count["status"]), (None, "missing"))
                self.assertIn("not run", count["reason"])
            self.assertNotIn("-46.895", json.dumps(unchecked))

            # A count before repair and the final Remaining column cannot clear either finding.
            slew = "max slew violation count 0\n"
            cap = "max capacitance violation count 0\n"
            self.assertEqual(timing(cap + cut + slew)["report"][0], "timing check: not run")
            self.assertEqual(timing(cut + slew + cap)["report"][0], "timing check: valid")
            self.assertEqual(timing(text)["report"][0], "timing check: invalid check")

            # A script can select just one rule or a different corner.
            empty = "max slew\nPin  Limit Slew Slack\n-----\n\n"
            one_rule = "+ report_check_types -max_slew -violators\n" + empty
            self.assertEqual(timing(cut + one_rule)["report"][0], "timing check: not run")
            other_corner = "=== slow corner ===\n" + cut + "=== fast corner ===\n" + slew + cap
            self.assertEqual(timing(other_corner)["report"][0], "timing check: not run")

    def test_timing_invalid_check_gives_the_path_and_no_slack(self):
        response = self.run_op("timing", {"log": "prelayout_no_buffers.log"})
        m = response["measurements"]
        self.assertEqual(response["status"], "failed")
        self.assertTrue(m["timing_check"]["reason"].startswith("invalid check: "))
        self.assertEqual((m["worst_slack_ns"]["status"], m["worst_slack_ns"]["value"]), ("failed", None))
        self.assertEqual(m["worst_path_stages"]["value"], 2)
        self.assertEqual(m["worst_path_logic_depth"]["value"], 1)
        self.assertEqual(m["repair_buffers"]["value"], 0)
        self.assertEqual(m["max_slew_violations"]["value"], 25)
        # The log does not state the clock period. The edges of the path are 10 ns apart: 15.9 periods or more.
        self.assertNotIn("clock_period_ns", m)
        self.assertEqual(m["slack_limit_check"]["value"], 1)
        self.assertIn("launch edge to capture edge of the path of the worst slack: 10 ns (clock clk)", response["report"])
        self.assertEqual([d["severity"] for d in response["diagnostics"]], ["error", "warning", "warning"])
        self.assertIn("do not report the slack of this check", response["diagnostics"][1]["message"])

    def test_placed_fanout_violations_keep_setup_slack(self):
        response = self.run_op("timing", {"log": "placed_cts_fanout.log"})
        self.assertEqual((response["status"], response["report"][0]), ("completed", "timing check: valid"))
        m = response["measurements"]
        self.assertEqual((m["worst_slack_ns"]["value"], m["setup_ws_ns"]["value"]), (5.604, 5.604))
        self.assertEqual((m["max_fanout_violations"]["status"], m["max_fanout_violations"]["value"]), ("measured", 2))
        self.assertTrue(any(d["severity"] == "warning" and "2 max fanout" in d["message"] for d in response["diagnostics"]))

        log = orlog.read_text(os.path.join(FIX, "placed_cts_fanout.log"))
        with tempfile.TemporaryDirectory() as work:
            for kind in ("slew", "capacitance"):
                with self.subTest(kind=kind):
                    bad = run_files(work, "timing", {"log": "placed.log"}, {"placed.log": log + "max {} violation count 1\n".format(kind)})
                    self.assertEqual(bad["report"][0], "timing check: invalid check")
                    self.assertIsNone(bad["measurements"]["worst_slack_ns"]["value"])
            clean = log.split("max fanout\n")[0] + "max slew violation count 0\nmax fanout violation count 0\n"
            good = run_files(work, "timing", {"log": "placed.log", "time_unit": "ns"}, {"placed.log": clean})
            self.assertEqual((good["report"][0], good["measurements"]["setup_ws_ns"]["value"]), ("timing check: valid", 5.604))
            self.assertEqual(good["diagnostics"], [])

    def test_compact_report_formats_in_the_response(self):
        for name, slack, lines in (("sta_format_end.log", -0.03, 4), ("sta_format_summary.log", -0.03, 4),
                                   ("sta_format_slack_only.log", -0.03, 4), ("sta_flow_summary.log", -0.030458636, 0)):
            with self.subTest(name=name):
                response = self.run_op("timing", {"log": name})
                m = response["measurements"]
                self.assertEqual((response["status"], m["timing_check"]["value"]), ("completed", 1))
                self.assertEqual(m["worst_slack_ns"]["value"], slack)
                self.assertEqual((m["paths"]["value"], m["slack_lines"]["value"]), (0, lines))
                # What a compact report does not have is missing with the reason, not left out.
                self.assertEqual((m["worst_path_stages"]["status"], m["worst_path_logic_depth"]["status"]), ("missing", "missing"))
                self.assertIn("the log has no path report", m["worst_path_stages"]["reason"])
                self.assertTrue(m["slack_limit_check"]["reason"].startswith("not run: "))
        m = self.run_op("timing", {"log": "sta_format_end.log"})["measurements"]
        self.assertEqual((m["setup_ws_ns"]["value"], m["hold_ws_ns"]["value"]), (-0.03, 0.39))
        # Control: the full format of a log gives the stages.
        self.assertEqual(self.run_op("timing", {"log": "sta_valid.log"})["measurements"]["worst_path_stages"]["status"], "measured")

    def test_timing_valid(self):
        response = self.run_op("timing", {"log": "sta_valid.log"})
        self.assertEqual(response["status"], "completed")
        self.assertEqual(response["measurements"]["timing_check"]["value"], 1)
        self.assertEqual(response["measurements"]["worst_slack_ns"]["value"], 2.052)
        self.assertEqual(response["measurements"]["wns_ns"]["value"], 0.0)
        self.assertEqual(response["measurements"]["slack_limit_check"]["value"], 1)
        # The log does not state its time unit: one warning. With the unit as an input there is none.
        self.assertEqual([d["severity"] for d in response["diagnostics"]], ["warning"])
        self.assertIn("time unit of this log is an assumption", response["diagnostics"][0]["message"])
        self.assertEqual(self.run_op("timing", {"log": "sta_valid.log", "time_unit": "ns"})["diagnostics"], [])
        self.assertEqual(response["input_files"]["files"][0]["role"], "log")
        relaxed = self.run_op("timing", {"log": "prelayout_no_buffers.log", "max_slack_periods": 20, "max_violations": 30})
        self.assertEqual(relaxed["status"], "completed")
        self.assertAlmostEqual(relaxed["measurements"]["worst_slack_ns"]["value"], -158.792)
        self.assertEqual(self.run_op("timing", {"log": "sta_valid.log", "max_violations": -1})["status"], "failed")

    def test_timing_invalid_report_has_no_slack_number(self):
        response = self.run_op("timing", {"log": "prelayout_no_buffers.log"})
        shown = json.dumps([response["report"], response["diagnostics"], response["measurements"]["timing_check"]])
        self.assertNotIn("158.79", shown)
        self.assertNotIn("1905506", shown)
        self.assertIn("15.9 clock periods negative", shown)
        self.assertIn("2 stages, logic depth 1", shown)

    def test_setup_and_hold_slack_are_separate_measurements(self):
        # A run of the tool: the setup check has 11.492 ns and the hold check has 0.409 ns, in one log.
        response = self.run_op("timing", {"log": "sta_setup_met_hold_lower.log"})
        m = response["measurements"]
        self.assertEqual(response["status"], "completed")
        self.assertAlmostEqual(m["setup_ws_ns"]["value"], 11.492)
        self.assertAlmostEqual(m["hold_ws_ns"]["value"], 0.409)
        # The lowest slack of the log is the hold slack: the source of the measurement says so.
        self.assertAlmostEqual(m["worst_slack_ns"]["value"], 0.409)
        self.assertIn("hold check", m["worst_slack_ns"]["source"])
        # The stages are those of the worst setup path (38 cells), not of the hold path (2 cells).
        self.assertEqual(m["worst_path_stages"]["value"], 38)
        self.assertEqual(m["worst_path_logic_depth"]["value"], 37)
        self.assertIn("setup", " ".join(response["report"]))
        # A log with the setup check only has no hold measurement.
        setup_only = self.run_op("timing", {"log": "sta_valid.log"})["measurements"]
        self.assertAlmostEqual(setup_only["setup_ws_ns"]["value"], setup_only["worst_slack_ns"]["value"])
        self.assertNotIn("hold_ws_ns", setup_only)
        self.assertIn("setup check", setup_only["worst_slack_ns"]["source"])
        # An invalid check has no slack value of either kind.
        invalid = self.run_op("timing", {"log": "prelayout_no_buffers.log"})["measurements"]
        self.assertNotIn("setup_ws_ns", invalid)
        self.assertNotIn("hold_ws_ns", invalid)

    def test_a_log_that_does_not_state_its_time_unit(self):
        # A run of the tool with libraries whose time unit is 1 ps: the report is in ps, and no line says so.
        # The slack is -1172.369 ps at a period of 500 ps.
        assumed = self.run_op("timing", {"log": "sta_library_ps.log"})
        warnings = [d["message"] for d in assumed["diagnostics"] if d["severity"] == "warning" and "time unit" in d["message"]]
        self.assertEqual(len(warnings), 1)
        self.assertIn("time unit", warnings[0])
        self.assertIn("assumption", warnings[0])
        self.assertIn("liberty", warnings[0])
        self.assertIn("time unit assumed", assumed["measurements"]["worst_slack_ns"]["source"])
        self.assertIn("time unit assumed", assumed["measurements"]["setup_ws_ns"]["source"])
        # The header of the first Liberty file of the run gives the unit.
        ps = self.run_op("timing", {"log": "sta_library_ps.log", "liberty": ["ps_unit.lib"], "clock_period_ns": 0.5})
        self.assertEqual(ps["status"], "completed")
        self.assertAlmostEqual(ps["measurements"]["worst_slack_ns"]["value"], -1.172369)
        self.assertAlmostEqual(ps["measurements"]["clock_period_ns"]["value"], 0.5)
        self.assertIn("launch edge to capture edge of the path of the worst slack: 0.5 ns (clock clk)", ps["report"])
        self.assertEqual([d for d in ps["diagnostics"] if d["severity"] == "warning"], [])
        self.assertIn("time unit of the log: ps (from the Liberty file ps_unit.lib)", ps["report"])
        self.assertNotIn("assumed", ps["measurements"]["worst_slack_ns"]["source"])
        # One file name is the same as a list of one.
        one = self.run_op("timing", {"log": "sta_library_ps.log", "liberty": "ps_unit.lib"})
        self.assertAlmostEqual(one["measurements"]["worst_slack_ns"]["value"], -1.172369)
        # The unit that the log states wins over the library: set_cmd_units changes the unit of the report.
        stated = self.run_op("timing", {"log": "sta_units_ps.log", "liberty": ["slow.lib"], "clock_period_ns": 7.1})
        self.assertIn("time unit of the log: ps (stated in the log)", stated["report"])
        self.assertEqual([d for d in stated["diagnostics"] if d["severity"] == "warning"], [])
        # The input time_unit wins over both.
        forced = self.run_op("timing", {"log": "sta_library_ps.log", "liberty": ["ps_unit.lib"], "time_unit": "ns"})
        self.assertAlmostEqual(forced["measurements"]["worst_slack_ns"]["value"], -1172.369)
        # A Liberty file without a time unit, or one that is not there, leaves the assumption and the warning.
        no_unit = self.run_op("timing", {"log": "sta_library_ps.log", "liberty": ["slow.lib"]})
        self.assertEqual(len([d for d in no_unit["diagnostics"] if d["severity"] == "warning" and "time unit" in d["message"]]), 1)
        self.assertIn("slow.lib", [d["message"] for d in no_unit["diagnostics"]][0])
        missing = self.run_op("timing", {"log": "sta_library_ps.log", "liberty": ["none.lib"]})
        self.assertIn("none.lib", " ".join(d["message"] for d in missing["diagnostics"]))
        self.assertIn("time unit assumed", missing["measurements"]["worst_slack_ns"]["source"])
        bad = self.run_op("timing", {"log": "sta_library_ps.log", "liberty": 5})
        self.assertEqual(bad["status"], "failed")

    def test_liberty_time_unit(self):
        self.assertEqual(orlog.liberty_time_unit(os.path.join(FIX, "ps_unit.lib")), "ps")
        self.assertIsNone(orlog.liberty_time_unit(os.path.join(FIX, "slow.lib")))
        with tempfile.TemporaryDirectory() as work:
            for text, unit in (('time_unit : "1ns";', "ns"), ("time_unit : 1ps ;", "ps"), ('time_unit : "10ps";', None), ('time_unit : "1fs";', "fs")):
                path = os.path.join(work, "a.lib")
                with open(path, "w") as f:
                    f.write("library (a) {\n  " + text + "\n  cell (x) {\n  }\n}\n")
                self.assertEqual(orlog.liberty_time_unit(path), unit, text)

    def test_a_run_without_a_constrained_path_is_not_run(self):
        # A run of the tool on a netlist without a clock: 'No paths found.', a wns of 0 and a worst slack of INF.
        response = self.run_op("timing", {"log": "sta_no_paths.log"})
        m = response["measurements"]
        self.assertEqual(response["status"], "failed")
        self.assertTrue(m["timing_check"]["reason"].startswith("not run: "))
        self.assertIn("no constrained path", m["timing_check"]["reason"])
        self.assertEqual(m["worst_slack_ns"]["status"], "missing")
        self.assertNotIn("wns_ns", m)
        self.assertNotIn("setup_ws_ns", m)
        # Negative control: a constrained run with a wns of 0 is valid.
        valid = self.run_op("timing", {"log": "sta_valid.log"})
        self.assertEqual(valid["status"], "completed")
        self.assertEqual(valid["measurements"]["wns_ns"]["value"], 0.0)
        # One check without a path next to a check with paths: the log is a result of the check that has paths.
        with tempfile.TemporaryDirectory() as work:
            text = ("Startpoint: a\nEndpoint: b\nPath Type: max\n   0.787   slack (MET)\n\nNo paths found.\n"
                    "worst slack max 0.787\nworst slack min INF\n")
            report = orlog.timing_report(text)
            self.assertEqual(orlog.check_timing(report, orlog.design_violations(text))[0], "valid")
            self.assertAlmostEqual(report["setup_slack"], 0.787)
            self.assertIsNone(report["hold_slack"])
            self.assertEqual(report["no_paths"], [{"line": 6, "check": None}, {"line": 8, "check": "hold"}])
        # A summary of 0 without a path report and without a no-path line stays valid: the slack is not negative.
        report = orlog.timing_report("wns max 0.00\ntns max 0.00\n")
        self.assertEqual(orlog.check_timing(report, orlog.design_violations(""))[0], "valid")
        # The newest run in an appended log has no path: the slack lines before it are of an older run.
        appended = orlog.read_text(os.path.join(FIX, "sta_valid.log")) + orlog.read_text(os.path.join(FIX, "sta_no_paths.log"))
        report = orlog.timing_report(appended)
        status, reasons = orlog.check_timing(report, orlog.design_violations(appended))
        self.assertEqual(status, "not run")
        self.assertIn("older run", reasons[0])

    def test_the_time_unit_can_change_inside_a_log(self):
        # A run of the tool: one slack, in ps after 'time 1ps' and in ns after 'time 1ns'.
        response = self.run_op("timing", {"log": "sta_units_twice.log", "clock_period_ns": 1})
        m = response["measurements"]
        self.assertEqual(response["status"], "completed")
        self.assertAlmostEqual(m["worst_slack_ns"]["value"], -1.013345)
        self.assertAlmostEqual(m["setup_ws_ns"]["value"], -1.013345)
        self.assertEqual(m["slack_limit_check"]["value"], 1)
        self.assertIn("time unit of the log: ps, then ns (stated in the log)", response["report"])
        # A unit line after the numbers is the unit of the numbers before it (a report_units at the end of a script).
        report = orlog.timing_report("worst slack max -104.2\n time 1ps\n")
        self.assertAlmostEqual(report["worst_slack"], -0.1042)
        # The period of a create_clock line has the unit in use at that line.
        text = "set_cmd_units -time ps\ncreate_clock -name clk -period 7100 [get_ports clk]\nset_cmd_units -time ns\nworst slack max -0.5\n"
        report = orlog.timing_report(text)
        self.assertAlmostEqual(report["period"], 7.1)
        self.assertAlmostEqual(report["worst_slack"], -0.5)
        # The input time_unit is the unit of every line.
        report = orlog.timing_report(orlog.read_text(os.path.join(FIX, "sta_units_twice.log")), "ps")
        self.assertAlmostEqual(report["worst_slack"], -1.013345)
        self.assertEqual(report["time_unit_source"], "input")

    def test_timing_units_and_unchecked_limit(self):
        ps = self.run_op("timing", {"log": "sta_units_ps.log", "clock_period_ns": 7.1})
        self.assertEqual(ps["status"], "completed")
        self.assertAlmostEqual(ps["measurements"]["worst_slack_ns"]["value"], -0.1042)
        self.assertAlmostEqual(ps["measurements"]["clock_period_ns"]["value"], 7.1)
        self.assertEqual(ps["measurements"]["slack_limit_check"]["value"], 1)
        self.assertIn("time unit of the log: ps (stated in the log)", ps["report"])
        with tempfile.TemporaryDirectory() as work:
            with open(os.path.join(work, "summary.log"), "w") as f:
                f.write("wns max -200\nworst slack max -200\n")
            request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "openroad", "operation": "timing",
                       "inputs": {"log": "summary.log", "clock_period_ns": 10}, "root": work, "work_dir": work,
                       "response_path": os.path.join(work, "response.json")}

            def run(**inputs):
                request["inputs"] = dict({"log": "summary.log", "clock_period_ns": 10}, **inputs)
                with open(os.path.join(work, "request.json"), "w") as f:
                    json.dump(request, f)
                self.assertEqual(openroad_adapter.main(["openroad_adapter.py", os.path.join(work, "request.json")]), 0)
                with open(request["response_path"]) as f:
                    return json.load(f)

            unknown = run()
            self.assertEqual(unknown["measurements"]["slack_limit_check"]["status"], "missing")
            self.assertTrue(unknown["measurements"]["slack_limit_check"]["reason"].startswith("not run: "))
            self.assertIn("slack limit check: not run", " ".join(unknown["report"]))
            self.assertEqual([d["severity"] for d in unknown["diagnostics"]], ["warning"])
            self.assertEqual(run(time_unit="ps")["status"], "completed")
            self.assertAlmostEqual(run(time_unit="ps")["measurements"]["worst_slack_ns"]["value"], -0.2)
            self.assertEqual(run(time_unit="ns")["status"], "failed")
            self.assertEqual(run(time_unit="weeks")["status"], "failed")

    def test_a_worst_slack_without_its_path_report(self):
        # The path report of the clock ca, then the worst slack of the design, which is on the clock cb.
        response = self.run_op("timing", {"log": "sta_two_clocks_one_path.log"})
        m = response["measurements"]
        self.assertEqual(response["status"], "completed")
        self.assertAlmostEqual(m["worst_slack_ns"]["value"], -1.930)
        self.assertEqual(m["slack_limit_check"]["status"], "missing")
        self.assertTrue(m["slack_limit_check"]["reason"].startswith("not run: "))
        self.assertNotIn("clock_period_ns", m)
        # The path that the log shows is not the path of the worst slack: its stages are not the stages of the worst path.
        self.assertEqual((m["worst_path_stages"]["status"], m["worst_path_stages"]["value"]), ("missing", None))
        self.assertIn("line 51", m["worst_path_stages"]["reason"])
        self.assertEqual(m["worst_path_logic_depth"]["status"], "missing")
        self.assertTrue(any(line.startswith("path report at line 16 (not the path of the worst slack") for line in response["report"]))
        self.assertEqual([d["severity"] for d in response["diagnostics"]], ["warning"])
        self.assertIn("did not run", response["diagnostics"][0]["message"])
        # With the period of cb from the caller, the check runs: 19.3 periods negative.
        given = self.run_op("timing", {"log": "sta_two_clocks_one_path.log", "clock_period_ns": 0.1})
        self.assertEqual(given["status"], "failed")
        self.assertIn("19.3 clock periods negative", given["measurements"]["timing_check"]["reason"])
        self.assertFalse(any("logic of the worst path" in d["message"] for d in given["diagnostics"]))
        # Negative control: the log with the path report of each clock.
        full = self.run_op("timing", {"log": "sta_two_clocks.log"})
        self.assertEqual(full["status"], "failed")
        self.assertEqual(full["measurements"]["clock_period_ns"]["value"], 0.1)
        self.assertEqual(full["measurements"]["slack_limit_check"]["value"], 1)
        self.assertEqual(full["measurements"]["worst_path_stages"]["status"], "measured")
        self.assertTrue(any("logic of the worst path" in d["message"] for d in full["diagnostics"]))

    def test_violations_by_corner_and_a_cut_table_in_the_response(self):
        response = self.run_op("timing", {"log": "sta_two_corners_slew.log", "max_violations": 20})
        self.assertEqual(response["status"], "failed")
        self.assertEqual(response["measurements"]["max_slew_violations"]["value"], 56)
        self.assertIn("max slew violations by corner: slow 56, fast 18", response["report"])
        self.assertEqual(self.run_op("timing", {"log": "sta_two_corners_slew.log", "max_violations": 56})["status"], "completed")
        with tempfile.TemporaryDirectory() as work:
            with open(os.path.join(work, "cut.log"), "w") as f:
                f.write("worst slack max 0.5\nmax slew\n\nPin  Limit  Slew  Slack\n-----------------\n")
            request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "openroad", "operation": "timing",
                       "inputs": {"log": "cut.log"}, "root": work, "work_dir": work, "response_path": os.path.join(work, "response.json")}
            with open(os.path.join(work, "request.json"), "w") as f:
                json.dump(request, f)
            self.assertEqual(openroad_adapter.main(["openroad_adapter.py", os.path.join(work, "request.json")]), 0)
            with open(request["response_path"]) as f:
                cut = json.load(f)
        self.assertEqual(cut["status"], "failed")
        count = cut["measurements"]["max_slew_violations"]
        self.assertEqual((count["status"], count["value"]), ("missing", None))
        self.assertIn("cut off", count["reason"])

    def test_a_multicycle_path_in_the_response(self):
        whole = orlog.read_text(os.path.join(FIX, "sta_multicycle.log"))
        with tempfile.TemporaryDirectory() as work:
            with open(os.path.join(work, "path.log"), "w") as f:
                f.write(whole[:whole.index("Clock ")])
            request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "openroad", "operation": "timing",
                       "inputs": {"log": "path.log"}, "root": work, "work_dir": work, "response_path": os.path.join(work, "response.json")}

            def run(**inputs):
                request["inputs"] = dict({"log": "path.log"}, **inputs)
                with open(os.path.join(work, "request.json"), "w") as f:
                    json.dump(request, f)
                self.assertEqual(openroad_adapter.main(["openroad_adapter.py", os.path.join(work, "request.json")]), 0)
                with open(request["response_path"]) as f:
                    return json.load(f)

            # The path report alone: 0.3 ns is not reported as the clock period, and the limit check is not run.
            alone = run()
            m = alone["measurements"]
            self.assertNotIn("clock_period_ns", m)
            self.assertEqual(m["slack_limit_check"]["status"], "missing")
            self.assertTrue(m["slack_limit_check"]["reason"].startswith("not run: "))
            self.assertIn("launch edge to capture edge of the path of the worst slack: 0.3 ns (clock cb)", alone["report"])
            self.assertEqual([d["severity"] for d in alone["diagnostics"]], ["warning"])
            # With the period from the caller: 17.3 periods, and the report names the three cycles.
            given = run(clock_period_ns=0.1)
            self.assertEqual(given["status"], "failed")
            self.assertIn("17.3 clock periods negative", given["measurements"]["timing_check"]["reason"])
            self.assertTrue(any("3 clock periods between its launch edge and its capture edge" in line for line in given["report"]))
        # The log with the clock table: the period is in the response, with its source.
        full = self.run_op("timing", {"log": "sta_multicycle.log"})
        self.assertEqual(full["status"], "failed")
        self.assertEqual(full["measurements"]["clock_period_ns"]["value"], 0.1)
        self.assertIn("clock_properties", full["measurements"]["clock_period_ns"]["source"])
        # Negative control: a path of one cycle with its create_clock line (the two-clock fixture).
        one = self.run_op("timing", {"log": "sta_two_clocks.log"})
        self.assertEqual(one["measurements"]["clock_period_ns"]["value"], 0.1)
        self.assertFalse(any("clock periods between its launch edge" in line for line in one["report"]))

    def test_timing_appended_failure_is_not_run(self):
        response = self.run_op("timing", {"log": "sta_valid_then_not_a_module.log"})
        self.assertEqual(response["status"], "failed")
        self.assertTrue(response["measurements"]["timing_check"]["reason"].startswith("not run: the last run in the log"))
        self.assertEqual(response["measurements"]["worst_slack_ns"]["status"], "missing")
        self.assertNotIn("worst_path_stages", response["measurements"])

    def test_spef_triplets_units_and_unreadable_files(self):
        triplets = self.run_op("spef", {"spef": "hand_triplets.spef"})
        self.assertEqual(triplets["status"], "failed")
        self.assertEqual((triplets["measurements"]["res_segments"]["value"], triplets["measurements"]["res_zero_segments"]["value"]), (5, 2))
        unit = self.run_op("spef", {"spef": "hand_unknown_unit.spef"})
        self.assertEqual(unit["status"], "failed")
        self.assertEqual(unit["measurements"]["res_total_ohm"]["status"], "failed")
        self.assertEqual(unit["measurements"]["res_segments"]["value"], 2)
        with tempfile.TemporaryDirectory() as work:
            with open(os.path.join(work, "x.spef.gz"), "w") as f:
                f.write("not gzip data")
            request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "openroad", "operation": "spef",
                       "inputs": {"spef": "x.spef.gz"}, "root": work, "work_dir": work, "response_path": os.path.join(work, "response.json")}
            with open(os.path.join(work, "request.json"), "w") as f:
                json.dump(request, f)
            self.assertEqual(openroad_adapter.main(["openroad_adapter.py", os.path.join(work, "request.json")]), 0)
            with open(request["response_path"]) as f:
                response = json.load(f)
        self.assertEqual(response["status"], "failed")
        self.assertEqual(response["report"], ["spef check: not run", "tool version: not known (the file cannot be read)"])
        self.assertTrue(response["measurements"]["spef_check"]["reason"].startswith("not run: the file x.spef.gz cannot be read"))

    def test_spef(self):
        good = self.run_op("spef", {"spef": "acc_lef_res.spef"})
        self.assertEqual(good["status"], "completed")
        self.assertEqual(good["measurements"]["spef_check"]["value"], 1)
        self.assertEqual(good["measurements"]["res_zero_fraction"]["value"], 0)
        self.assertEqual(good["report"][0], "spef check: valid")
        bad = self.run_op("spef", {"spef": "acc_lef_res_no_resistance.spef"})
        self.assertEqual(bad["status"], "failed")
        self.assertEqual(bad["measurements"]["spef_check"]["status"], "failed")
        self.assertTrue(bad["measurements"]["spef_check"]["reason"].startswith("invalid: all "))
        self.assertEqual(bad["measurements"]["res_zero_fraction"]["value"], 1)
        self.assertEqual(bad["report"][0], "spef check: invalid")
        self.assertIn("-lef_res", bad["diagnostics"][0]["message"])
        self.assertEqual(self.run_op("spef", {"spef": "none.spef"})["status"], "failed")

    def test_a_net_without_a_capacitance_value_is_not_a_capacitance_of_zero(self):
        """A *D_NET line whose total capacitance is not a number: the sum of the file is not measured, the net is
        named, and the file is invalid. The resistance counts are still there."""
        good = SPEF_NET.format(name="n1", cap="0.5", res="12.5")
        with tempfile.TemporaryDirectory() as work:
            response = run_files(work, "spef", {"spef": "bad.spef"}, {"bad.spef": SPEF_HEAD + good + SPEF_NET.format(name="n2", cap="?", res="3")})
            m = response["measurements"]
            self.assertEqual((m["cap_total_pf"]["value"], m["cap_total_pf"]["status"]), (None, "failed"))
            self.assertIn("1 of 2 nets have no capacitance value in their *D_NET line (first: n2, line 19)", m["cap_total_pf"]["reason"])
            self.assertEqual(m["cap_bad_nets"]["value"], 1)
            self.assertEqual((response["status"], m["spef_check"]["status"]), ("failed", "failed"))
            self.assertIn("n2, line 19", m["spef_check"]["reason"])
            self.assertEqual((m["res_segments"]["value"], m["res_total_ohm"]["value"]), (4, 30.5))
            # A *D_NET line that ends after the net name has no value either.
            short = run_files(work, "spef", {"spef": "short.spef"}, {"short.spef": SPEF_HEAD + good.replace("*D_NET n1 0.5", "*D_NET n1")})
            self.assertEqual((short["measurements"]["cap_total_pf"]["status"], short["measurements"]["cap_bad_nets"]["value"]), ("failed", 1))
            # Control: the same file with a value in each *D_NET line. A capacitance of 0 is a value.
            whole = run_files(work, "spef", {"spef": "good.spef"}, {"good.spef": SPEF_HEAD + good + SPEF_NET.format(name="n2", cap="0", res="3")})
            m = whole["measurements"]
            self.assertEqual((whole["status"], m["spef_check"]["value"], m["cap_total_pf"]["value"], m["cap_bad_nets"]["value"]), ("completed", 1, 0.5, 0))

    def test_a_number_beyond_the_range_of_a_float_gives_strict_json(self):
        """'1e309' is infinity as a 64-bit float. Such a value is not a resistance: the file is invalid, and the
        response has no token that is not JSON (run_files reads it as strict JSON)."""
        net = SPEF_NET.format(name="n1", cap="0.5", res="{}")
        with tempfile.TemporaryDirectory() as work:
            response = run_files(work, "spef", {"spef": "x.spef"}, {"x.spef": SPEF_HEAD + net.format("1e309")})
            m = response["measurements"]
            self.assertEqual((response["status"], m["spef_check"]["status"], m["res_bad_rows"]["value"]), ("failed", "failed", 1))
            self.assertIn("line 15: 1 u1:Y n1:1 1e309 (a value beyond the range of a number)", m["spef_check"]["reason"])
            # The sum of the other rows is not the resistance of the file.
            self.assertEqual((m["res_total_ohm"]["value"], m["res_total_ohm"]["status"]), (None, "failed"))
            # A value that leaves the range with the unit of the file (1e306 kilohm).
            kohm = run_files(work, "spef", {"spef": "x.spef"}, {"x.spef": SPEF_HEAD.replace("1 OHM", "1 KOHM") + net.format("1e306")})
            self.assertEqual((kohm["status"], kohm["measurements"]["res_bad_rows"]["value"]), ("failed", 1))
            # Two values in range whose sum is not.
            both = run_files(work, "spef", {"spef": "x.spef"}, {"x.spef": SPEF_HEAD + net.format("1e308").replace("7.5", "1e308")})
            m = both["measurements"]
            self.assertEqual((both["status"], m["res_total_ohm"]["value"], m["res_total_ohm"]["status"]), ("failed", None, "failed"))
            self.assertIn("The sum of the resistance values is beyond the range of a number", m["spef_check"]["reason"])
            # A unit factor and a net capacitance beyond the range.
            unit = run_files(work, "spef", {"spef": "x.spef"}, {"x.spef": SPEF_HEAD.replace("1 OHM", "1e309 OHM") + net.format("3")})
            self.assertIn("the units of the file are not supported", unit["measurements"]["spef_check"]["reason"])
            cap = run_files(work, "spef", {"spef": "x.spef"}, {"x.spef": SPEF_HEAD + net.format("3").replace("n1 0.5", "n1 1e309")})
            self.assertEqual((cap["measurements"]["cap_bad_nets"]["value"], cap["measurements"]["cap_total_pf"]["status"]), (1, "failed"))
            # Control: a large value in range is a value.
            large = run_files(work, "spef", {"spef": "x.spef"}, {"x.spef": SPEF_HEAD + net.format("1e300")})
            self.assertEqual((large["status"], large["measurements"]["res_total_ohm"]["value"]), ("completed", 1e300))
            # The same rule for each operation: a slack of 1e999 in a timing log is not a result and not a pass.
            timing = run_files(work, "timing", {"log": "x.log"}, {"x.log": "Startpoint: a\nEndpoint: b\n   1e999   slack (MET)\n"})
            m = timing["measurements"]
            self.assertEqual((timing["status"], m["worst_slack_ns"]["value"], m["worst_slack_ns"]["status"], m["timing_check"]["status"]),
                             ("failed", None, "failed", "failed"))
            self.assertIn("not a finite number", timing["diagnostics"][-1]["message"])
            # Control: the same log with a slack in range.
            timing = run_files(work, "timing", {"log": "x.log"}, {"x.log": "Startpoint: a\nEndpoint: b\n   1e3   slack (MET)\n"})
            self.assertEqual((timing["status"], timing["measurements"]["worst_slack_ns"]["value"]), ("completed", 1000.0))

    def test_the_tool_and_its_version_come_from_the_file(self):
        """The tool of a response is the tool that wrote the input file, when the file states it."""
        # A SPEF file of an extraction: *PROGRAM "OpenROAD", *VERSION "26Q4" (lines 5 and 6).
        response = self.run_op("spef", {"spef": "acc_lef_res.spef"})
        self.assertEqual(response["tool"], {"name": "OpenROAD", "version": "26Q4", "source": "acc_lef_res.spef:6"})
        self.assertIn("tool: OpenROAD 26Q4 (*PROGRAM and *VERSION of the file)", response["report"])
        # The logs of two builds of OpenSTA: the start line has the version and the commit.
        for name, version in (("sta_format_end.log", "3.2.0 4e6ff54479"), ("sta_two_corners_slew.log", "3.1.0 e983e15b2c")):
            for operation in ("timing", "parse"):
                with self.subTest(name=name, operation=operation):
                    response = self.run_op(operation, {"log": name})
                    self.assertEqual(response["tool"], {"name": "OpenSTA", "version": version, "source": name + ":1"})
                    self.assertIn("tool: OpenSTA {} (line 1)".format(version), response["report"])
        with tempfile.TemporaryDirectory() as work:
            # The start line of OpenROAD, and a log that a script appends to: the last start line counts.
            log = "OpenROAD v2.0-17598-ga008522d8 \nFeatures included (+) or not (-): +GPU +GUI +Python\nwns max 0.10\nworst slack max 0.10\n"
            response = run_files(work, "timing", {"log": "x.log"}, {"x.log": log})
            self.assertEqual(response["tool"], {"name": "OpenROAD", "version": "v2.0-17598-ga008522d8", "source": "x.log:1"})
            response = run_files(work, "timing", {"log": "x.log"}, {"x.log": log + "OpenSTA 3.2.0 4e6ff54479 Copyright (c) 2026\nworst slack max 0.20\n"})
            self.assertEqual((response["tool"]["name"], response["tool"]["version"], response["tool"]["source"]), ("OpenSTA", "3.2.0 4e6ff54479", "x.log:5"))
            # Control: a line that only starts with the name of the tool is no start line.
            response = run_files(work, "timing", {"log": "x.log"}, {"x.log": "OpenROAD will use 16 threads\nOpenSTA is a timing tool\nworst slack max 0.10\n"})
            self.assertEqual(response["tool"], {"name": "openroad", "version": None, "source": None})
            # A SPEF file without a *VERSION line: the program is named, the version is not known.
            spef = run_files(work, "spef", {"spef": "x.spef"}, {"x.spef": SPEF_HEAD.replace("*T_UNIT", '*PROGRAM "extractor"\n*T_UNIT') + SPEF_NET.format(name="n1", cap="0.5", res="3")})
            self.assertEqual(spef["tool"], {"name": "extractor", "version": None, "source": None})
            self.assertIn("tool version: not stated in the file (*PROGRAM extractor, no *VERSION line)", spef["report"])
        # Control: a step log of a flow and a log without a start line do not state the tool. The version is not
        # known, and the report says so.
        for operation, name in (("parse", "hold_closed.log"), ("timing", "sta_valid.log")):
            response = self.run_op(operation, {"log": name})
            self.assertEqual(response["tool"], {"name": "openroad", "version": None, "source": None})
            self.assertIn("tool version: not stated in the file", response["report"])

    def test_an_input_error_has_a_response(self):
        """A damaged .gz log and 'inputs' that are not an object are input errors: a failed response with the
        reason, exit code 0 (run_files stops at another exit code)."""
        import gzip
        with tempfile.TemporaryDirectory() as work:
            good = os.path.join(work, "good.log.gz")
            with gzip.open(good, "wt") as f:
                f.write(orlog.read_text(os.path.join(FIX, "sta_valid.log")) * 4)
            with open(good, "rb") as f:
                data = f.read()
            with open(os.path.join(work, "cut.log.gz"), "wb") as f:
                f.write(data[:len(data) // 2])
            with open(os.path.join(work, "damaged.log.gz"), "wb") as f:
                f.write(data[:40] + bytes(40) + data[80:])
            for operation in ("parse", "timing"):
                for name, kind in (("cut.log.gz", "EOFError"), ("damaged.log.gz", ""), ("text.log.gz", "BadGzipFile")):
                    with self.subTest(operation=operation, name=name):
                        response = run_files(work, operation, {"log": name}, {"text.log.gz": "worst slack max 0.5\n"})
                        self.assertEqual(response["status"], "failed")
                        message = response["diagnostics"][0]["message"]
                        self.assertIn("the file {} cannot be read".format(name), message)
                        self.assertIn(kind, message)
                # Control: the whole .gz file is read.
                self.assertEqual(run_files(work, operation, {"log": "good.log.gz"}, {})["status"], "completed")
            for operation in ("parse", "timing", "spef"):
                with self.subTest(operation=operation):
                    for inputs, shape in ((["a.log"], "a list"), ("a.log", "a str"), (5, "a int")):
                        response = run_files(work, operation, inputs, {})
                        self.assertEqual(response["status"], "failed")
                        self.assertIn("the 'inputs' of the request must be an object", response["diagnostics"][0]["message"])
                        self.assertIn(shape, response["diagnostics"][0]["message"])
            # A Liberty input: one file name is a list of one, a number is an input error, and a damaged file is a
            # warning (its corner is not compared).
            log = "Reading timing library for the 'nom_slow_1p08V_125C' corner at '/pdk/slow.lib'…\n"
            files = {"x.log": log, "slow.lib": orlog.read_text(os.path.join(FIX, "slow.lib"))}
            one = run_files(work, "parse", {"log": "x.log", "liberty": "slow.lib"}, files)
            self.assertEqual((one["status"], one["measurements"]["corner_label_check"]["value"]), ("completed", 1))
            self.assertIn("input 'liberty' must be", run_files(work, "parse", {"log": "x.log", "liberty": 5}, files)["diagnostics"][0]["message"])
            with open(os.path.join(work, "slow.lib.gz"), "wb") as f:
                f.write(data[:len(data) // 2])
            bad = run_files(work, "parse", {"log": "x.log", "liberty": ["slow.lib.gz"]}, files)
            self.assertEqual((bad["status"], bad["input_files"]["complete"], bad["measurements"]["corner_label_check"]["status"]),
                             ("completed", False, "missing"))
            self.assertIn("the Liberty file slow.lib.gz cannot be read", bad["diagnostics"][0]["message"])

    def test_an_operation_without_its_input_is_not_run(self):
        """A file that is not there: the check of the operation is in the response as 'not run', and the list of
        input files is empty and not complete. A response without the check would say nothing about it."""
        with tempfile.TemporaryDirectory() as work:
            for operation, key, checks in (("spef", "spef", {"spef_check": "missing"}),
                                           ("timing", "log", {"timing_check": "failed", "worst_slack_ns": "missing"}),
                                           ("parse", "log", {"errors": "missing", "warnings": "missing"})):
                with self.subTest(operation=operation):
                    response = run_files(work, operation, {key: "no-such-input"}, {})
                    self.assertEqual((response["status"], response["input_files"]), ("failed", {"complete": False, "files": []}))
                    self.assertEqual({name: m["status"] for name, m in response["measurements"].items()}, checks)
                    for m in response["measurements"].values():
                        self.assertIsNone(m["value"])
                        self.assertTrue(m["reason"].startswith("not run: the "), m["reason"])
                        self.assertIn("no-such-input is not there", m["reason"])
                    self.assertEqual(response["report"][0], operation + " check: not run")
                    self.assertIn("no-such-input is not there", response["diagnostics"][0]["message"])
                    # The same for an input with a wrong value and for a request without the input.
                    for inputs in ({}, {key: 5}):
                        response = run_files(work, operation, inputs, {})
                        self.assertEqual(sorted(response["measurements"]), sorted(checks))
                        self.assertIn("not run: ", list(response["measurements"].values())[0]["reason"])
            # A log that is there and cannot be read is in the list of input files, with its hash.
            response = run_files(work, "timing", {"log": "x.log.gz"}, {"x.log.gz": "not gzip data\n"})
            self.assertEqual([(f["path"], f["role"], f["bytes"]) for f in response["input_files"]["files"]], [("x.log.gz", "log", 14)])
            self.assertTrue(response["measurements"]["timing_check"]["reason"].startswith("not run: the file x.log.gz cannot be read"))
            # A wrong limit: the check did not run, and the response says so.
            response = run_files(work, "timing", {"log": "x.log", "max_violations": -1}, {"x.log": "worst slack max 0.5\n"})
            self.assertEqual(response["measurements"]["timing_check"]["reason"], "not run: input 'max_violations' must be a number that is not negative")
            # Control: the same request with the file and a good limit has the check with a result.
            response = run_files(work, "timing", {"log": "x.log", "max_violations": 0}, {"x.log": "worst slack max 0.5\n"})
            self.assertEqual((response["status"], response["measurements"]["timing_check"]["value"], response["input_files"]["complete"]),
                             ("completed", 1, True))
            # An operation that the adapter does not have has no measurement to give.
            response = run_files(work, "route", {}, {})
            self.assertEqual((response["status"], response["measurements"], response["input_files"]), ("failed", {}, {"complete": False, "files": []}))

    def test_a_resistor_from_a_node_to_the_same_node_is_no_wire_resistance(self):
        """A net with a port and a load whose only resistor goes from the port to the port: no resistance between
        the two terminals. The same net with the resistor between the terminals is the control."""
        head = '*SPEF "IEEE 1481-1998"\n*DESIGN "top"\n*C_UNIT 1 PF\n*R_UNIT 1 OHM\n'
        net = "*D_NET {0} 0.1\n*CONN\n*P {0} I\n*I FF{0}:CK I\n*CAP\n1 {0} 0.1\n*RES\n1 {0} {1} 10\n*END\n"
        with tempfile.TemporaryDirectory() as work:
            loop = run_files(work, "spef", {"spef": "x.spef"}, {"x.spef": head + net.format("clk", "clk")})
            m = loop["measurements"]
            self.assertEqual((loop["status"], m["spef_check"]["status"]), ("failed", "failed"))
            self.assertEqual((m["res_segments"]["value"], m["res_self_loops"]["value"], m["nets_unconnected"]["value"]), (0, 1, 1))
            self.assertIn("no resistance segment (*RES); 1 row of the *RES sections goes from a node to the same node", m["spef_check"]["reason"])
            self.assertEqual(m["res_total_ohm"]["value"], 0)
            connected = run_files(work, "spef", {"spef": "x.spef"}, {"x.spef": head + net.format("clk", "FFclk:CK")})
            m = connected["measurements"]
            self.assertEqual((connected["status"], m["spef_check"]["value"]), ("completed", 1))
            self.assertEqual((m["res_segments"]["value"], m["res_self_loops"]["value"], m["nets_unconnected"]["value"], m["res_total_ohm"]["value"]),
                             (1, 0, 0, 10))
            # One net of a file with such a resistor only, the other nets with wire resistance: the file is invalid,
            # and the reason names the net.
            mixed = {"x.spef": head + net.format("a", "FFa:CK") + net.format("b", "b") + net.format("c", "FFc:CK")}
            one = run_files(work, "spef", {"spef": "x.spef"}, mixed)
            m = one["measurements"]
            self.assertEqual((one["status"], m["res_segments"]["value"], m["res_self_loops"]["value"], m["nets_unconnected"]["value"]), ("failed", 2, 1, 1))
            self.assertIn("1 of 3 nets have two or more terminals and no resistance between two different nodes (first: b, line 14 "
                          "(2 terminals, 1 resistor from a node to the same node)", m["spef_check"]["reason"])
            # The limit is an input: the caller can state that the file can have such a net.
            allowed = run_files(work, "spef", {"spef": "x.spef", "max_unconnected_nets": 1}, mixed)
            self.assertEqual((allowed["status"], allowed["measurements"]["nets_unconnected"]["value"]), ("completed", 1))
            # A net with two terminals and no *RES section at all is such a net too.
            bare = {"x.spef": head + net.format("a", "FFa:CK") + net.format("b", "FFb:CK").replace("*RES\n1 b FFb:CK 10\n", "")}
            self.assertIn("(2 terminals, no resistor)", run_files(work, "spef", {"spef": "x.spef"}, bare)["measurements"]["spef_check"]["reason"])
            # Control: a net with one terminal and no resistor has nothing to connect.
            single = {"x.spef": head + net.format("a", "FFa:CK") + "*D_NET d 0.1\n*CONN\n*I FFd:Q O\n*CAP\n1 d 0.1\n*END\n"}
            alone = run_files(work, "spef", {"spef": "x.spef"}, single)
            self.assertEqual((alone["status"], alone["measurements"]["nets_unconnected"]["value"]), ("completed", 0))
        # Control: the nets of a routed block (the first 12 nets of an extraction).
        counts = orspef.read_spef(os.path.join(FIX, "acc_lef_res.spef"))
        self.assertEqual((counts["nets"], counts["res_self_loops"], counts["nets_unconnected"]), (12, 0, 0))

    def test_spef_cut_inside_a_net(self):
        text = orlog.read_text(os.path.join(FIX, "acc_lef_res.spef"))
        with tempfile.TemporaryDirectory() as work:
            def run(name, content):
                with open(os.path.join(work, name), "w") as f:
                    f.write(content)
                request = {"contract": "simra.adapter/0", "experiment": None, "adapter": "openroad", "operation": "spef",
                           "inputs": {"spef": name}, "root": work, "work_dir": work, "response_path": os.path.join(work, "response.json")}
                with open(os.path.join(work, "request.json"), "w") as f:
                    json.dump(request, f)
                self.assertEqual(openroad_adapter.main(["openroad_adapter.py", os.path.join(work, "request.json")]), 0)
                with open(request["response_path"]) as f:
                    return json.load(f)

            cut = run("cut.spef", text[:text.index("\n", text.index("*RES\n") + 5) + 1])
            self.assertEqual(cut["status"], "failed")
            self.assertEqual(cut["measurements"]["spef_check"]["status"], "failed")
            self.assertIn("ends inside the net", cut["measurements"]["spef_check"]["reason"])
            self.assertEqual((cut["measurements"]["nets"]["value"], cut["measurements"]["nets_unclosed"]["value"]), (1, 1))
            self.assertIn("not complete", cut["diagnostics"][0]["message"])
            self.assertNotIn("-lef_res", cut["diagnostics"][0]["message"])
            # Negative control: the whole file.
            whole = run("whole.spef", text)
            self.assertEqual((whole["status"], whole["measurements"]["nets_unclosed"]["value"]), ("completed", 0))


if __name__ == "__main__":
    unittest.main()
