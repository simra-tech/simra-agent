"""Tests of the iverilog adapter, operation vectors, without Icarus Verilog.

The files in fixtures/saved are the output words that vvp of the tool image wrote for the vectors of fixtures/vectors
(Icarus Verilog 14.0 devel, s20260301), and the test bench that it compiled. The tests put two small programs in the
place of iverilog and vvp: they give these saved files back. test/iverilog-container.test.mjs runs the real tools.
"""

import json
import os
import shutil
import stat
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)

import iverilog_adapter as iv  # noqa: E402

FIX = os.path.join(HERE, "fixtures")

IVERILOG_STUB = """#!{python}
import os, sys
if os.environ.get("STUB_COMPILE") == "fail":
    print("sat_add.v:12: syntax error")
    print("sat_add.v:12: error: malformed statement")
    sys.exit(2)
if "-V" in sys.argv:
    print("Icarus Verilog version 14.0 (devel) (s20260301-stub)")
    sys.exit(0)
open(sys.argv[sys.argv.index("-o") + 1], "w").write("stub\\n")
"""

VVP_STUB = """#!{python}
import os, shutil, sys
args = dict(a[1:].split("=", 1) for a in sys.argv if a.startswith("+"))
mode = os.environ.get("STUB_VVP", "")
if mode == "crash":
    sys.exit(3)
saved = os.path.join(os.environ["STUB_SAVED"], args["out"])
if mode == "short":
    open(args["out"], "w").write(open(saved).read().split("\\n")[0] + "\\n")
else:
    shutil.copy(saved, args["out"])
print("SIMRA_BENCH_DONE " + args["cycles"])
"""


class Case(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="simra-iverilog-")
        self.addCleanup(shutil.rmtree, self.root, True)
        for name in ("bench.json", "sat_add.v", "sat_add_wrap.v", "mux.v"):
            shutil.copy(os.path.join(FIX, name), self.root)
        shutil.copytree(os.path.join(FIX, "vectors"), os.path.join(self.root, "vectors"))
        shutil.copytree(os.path.join(FIX, "mux_vectors"), os.path.join(self.root, "mux_vectors"))
        bin_dir = os.path.join(self.root, "stub-bin")
        os.mkdir(bin_dir)
        for name, text in (("iverilog", IVERILOG_STUB), ("vvp", VVP_STUB)):
            path = os.path.join(bin_dir, name)
            with open(path, "w") as f:
                f.write(text.format(python=sys.executable))
            os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC)
        self.env = {"SIMRA_IVERILOG": os.path.join(bin_dir, "iverilog"), "SIMRA_VVP": os.path.join(bin_dir, "vvp")}
        self.old = {k: os.environ.get(k) for k in ("SIMRA_IVERILOG", "SIMRA_VVP", "STUB_SAVED", "STUB_COMPILE", "STUB_VVP")}
        self.addCleanup(self.restore)

    def restore(self):
        for k, v in self.old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def run_vectors(self, inputs, saved="sat_add", **env):
        os.environ.update(self.env)
        os.environ["STUB_SAVED"] = os.path.join(FIX, "saved", saved)
        for k in ("STUB_COMPILE", "STUB_VVP"):
            os.environ.pop(k, None)
        os.environ.update(env)
        work = tempfile.mkdtemp(prefix="work-", dir=self.root)
        request = {"contract": iv.CONTRACT, "operation": "vectors", "inputs": inputs, "root": self.root, "work_dir": work,
                   "response_path": os.path.join(work, "response.json")}
        response = iv.vectors(request)
        rows = {}
        table = os.path.join(work, "vectors.json")
        if os.path.isfile(table):
            with open(table) as f:
                rows = {r["id"]: r for r in json.load(f)["rows"]}
        return response, rows


