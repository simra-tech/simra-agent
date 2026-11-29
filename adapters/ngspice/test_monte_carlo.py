"""Tests of the monte_carlo and device_limits helpers (no ngspice needed)."""

import json
import os
import shutil
import tempfile
import unittest

import device_limits as dl
import monte_carlo as mc


class MonteCarloHelpers(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.dir)

    def write(self, name, text):
        path = os.path.join(self.dir, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write(text)
        return path

    def test_mismatch_libs(self):
        lib = self.write("corner.lib", ".LIB hbt_typ\n.ENDL hbt_typ\n.LIB hbt_typ_mismatch\n.ENDL\n.lib res_typ\n.endl\n")
        out, rows = mc.mismatch_libs([(lib, "hbt_typ"), (lib, "res_typ"), (lib, None)], "_mismatch")
        self.assertEqual(out[0], (lib, "hbt_typ_mismatch"))
        self.assertEqual(out[1], (lib, "res_typ"))
        self.assertEqual([r["mismatch"] for r in rows], ["hbt_typ_mismatch", None, None])

    def test_inline_deck_and_instance_param(self):
        self.write("cell.spice", ".subckt cell a b\nXQ1 a b 0 0 npn13G2\n+ Nx=2\nXR1 a b 0 rppd w=1u l=2u mm_ok=0\n.ends\n.end\n")
        outside = os.path.join(tempfile.mkdtemp(), "models.lib")
        with open(outside, "w") as f:
            f.write("* models\n")
        deck = self.write("tb/deck.spice", '* bench\n.include "../cell.spice"\n.include "{}"\nX1 a b cell\n.control\nXq should not change npn13G2\n.endc\n.end\n'.format(outside))
        lines = mc.inline_deck(deck, self.dir)
        text = "\n".join(lines)
        self.assertIn("* begin include cell.spice", text)
        self.assertIn("XQ1 a b 0 0 npn13G2 Nx=2", text)  # continuation joined
        self.assertNotIn("\n.end\n* end include", text)
        self.assertIn('.include "{}"'.format(os.path.realpath(outside)), text)
        out, counts = mc.add_instance_param(lines, ["npn13G2", "rppd"], "mm_ok=1")
        joined = "\n".join(out)
        self.assertIn("XQ1 a b 0 0 npn13G2 Nx=2 mm_ok=1", joined)
        self.assertIn("rppd w=1u l=2u mm_ok=0", joined)  # an explicit value is kept
        self.assertIn("Xq should not change npn13G2", joined)  # control block untouched
        self.assertEqual(counts, {"npn13g2": 1, "rppd": 1})
        shutil.rmtree(os.path.dirname(outside))

    def test_classify_and_statistics(self):
        self.assertEqual(mc.classify("Note: Starting dynamic gmin stepping\n", {"a": 1.0}, {"a": "V"}), ("ok", "fallback"))
        self.assertEqual(mc.classify("Error: Transient op failed\n", {"a": None}, {"a": "V"}), ("no_dc", "none"))
        self.assertEqual(mc.classify("", {"a": None}, {"a": "V"}), ("failed", "newton"))
        seeds = [{"seed": 1, "status": "ok", "dc": "newton", "values": {"a": 1.0}},
                 {"seed": 2, "status": "ok", "dc": "fallback", "values": {"a": 3.0}},
                 {"seed": 3, "status": "no_dc", "dc": "none", "values": {"a": None}}]
        m = mc.statistics(seeds, {"a": "V"})
        self.assertEqual(m["a.mean"]["value"], 2.0)
        self.assertAlmostEqual(m["a.sigma"]["value"], 2 ** 0.5)
        self.assertEqual(m["a.mean"]["status"], "failed")  # a seed has no value
        self.assertEqual((m["seeds_ok"]["value"], m["seeds_no_dc"]["value"], m["seeds_fallback"]["value"]), (2, 1, 1))

    def test_option_line(self):
        self.assertEqual(mc.option_line({"reltol": 1e-3, "itl1": 1000}), ".options itl1=1000 reltol=0.001")
        self.assertIsNone(mc.option_line({"reltol": "x"}))
        self.assertIsNone(mc.option_line({"bad name": 1}))


class MonteCarloRun(unittest.TestCase):
    """The whole operation with a stand-in for ngspice. It reads the seed from the top level, prints
    "gain_db = 52.<seed>" and, when the deck has a wrdata line, writes the file wave.txt with the seed, as a deck does
    that saves a waveform. With the comment "no value for seed 3" in the deck, seed 3 prints no value. With "seed 2 is
    aborted", seed 2 prints the line of ngspice for an aborted analysis and then a number, as a control block does that
    goes on after the analysis. With "seed 2 needs gmin stepping", seed 2 prints the note of a fallback that converges."""

    NGSPICE = """#!/bin/sh
seed=$(sed -n 's/^\\.options seed=\\([0-9]*\\).*/\\1/p' "$2")
deck=mc_deck.cir
[ -f "$deck" ] || deck=../../mc_deck.cir
if grep -q wrdata "$deck"; then echo "$seed 0.5" > wave.txt; fi
if grep -q "no value for seed $seed" "$deck"; then echo "Error: no value"; exit 0; fi
if grep -q "seed $seed is aborted" "$deck"; then echo "doAnalyses: Too many iterations without convergence"; echo "tran simulation(s) aborted"; fi
if grep -q "seed $seed needs gmin stepping" "$deck"; then echo "Note: Starting dynamic gmin stepping"; fi
echo "gain_db = 52.$seed"
"""

    def setUp(self):
        self.root = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.work = os.path.join(self.root, "work")
        os.mkdir(self.work)
        os.mkdir(os.path.join(self.root, "bin"))
        with open(os.path.join(self.root, "bin", "ngspice"), "w") as f:
            f.write(self.NGSPICE)
        os.chmod(os.path.join(self.root, "bin", "ngspice"), 0o755)
        with open(os.path.join(self.root, "corner.lib"), "w") as f:
            f.write(".lib tt\n.endl\n.lib tt_mismatch\n.endl\n")
        path = os.environ["PATH"]
        os.environ["PATH"] = os.path.join(self.root, "bin") + os.pathsep + path
        self.addCleanup(os.environ.__setitem__, "PATH", path)

    def run_mc(self, control):
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write("* bench\nX1 d g 0 0 nmos_x w=1u\n.control\n{}\n.endc\n.end\n".format(control))
        return mc.monte_carlo({"contract": "simra.adapter/0", "experiment": "t", "operation": "monte_carlo", "root": self.root,
                               "work_dir": self.work, "inputs": {
                                   "deck": "tb.spice", "libs": [{"path": "corner.lib", "section": "tt"}], "seeds": 3, "parallel": 1,
                                   "measurements": {"gain_db": "dB"},
                                   "mismatch": {"lib_suffix": "_mismatch", "instance_param": "mm_ok=1", "devices": ["nmos_x"]}}})

    def files(self):
        return sorted(os.path.relpath(os.path.join(d, n), self.root) for d, _, names in os.walk(self.work) for n in names)

    def test_each_seed_keeps_the_files_that_the_deck_writes(self):
        r = self.run_mc("wrdata wave.txt v(out)")
        self.assertEqual((r["status"], r["measurements"]["seeds_ok"]["value"]), ("completed", 3))
        # One waveform file per seed, each with the data of its own seed. The first seed is the run in work/.
        waves = {1: "work/wave.txt", 2: "work/seeds/2/wave.txt", 3: "work/seeds/3/wave.txt"}
        for seed, path in waves.items():
            with open(os.path.join(self.root, path)) as f:
                self.assertEqual(f.read(), "{} 0.5\n".format(seed))
        # Each file is in the outputs with its hash. The log and the top level of a seed with its values are removed.
        outputs = {o["path"]: o for o in r["outputs"]}
        for path in waves.values():
            self.assertEqual(outputs[path]["sha256"], mc.na.sha256(os.path.join(self.root, path)))
        self.assertEqual(self.files(), sorted(outputs))
        self.assertEqual([p for p in outputs if p.startswith("work/seeds/")], ["work/seeds/2/wave.txt", "work/seeds/3/wave.txt"])

    def test_a_deck_that_writes_no_file_keeps_no_seed_directory(self):
        # The control: the outputs of a run without files of the deck, as before.
        r = self.run_mc("* no file")
        self.assertEqual((r["status"], r["measurements"]["seeds_ok"]["value"]), ("completed", 3))
        self.assertEqual(self.files(), ["work/mc.json", "work/mc_deck.cir", "work/ngspice.log", "work/top.cir"])
        self.assertEqual(sorted(o["path"] for o in r["outputs"]), self.files())
        with open(os.path.join(self.work, "mc.json")) as f:
            self.assertEqual([s["values"]["gain_db"] for s in json.load(f)["seeds"]], [52.1, 52.2, 52.3])

    def test_a_run_that_does_not_start_keeps_the_requested_statistics(self):
        r = mc.monte_carlo({"contract": "simra.adapter/0", "root": self.root, "work_dir": self.work,
                            "inputs": {"deck": "nope.spice", "measurements": {"gain_db": "dB"}}})
        self.assertEqual(r["status"], "failed")
        self.assertEqual(sorted(r["measurements"]), ["gain_db.abs_max", "gain_db.max", "gain_db.mean", "gain_db.min", "gain_db.n", "gain_db.sigma"])
        self.assertEqual(r["measurements"]["gain_db.mean"], {"value": None, "unit": "dB", "status": "failed",
                                                             "reason": "the run did not start: deck not found: nope.spice"})
        self.assertEqual(r["measurements"]["gain_db.n"]["unit"], None)
        self.assertEqual(r["input_files"], {"files": [], "complete": False})
        # The control: the run that starts has the same names, with values.
        r = self.run_mc("* no file")
        self.assertEqual([k for k in sorted(r["measurements"]) if k.startswith("gain_db.")],
                         ["gain_db.abs_max", "gain_db.max", "gain_db.mean", "gain_db.min", "gain_db.n", "gain_db.sigma"])
        self.assertEqual(r["measurements"]["gain_db.mean"]["status"], "measured")

    def seed_table(self):
        with open(os.path.join(self.work, "mc.json")) as f:
            return [(s["seed"], s["status"], s["dc"], s["values"]["gain_db"]) for s in json.load(f)["seeds"]]

    def test_a_seed_with_an_aborted_analysis_has_no_value(self):
        # Seed 2 prints "gain_db = 52.2" after an aborted analysis: the number can be of an earlier analysis.
        r = self.run_mc("* seed 2 is aborted")
        self.assertEqual(self.seed_table(), [(1, "ok", "newton", 52.1), (2, "no_dc", "none", None), (3, "ok", "newton", 52.3)])
        self.assertEqual([r["measurements"][k]["value"] for k in ("seeds_ok", "seeds_no_dc", "seeds_failed")], [2, 1, 0])
        # The statistics are over the two ok seeds and are "failed": a seed has no value.
        self.assertEqual((r["measurements"]["gain_db.mean"]["status"], r["measurements"]["gain_db.n"]["value"]), ("failed", 2))
        self.assertAlmostEqual(r["measurements"]["gain_db.mean"]["value"], 52.2)
        self.assertIn("work/seeds/2/ngspice.log", [o["path"] for o in r["outputs"]])

    def test_the_first_seed_with_an_aborted_analysis_has_no_value(self):
        # The first seed is the run in work/. The other seeds have their values, so the run is completed, with a warning.
        r = self.run_mc("* seed 1 is aborted")
        self.assertEqual(self.seed_table(), [(1, "no_dc", "none", None), (2, "ok", "newton", 52.2), (3, "ok", "newton", 52.3)])
        self.assertEqual((r["status"], r["measurements"]["gain_db.mean"]["status"]), ("completed", "failed"))
        aborted = [d for d in r["diagnostics"] if "aborted an analysis" in d["message"]]
        self.assertEqual([(d["severity"], d["source"]) for d in aborted], [("warning", "work/ngspice.log:2")])
        self.assertIn("seed 1", aborted[0]["message"])
        self.assertNotIn("The run is failed", aborted[0]["message"])

    def test_a_seed_with_a_fallback_that_converges_keeps_its_value(self):
        # The control: gmin stepping that finds the point is not an aborted analysis. The seed is ok, and it is counted.
        r = self.run_mc("* seed 2 needs gmin stepping")
        self.assertEqual(self.seed_table(), [(1, "ok", "newton", 52.1), (2, "ok", "fallback", 52.2), (3, "ok", "newton", 52.3)])
        self.assertEqual((r["status"], r["measurements"]["gain_db.mean"]["status"], r["measurements"]["seeds_fallback"]["value"]),
                         ("completed", "measured", 1))

    def test_an_input_of_the_wrong_type_is_a_failed_run(self):
        ok = {"deck": "tb.spice", "libs": [{"path": "corner.lib", "section": "tt"}], "seeds": 3, "parallel": 1, "measurements": {"gain_db": "dB"},
              "mismatch": {"lib_suffix": "_mismatch", "instance_param": "mm_ok=1", "devices": ["nmos_x"]}}
        self.run_mc("* no file")  # writes the deck; its work directory is used again below
        cases = (({"parallel": "two"}, "input 'parallel' must be an integer"),
                 ({"parallel": [2]}, "input 'parallel' must be an integer"),
                 ({"options": 7}, "input 'options' must be {name: finite number}"),
                 ({"options": [["reltol", 1e-4]]}, "input 'options' must be {name: finite number}"),
                 ({"measurements": {"gain_db": 7}}, "input 'measurements' must be an object"),
                 ({"mismatch": dict(ok["mismatch"], devices=["nmos_x", 7])}, "devices (list of strings)"),
                 ({"mismatch": dict(ok["mismatch"], devices="nmos_x")}, "devices (list of strings)"))
        for change, message in cases:
            with self.subTest(change=change):
                r = mc.monte_carlo({"contract": "simra.adapter/0", "root": self.root, "work_dir": self.work, "inputs": dict(ok, **change)})
                self.assertEqual(r["status"], "failed")
                self.assertIn(message, r["diagnostics"][0]["message"])
                # No seed ran, and the requested statistics are in the response without a value.
                self.assertEqual(r["measurements"]["gain_db.mean"]["value"], None)
        # The control: the inputs of the right types, with options and parallel, give the three seeds.
        r = mc.monte_carlo({"contract": "simra.adapter/0", "root": self.root, "work_dir": self.work,
                            "inputs": dict(ok, parallel=2, options={"reltol": 1e-4})})
        self.assertEqual((r["status"], r["measurements"]["seeds_ok"]["value"]), ("completed", 3))

    def test_a_seed_without_a_value_keeps_its_log(self):
        r = self.run_mc("* no value for seed 3")
        self.assertEqual([r["measurements"][k]["value"] for k in ("seeds_ok", "seeds_failed")], [2, 1])
        kept = ["work/seeds/3/ngspice.log", "work/seeds/3/top.cir"]
        self.assertEqual([p for p in self.files() if p.startswith("work/seeds/")], kept)
        self.assertEqual([o["path"] for o in r["outputs"] if o["path"].startswith("work/seeds/")], kept)
        self.assertTrue(any("work/seeds/<seed>/ngspice.log" in d["message"] for d in r["diagnostics"]))


LISTING = """   111 : q.xdut.xq1.qnpn13g2 c b 0 xdut.xq1.s1 xdut.xq1.t xdut.xq1:npn13g2_nx_vbic dtemp=0 m=1 area=1
   113 : r.xdut.xq1.rsub xdut.xq1.s1 0 r=500
   450 : n.xm1.nsg13_lv_nmos vcc g 0 0 xm1:sg13g2_lv_nmos_psp w=2e-06 l=1.3e-07 nf=2
   451 : n.xm2.nsg13_hv_pmos vcc g 0 0 xm2:sg13g2_hv_pmos_psp w=2e-06
"""
CLASSES = {"hbt": {"kind": "hbt", "letter": "q", "models": "^npn13g2[lv]?_nx_vbic$"},
           "mos_lv": {"kind": "mos", "letter": "n", "models": "^sg13g2_lv_[np]mos_psp"}}


class DeviceLimitHelpers(unittest.TestCase):
    def test_listing_and_nx(self):
        devs = dl.listing_devices(LISTING.splitlines(), CLASSES)
        self.assertEqual([(d["device"], d["class"], d["model"]) for d in devs],
                         [("q.xdut.xq1.qnpn13g2", "hbt", "npn13g2_nx_vbic"), ("n.xm1.nsg13_lv_nmos", "mos_lv", "sg13g2_lv_nmos_psp")])
        nx = dl.nx_map(["XDUT a b cell", ".subckt cell c b", "XQ1 c b 0 0 npn13G2 Nx=2", "XQ2 c b 0 0 npn13G2 Nx={n}", ".ends"], {"npn13g2"})
        self.assertEqual(nx, {"xdut.xq1": 2, "xdut.xq2": None})
        self.assertEqual(dl.device_path("q.xdut.xq1.qnpn13g2"), "xdut.xq1")

    def test_derived_and_peak(self):
        d = dl.derived("hbt", {"vbe": 0.8, "vbc": -0.6, "ic": 2e-3, "ib": -1e-7}, 2)
        self.assertAlmostEqual(d["vce"], 1.4)
        self.assertAlmostEqual(d["vcb"], 0.6)
        self.assertAlmostEqual(d["ic_per_emitter"], 1e-3)
        self.assertIsNone(dl.derived("hbt", {"vbe": 0.8, "vbc": -0.6, "ic": 2e-3}, None)["ic_per_emitter"])
        m = dl.derived("mos", {"vgs": -0.9, "vds": -1.1, "ids": -4e-4, "nf": 2}, None)
        self.assertEqual((m["vgs"], m["vds"], m["id_per_finger"]), (0.9, 1.1, 2e-4))
        p = dl.peak_values("hbt", {"vbe": [0.7, 0.9], "vbc": [-0.8, -0.2]})
        self.assertEqual(p["vce"], [0.7 - (-0.2), 0.9 - (-0.8)])
        self.assertEqual(dl.peak_values("mos", {"vds": [-1.2, 0.1]})["vds"], [0.0, 1.2])

    def test_check_limits(self):
        devs = [{"device": "a", "class": "hbt", "model": "npn13g2_nx_vbic", "dc": {"vce": 1.2, "ic_per_emitter": None}},
                {"device": "b", "class": "hbt", "model": "npn13g2_nx_vbic", "dc": {"vce": 1.7, "ic_per_emitter": 1e-3}}]
        lims = [{"id": "vce", "class": "hbt", "quantity": "vce", "op": "<=", "limit": 1.6, "source": "s"},
                {"id": "ic", "class": "hbt", "quantity": "ic_per_emitter", "op": "<=", "limit": 3.5e-3, "source": "s"},
                {"id": "mos", "class": "mos_lv", "quantity": "vds", "op": "<=", "limit": 1.6, "source": "s"},
                {"id": "vmin", "class": "hbt", "quantity": "vce", "op": ">=", "limit": 1.3, "assumption": "a"}]
        rows = {r["id"]: r for r in dl.check_limits(lims, devs, "dc")}
        self.assertEqual((rows["vce"]["status"], rows["vce"]["device"], rows["vce"]["value"]), ("fail", "b", 1.7))
        self.assertEqual(rows["ic"]["status"], "not_measured")
        self.assertIn("no value for ic_per_emitter of 1 devices (a)", rows["ic"]["reason"])
        # The worst device can be the one without a value: the row and the measurement have no value.
        self.assertEqual((rows["ic"]["value"], rows["ic"]["device"]), (None, None))
        self.assertEqual(dl.limit_measurement(rows["ic"]), {"value": None, "unit": "A", "status": "failed", "reason": rows["ic"]["reason"]})
        self.assertEqual(dl.limit_measurement(rows["vce"]), {"value": 1.7, "unit": "V", "status": "measured"})
        self.assertEqual(dl.limit_measurement(rows["mos"])["status"], "missing")
        # A device with a value outside the limit fails the row; the worst value over all devices is still not known.
        low = dl.check_limits([dict(lims[1], limit=5e-4)], devs, "dc")[0]
        self.assertEqual((low["status"], low["value"], low["device"]), ("fail", 1e-3, "b"))
        self.assertEqual((dl.limit_measurement(low)["status"], dl.limit_measurement(low)["value"]), ("failed", None))
        self.assertEqual(rows["mos"]["status"], "not_applicable")
        self.assertEqual((rows["vmin"]["status"], rows["vmin"]["device"]), ("fail", "a"))
        self.assertIsNone(dl.check_limit_entries(lims, {"hbt": {"kind": "hbt"}, "mos_lv": {"kind": "mos"}}))
        self.assertIn("a source or an assumption", dl.check_limit_entries([{"id": "x", "class": "hbt", "quantity": "vce", "op": "<=", "limit": 1}], {"hbt": {"kind": "hbt"}}))
        self.assertIn("quantity must be", dl.check_limit_entries([{"id": "x", "class": "hbt", "quantity": "vds", "op": "<=", "limit": 1, "source": "s"}], {"hbt": {"kind": "hbt"}}))


if __name__ == "__main__":
    unittest.main()