class Vectors(Case):
    def test_rows_of_the_reference(self):
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": "vectors"})
        self.assertEqual(response["status"], "completed")
        self.assertEqual({k: r["status"] for k, r in rows.items()},
                         {"add": "pass", "lower": "pass", "reset": "pass", "upper": "pass", "outside": "not_run", "no_expected": "not_run"})
        m = response["measurements"]
        self.assertEqual([m[k]["value"] for k in ("vectors", "vectors_run", "vectors_passed", "vectors_not_run")], [6, 4, 4, 2])
        # A vector did not run: vectors_failed has no value, so "vectors_failed <= 0" cannot pass.
        self.assertEqual((m["vectors_failed"]["value"], m["vectors_failed"]["status"]), (None, "failed"))
        self.assertIn("2 of 6 vectors did not run (no_expected, outside)", m["vectors_failed"]["reason"])
        # The observed outputs of each cycle are in the row, with the sign of a signed output.
        self.assertEqual(rows["add"]["got"]["cycles"], [{"y": 7, "ovf": 0}, {"y": -1, "ovf": 0}, {"y": 11, "ovf": 0}])
        self.assertEqual(rows["reset"]["got"]["cycles"][1], {"y": 0, "ovf": 0})
        self.assertIn("outside the input domain: stimulus cycle 0 gives b = 101", rows["outside"]["reason"])
        self.assertIn("not a proof", rows["outside"]["reason"])
        self.assertIn("names no value", rows["no_expected"]["reason"])
        roles = sorted((f["role"], f["path"]) for f in response["input_files"]["files"])
        self.assertIn(("reference", "sat_add.v"), roles)
        self.assertIn(("bench", "bench.json"), roles)
        self.assertEqual(sum(1 for r, _ in roles if r == "vector"), 6)
        self.assertTrue(all(len(f["sha256"]) == 64 for f in response["input_files"]["files"]))
        self.assertEqual(response["outputs"][0]["role"], "vectors")
        self.assertEqual(response["tool"]["version"], "14.0 (devel) (s20260301-stub)")
        self.assertEqual(response["commands"][0]["argv"][1:4], ["-g2012", "-s", "simra_vector_tb"])
        self.assertTrue(response["report"][0].startswith("model reference (sat_add.v), top sat_add: 6 vectors, 4 pass, 0 fail, 2 not run"))

    def test_all_vectors_run(self):
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": ["vectors/add.json", "vectors/lower.json", "vectors/reset.json", "vectors/upper.json"]})
        self.assertEqual(response["measurements"]["vectors_failed"], {"value": 0, "unit": "", "status": "measured", "source": response["outputs"][0]["path"]})
        self.assertEqual(len(rows), 4)

    def test_a_fault_gives_a_fail_row_with_the_first_difference(self):
        files = ["vectors/add.json", "vectors/lower.json", "vectors/reset.json", "vectors/upper.json"]
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": files, "sources": ["sat_add_wrap.v"], "model": "netlist"}, saved="sat_add_wrap")
        self.assertEqual(response["status"], "completed")
        self.assertEqual(response["measurements"]["vectors_failed"]["value"], 1)
        self.assertEqual(rows["lower"]["status"], "fail")
        self.assertEqual(rows["lower"]["first_difference"], {"cycle": 0, "output": "y", "expected": -128, "got": 56})
        self.assertEqual((rows["lower"]["compared"], rows["lower"]["differences"]), (4, 2))
        self.assertIn("fail lower clause C2: cycle 0 y expected -128 got 56 (2 of 4 values differ)", response["report"])
        self.assertIn(("netlist", "sat_add_wrap.v"), [(f["role"], f["path"]) for f in response["input_files"]["files"]])

    def test_a_block_without_a_clock(self):
        bench = {"top": "mux", "clock": None, "inputs": [{"name": "sel", "width": 1}, {"name": "a", "width": 4}, {"name": "b", "width": 4}],
                 "outputs": [{"name": "y", "width": 4}], "sources": ["mux.v"]}
        response, rows = self.run_vectors({"bench": bench, "vectors": "mux_vectors"}, saved="mux")
        self.assertEqual(rows["sel"]["status"], "fail")
        self.assertEqual(rows["sel"]["first_difference"], {"cycle": 2, "output": "y", "expected": 6, "got": 5})
        with open(os.path.join(FIX, "saved", "mux", "simra_vector_tb.v")) as f:
            self.assertEqual(iv.testbench(iv.read_bench(bench)), f.read())

    def test_no_vector_is_not_a_pass(self):
        os.mkdir(os.path.join(self.root, "empty"))
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": "empty"})
        m = response["measurements"]
        self.assertEqual(m["vectors"]["value"], 0)
        self.assertEqual((m["vectors_failed"]["value"], m["vectors_failed"]["status"]), (None, "missing"))
        self.assertIn("no vector was given", m["vectors_failed"]["reason"])

    def test_a_model_that_does_not_compile(self):
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": ["vectors/add.json"]}, STUB_COMPILE="fail")
        self.assertEqual(response["status"], "failed")
        self.assertEqual(rows["add"]["status"], "not_run")
        self.assertIn("did not compile", rows["add"]["reason"])
        self.assertEqual(response["measurements"]["vectors_failed"]["value"], None)
        self.assertTrue(any("malformed statement" in d["message"] for d in response["diagnostics"]))

    def test_a_simulation_that_does_not_end_is_not_run(self):
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": ["vectors/add.json"]}, STUB_VVP="crash")
        self.assertEqual(rows["add"]["status"], "not_run")
        self.assertIn("vvp ended with exit code 3", rows["add"]["reason"])
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": ["vectors/add.json"]}, STUB_VVP="short")
        self.assertEqual(rows["add"]["status"], "not_run")
        self.assertIn("wrote 1 output words for 3 cycles", rows["add"]["reason"])
        self.assertEqual(response["measurements"]["vectors_failed"]["value"], None)

    def test_missing_bench_keeps_vector_rows_and_counts(self):
        response, rows = self.run_vectors({"bench": "absent.json", "vectors": ["vectors/add.json", "vectors/lower.json"]})
        self.assertEqual(response["status"], "failed")
        self.assertEqual(set(rows), {"add", "lower"})
        for row in rows.values():
            self.assertEqual(row["status"], "not_run")
            self.assertIn("absent.json", row["reason"])
            self.assertEqual(row["sha256"], iv.sha256(os.path.join(self.root, row["file"])))
            self.assertTrue(any(line.startswith("not run " + row["id"]) for line in response["report"]))
        values = {key: m["value"] for key, m in response["measurements"].items()}
        self.assertEqual(values, {"vectors": 2, "vectors_run": 0, "vectors_passed": 0, "vectors_not_run": 2, "vectors_failed": None})
        self.assertIn("did not run", response["measurements"]["vectors_failed"]["reason"])
        self.assertFalse(response["input_files"]["complete"])
        self.assertEqual(response["commands"], [])

    def test_missing_files(self):
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": ["vectors/add.json", "vectors/none.json"]})
        self.assertEqual(rows["none"]["status"], "not_run")
        self.assertFalse(response["input_files"]["complete"])
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": ["vectors/add.json"], "sources": ["gone.v"]})
        self.assertEqual(response["status"], "failed")
        self.assertIn("a file of the model is not there", rows["add"]["reason"])
        response, _ = self.run_vectors({"bench": "nobench.json", "vectors": "vectors"})
        self.assertEqual(response["status"], "failed")
        self.assertEqual(response["measurements"]["vectors_failed"]["value"], None)
        response, _ = self.run_vectors({"bench": "bench.json", "vectors": "vectors", "model": "model"})
        self.assertIn("input 'model'", response["diagnostics"][0]["message"])

    def test_a_stimulus_file_with_its_hash(self):
        stim = os.path.join(self.root, "stim.json")
        with open(stim, "w") as f:
            json.dump({"cycles": [{"a": 3, "b": 4}, {"a": -5}, {"b": 16}]}, f)
        with open(os.path.join(self.root, "vectors", "add.json")) as f:
            vector = json.load(f)
        vector["stimulus"] = {"file": "stim.json", "sha256": iv.sha256(stim)}
        with open(os.path.join(self.root, "byfile.json"), "w") as f:
            json.dump(vector, f)
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": ["byfile.json"]})
        self.assertEqual(rows["add"]["status"], "pass")
        self.assertIn(("stimulus", "stim.json"), [(f["role"], f["path"]) for f in response["input_files"]["files"]])
        # The stimulus file changed after the record: the vector does not run.
        with open(stim, "w") as f:
            json.dump({"cycles": [{"a": 3, "b": 4}, {"a": -5}, {"b": 17}]}, f)
        response, rows = self.run_vectors({"bench": "bench.json", "vectors": ["byfile.json"]})
        self.assertEqual(rows["add"]["status"], "not_run")
        self.assertIn("does not have the sha256", rows["add"]["reason"])


class Pieces(unittest.TestCase):
    def bench(self):
        with open(os.path.join(FIX, "bench.json")) as f:
            return iv.read_bench(json.load(f))

    def test_the_test_bench_is_the_one_that_icarus_compiled(self):
        with open(os.path.join(FIX, "saved", "sat_add", "simra_vector_tb.v")) as f:
            self.assertEqual(iv.testbench(self.bench()), f.read())

    def test_stimulus_words(self):
        bench = self.bench()
        # The word: rst_n (1 bit), a (8 bits), b (8 bits). An input keeps its value; the reset is released by default.
        self.assertEqual(iv.stimulus_words(bench, [{"a": 3, "b": 4}, {"a": -5}, {"rst_n": 0}]), [0x10304, 0x1FB04, 0x0FB04])
        with self.assertRaisesRegex(iv.VectorError, "outside the input domain.*a = 128"):
            iv.stimulus_words(bench, [{"a": 128}])
        with self.assertRaisesRegex(iv.VectorError, "outside the input domain.*b = -101"):
            iv.stimulus_words(bench, [{"b": -101}])
        with self.assertRaisesRegex(iv.VectorError, "c is not an input"):
            iv.stimulus_words(bench, [{"c": 1}])
        with self.assertRaisesRegex(iv.VectorError, "not an integer"):
            iv.stimulus_words(bench, [{"a": 1.5}])
        with self.assertRaisesRegex(iv.VectorError, "no cycle"):
            iv.stimulus_words(bench, [])
        short = dict(bench, max_cycles=2)
        with self.assertRaisesRegex(iv.VectorError, "3 cycles; the bench allows 2"):
            iv.stimulus_words(short, [{}, {}, {}])

    def test_expected_values(self):
        bench = self.bench()
        self.assertEqual(iv.expected_values(bench, [{"y": -1}, None, {"ovf": 1, "y": None}], 3), [{"y": -1}, {}, {"ovf": 1}])
        # +128 is not a value of a signed 8-bit output: it is not read as -128.
        with self.assertRaisesRegex(iv.VectorError, "y = 128; the output has the range -128 to 127"):
            iv.expected_values(bench, [{"y": 128}], 1)
        with self.assertRaisesRegex(iv.VectorError, "2 cycles; the stimulus has 1"):
            iv.expected_values(bench, [{"y": 1}, {"y": 1}], 1)
        with self.assertRaisesRegex(iv.VectorError, "names no value"):
            iv.expected_values(bench, [None, {}], 2)

    def test_unknown_bits_are_a_difference(self):
        bench = self.bench()
        self.assertEqual(iv.decode(bench, "xxxxxxxx0"), {"y": "x", "ovf": 0})
        status, got, compared, differences, first = iv.compare(bench, [{"y": 0, "ovf": 0}], ["xxxxxxxx0"])
        self.assertEqual((status, compared, differences, first), ("fail", 2, 1, {"cycle": 0, "output": "y", "expected": 0, "got": "x"}))

    def test_bench_errors(self):
        good = {"top": "t", "clock": "clk", "inputs": [{"name": "a", "width": 4}], "outputs": [{"name": "y", "width": 4}]}
        iv.read_bench(good)
        for change, message in (({"top": ""}, "needs top"), ({"inputs": []}, "needs inputs"), ({"outputs": [{"name": "a", "width": 4}]}, "more than once"),
                                ({"inputs": [{"name": "a", "width": 0}]}, "width"), ({"inputs": [{"name": "a", "width": 4, "domain": [0, 16]}]}, "domain"),
                                ({"clock": None, "reset": {"name": "r", "active": 0}}, "needs a clock"), ({"schema": "other/1"}, "schema")):
            with self.assertRaisesRegex(iv.BenchError, message):
                iv.read_bench(dict(good, **change))


if __name__ == "__main__":
    unittest.main()
