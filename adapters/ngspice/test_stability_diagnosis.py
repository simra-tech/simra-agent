"""Tests of the stability_diagnosis operation. The mu and netlist parts need no simulator; the node impedance run
needs ngspice (no PDK: the circuit has ideal elements only)."""

import hashlib
import json
import math
import os
import shutil
import tempfile
import unittest
from unittest import mock

import ngspice_adapter as na
import stability_diagnosis as sd

DECK = """* two-port bench: a tank (1 nH, 1 pF: 5.03 GHz) with a -100 ohm resistor at the input node
.param ltank=1n
Ltank in 0 {ltank}
Ctank in 0 1p
Rneg in 0 -100
Rser in out 20
Rload out 0 200
V1 in 0 dc 0 ac 1 portnum 1 z0 50
V2 out 0 dc 0 ac 0 portnum 2 z0 50
.control
sp lin 11 4.5g 5.5g
.endc
.end
"""


TANK = """* tank bench: 1 nH and one capacitor at node a
V1 p1 0 dc 0 ac 1 portnum 1 z0 50
V2 p2 0 dc 0 ac 0 portnum 2 z0 50
R1 p1 a 200
R2 a p2 200
L1 a 0 1n
{cap}
"""
# A technology pack that is not in the repository: the adapter cannot know its device or its parameter names.
DEMO_PACK = {"schema": "simra.technology/0", "name": "demo", "pdks": ["demo1"],
             "ngspice": {"size_unit_m": 1e-06, "capacitors": {"demo1": {"plate_cap": {
                 "density_f_per_m2": 0.001, "params": {"wid": {"role": "width", "size": True}, "len": {"role": "length", "size": True}},
                 "source": "a test fixture"}}}}}
# Its model library: 1 fF/um2, sizes in micrometres.
DEMO_LIB = ".lib tt\n.subckt plate_cap a b wid=1 len=1\nc1 a b {1e-15*wid*len}\n.ends plate_cap\n.endl tt\n"


def demo_technology_dir(case):
    base = tempfile.mkdtemp()
    case.addCleanup(shutil.rmtree, base)
    os.mkdir(os.path.join(base, "demo"))
    with open(os.path.join(base, "demo", "technology.json"), "w") as fh:
        json.dump(DEMO_PACK, fh)
    return base


def s2p(points):
    """A version 1 RI 2-port file: [(f, s11, s21, s12, s22)]."""
    rows = ["# Hz S RI R 50"]
    for f, *s in points:
        rows.append(" ".join([repr(f)] + ["{} {}".format(x.real, x.imag) for x in s]))
    return "\n".join(rows) + "\n"


class Unit(unittest.TestCase):
    def test_mu_and_touchstone(self):
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root)
        path = os.path.join(root, "a.s2p")
        with open(path, "w") as fh:
            fh.write(s2p([(4e9, 0.2, 0.5, 0.01, 0.2), (5e9, 1.3 + 0j, 0.5, 0.01, 0.2), (6e9, 0.2, 0.5, 0.01, 0.2)]))
        f, s, z0 = sd.read_touchstone(path)
        self.assertEqual(z0, 50.0)
        self.assertAlmostEqual(s[1][1][0].real, 0.5)  # S21 of version 1 order
        m = sd.mu_summary(f, s, z0, [0, 1e12])
        self.assertEqual(m["f_hz"], 5e9)
        self.assertLess(m["mu"], 1)
        self.assertEqual(m["bands_below_1_hz"], [[5e9, 5e9]])
        self.assertLess(m["zin_ohm"][0], 0)

    def file(self, name, text):
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root)
        with open(os.path.join(root, name), "w") as fh:
            fh.write(text)
        return os.path.join(root, name)

    def test_touchstone_option_line_and_refusals(self):
        """The reader takes the option line as the Touchstone specification gives it and refuses what the mu formula
        cannot use. Before: Y data went into the S formula, a line without a unit was read in Hz (the default is GHz),
        a 3-port was cut into 2-port rows, and a version 2 file ended the adapter without a response."""
        row = "1 0.1 0 0.2 0 0.2 0 0.1 0\n"
        # Control: the unit, S, RI and R are given. mu = (1 - 0.1^2) / (|0.1 + 0.03 x 0.1| + 0.04) = 6.923
        f, s, z0 = sd.read_touchstone(self.file("c.s2p", "# GHz S RI R 75\n" + row))
        self.assertEqual((f, z0), ([1e9], 75.0))
        self.assertAlmostEqual(sd.mu(s[0]), 0.99 / 0.143, places=9)
        # No unit word: the default is GHz. The words can be in any order and in lower case.
        self.assertEqual(sd.read_touchstone(self.file("d.s2p", "# S RI R 75\n" + row))[0], [1e9])
        self.assertEqual(sd.read_touchstone(self.file("o.s2p", "# r 75 ri s mhz\n" + row))[::2], ([1e6], 75.0))
        # An empty option line: GHz, S, MA (magnitude and angle in degrees), R 50.
        f, s, z0 = sd.read_touchstone(self.file("e.s2p", "#\n1 0.5 90 0.2 0 0.1 180 0.3 0\n"))
        self.assertEqual((f, z0), ([1e9], 50.0))
        self.assertAlmostEqual(s[0][0][0].imag, 0.5)
        self.assertAlmostEqual(s[0][0][1].real, -0.1)  # S12 is the third pair
        f, s, _ = sd.read_touchstone(self.file("b.s2p", "# kHz S DB R 50\n5 -20 0 -6 0 -40 0 -20 0\n"))
        self.assertEqual(f, [5e3])
        self.assertAlmostEqual(s[0][0][0].real, 0.1)
        # Noise data after the network data (5 numbers per line, the frequency starts again) is valid and not used.
        noise = "# GHz S RI R 50\n" + row + row.replace("1 ", "2 ", 1) + "1 1.5 0.3 0 0.12\n2 1.8 0.3 10 0.2\n"
        self.assertEqual(sd.read_touchstone(self.file("n.s2p", noise))[0], [1e9, 2e9])
        refused = [
            ("y.s2p", "# GHz Y RI R 75\n" + row, "Y-parameters"),
            ("z.s2p", "# GHz Z RI R 75\n" + row, "Z-parameters"),
            ("t.s3p", "# GHz S RI R 50\n1" + " 0.2 0" * 9 + "\n", "3 ports"),
            ("x.ts", "# GHz S RI R 50\n" + row, "port count"),
            ("v.s2p", "[Version] 2.0\n# Hz S RI R 50\n[Number of Ports] 2\n[Two-Port Data Order] 21_12\n"
                      "[Number of Frequencies] 1\n[Reference] 50 75\n[Network Data]\n1e9 .1 0 .2 0 .2 0 .1 0\n[End]\n", "version 2"),
            ("r.s2p", "# GHz S RI R 50\n" + row + row, "not above"),          # the frequency repeats: not noise data
            ("s.s2p", "# GHz S RI R 50\n1 0.1 0 0.2 0 0.2 0\n", "9 numbers"),
            ("q.s2p", "# GHz S RI R 50\n1 0.1 0 nan 0 0.2 0 0.1 0\n", "not finite"),
            ("w.s2p", "# GHz S RI R 50 Q\n" + row, "unknown word Q"),
            ("u.s2p", "# GHz S RI R 50\n1 0.1 0 0.2 0 0.2 0 0.1 zero\n", "not a number"),
        ]
        for name, text, reason in refused:
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, reason):
                sd.read_touchstone(self.file(name, text))

    def test_refused_touchstone_is_a_failed_response(self):
        """The operation answers a file that it refuses with a failed response and failed measurements; no deck is
        written and no simulator is needed."""
        cases = [("y.s2p", "# GHz Y RI R 75\n1 0.1 0 0.2 0 0.2 0 0.1 0\n", "Y-parameters"),
                 ("t.s3p", "# GHz S RI R 50\n1 .1 0 .2 0 .2 0 .1 0 2 0 .2 0 .2 0 .2 0 .1 0\n", "3 ports")]
        for name, text, reason in cases:
            with self.subTest(name=name):
                root = os.path.dirname(self.file("bench.spice", DECK))
                os.mkdir(os.path.join(root, "work"))
                with open(os.path.join(root, name), "w") as fh:
                    fh.write(text)
                with mock.patch.dict(os.environ):
                    os.environ.pop("PDK", None)  # no technology pack: the bench has ideal elements only
                    resp = sd.stability_diagnosis({"contract": na.CONTRACT, "root": root, "work_dir": os.path.join(root, "work"),
                                                   "experiment": "t", "operation": "stability_diagnosis",
                                                   "inputs": {"deck": "bench.spice", "touchstone": name, "band_hz": [1e9, 1e9]}})
                self.assertEqual(resp["status"], "failed")
                self.assertIn(reason, resp["diagnostics"][0]["message"])
                self.assertEqual(sorted(resp["measurements"]), sorted(n for n, _ in sd.MEASUREMENTS))
                for m in resp["measurements"].values():
                    self.assertEqual((m["value"], m["status"]), (None, "failed"))
                self.assertEqual(os.listdir(os.path.join(root, "work")), [])
                # The record names the files that the refusal comes from, with their hashes.
                self.assertIsNotNone(resp["input_files"])
                files = {f["role"]: f for f in resp["input_files"]["files"]}
                self.assertEqual((sorted(files), resp["input_files"]["complete"]), (["deck", "touchstone"], True))
                self.assertEqual((files["touchstone"]["path"], files["touchstone"]["sha256"], files["touchstone"]["bytes"]),
                                 (name, hashlib.sha256(text.encode()).hexdigest(), len(text)))
                self.assertEqual(files["deck"]["sha256"], hashlib.sha256(DECK.encode()).hexdigest())

    def pairs(self, cap_line, caps, c_expected):
        """The pairs of the tank with this capacitor line at the resonance of 1 nH and c_expected."""
        lines = TANK.format(cap=cap_line).splitlines()
        elements, counted = sd.walk(lines, sd.subckt_table(lines))
        self.assertIn("a", counted)
        fmu = 1 / (2 * math.pi * math.sqrt(1e-9 * c_expected))
        return sd.element_pairs(["a"], elements, {}, caps, fmu)

    def test_capacitor_devices_come_from_the_technology_pack(self):
        """The MIM devices, their parameter names and their density are facts of the pack for $PDK, on two PDK
        families. Before, the adapter had the names cap_cmim and cap_rfcmim and 1.5 fF/um2, so the MIM of SKY130 that
        its pack names gave no pair."""
        cases = [("sky130A", "Xcap a 0 sky130_fd_pr__cap_mim_m3_1 w=10 l=10", 200e-15),      # 2 fF/um2, sizes in um
                 ("sky130A", "Xcap a 0 sky130_fd_pr__cap_mim_m3_2 w=5 l=10 m=2", 200e-15),
                 ("ihp-sg13g2", "Xcap a 0 cap_cmim w=10u l=10u", 150e-15),                   # 1.5 fF/um2, sizes in m
                 ("ihp-sg13g2", "Xcap a 0 0 cap_rfcmim w=10u l=10u m=2", 300e-15)]
        with mock.patch.dict(os.environ):
            os.environ.pop("SIMRA_TECHNOLOGY_DIR", None)  # the packs of the repository
            for pdk, line, c in cases:
                with self.subTest(pdk=pdk, line=line):
                    path, facts = sd.capacitor_facts(None, pdk)
                    self.assertEqual((facts["status"], facts["pdk"]), ("read", pdk))
                    self.assertTrue(os.path.isfile(path))
                    _, pairs, unpaired = self.pairs(line, facts["devices"], c)
                    self.assertEqual((len(pairs), unpaired), (1, []))
                    self.assertAlmostEqual(pairs[0]["c_f"] / c, 1, places=9)
                    self.assertAlmostEqual(pairs[0]["f_res_hz"] * 2 * math.pi * math.sqrt(1e-9 * c), 1, places=9)
                    self.assertIn("estimate", pairs[0]["c_from"])
            # A device name of one PDK is not a capacitor in a run on another PDK: the name is not in the adapter.
            _, sky = sd.capacitor_facts(None, "sky130A")
            _, pairs, unpaired = self.pairs("Xcap a 0 cap_cmim w=10u l=10u", sky["devices"], 150e-15)
            self.assertEqual((pairs, unpaired), ([], ["xcap cap_cmim l=10u w=10u"]))
            # The pack is also found by its name or by a PDK name as the input technology.
            self.assertEqual(sd.capacitor_facts("sky130A", None)[1]["status"], "read")
            self.assertEqual(sd.capacitor_facts("ihp-sg13", "ihp-sg13g2")[1]["status"], "read")
            # No facts: no PDK, a PDK without a pack, a PDK without capacitor facts in its pack.
            for technology, pdk, reason in ((None, None, "PDK is not set"), (None, "nopdk", "no technology pack"),
                                            (None, "ihp-sg13cmos5l", "no ngspice.capacitors for PDK"), ("ihp-sg13", None, "no ngspice.capacitors for PDK")):
                _, facts = sd.capacitor_facts(technology, pdk)
                self.assertEqual((facts["status"], facts["devices"]), ("not run", {}), (technology, pdk))
                self.assertIn(reason, facts["reason"])
        # Control: an ideal capacitor is paired without a pack, from its value; a device without facts is listed.
        _, pairs, unpaired = self.pairs("Ctank a 0 200f", {}, 200e-15)
        self.assertEqual((len(pairs), pairs[0]["c_from"], unpaired), (1, "value", []))
        _, pairs, unpaired = self.pairs("Xcap a 0 sky130_fd_pr__cap_mim_m3_1 w=10 l=10", {}, 200e-15)
        self.assertEqual((pairs, unpaired), ([], ["xcap sky130_fd_pr__cap_mim_m3_1 l=10 w=10"]))

    def test_a_pack_outside_the_repository_gives_its_capacitor(self):
        with mock.patch.dict(os.environ, {"SIMRA_TECHNOLOGY_DIR": demo_technology_dir(self)}):
            path, facts = sd.capacitor_facts(None, "demo1")
            self.assertEqual(facts["devices"], {"plate_cap": {"density_f_per_m2": 0.001, "width": "wid", "length": "len", "unit_m": [1e-06, 1e-06]}})
            _, pairs, _ = self.pairs("Xc a 0 plate_cap wid=20 len=10 m=3", facts["devices"], 600e-15)
            self.assertAlmostEqual(pairs[0]["c_f"] / 600e-15, 1, places=9)
            # An input technology that no pack has refuses the run before the simulator starts.
            root = os.path.dirname(self.file("bench.spice", TANK.format(cap="Ctank a 0 200f")))
            os.mkdir(os.path.join(root, "work"))
            with open(os.path.join(root, "t.s2p"), "w") as fh:
                fh.write(s2p([(1e10, 0.2, 0.5, 0.01, 0.2)]))
            resp = sd.stability_diagnosis({"contract": na.CONTRACT, "root": root, "work_dir": os.path.join(root, "work"), "experiment": "t",
                                           "inputs": {"deck": "bench.spice", "touchstone": "t.s2p", "technology": "nopack"}})
            self.assertEqual(resp["status"], "failed")
            self.assertIn("no technology pack 'nopack'", resp["diagnostics"][0]["message"])

    def test_walk_counts_device_blocks_not_line_models(self):
        lines = ["* bench", ".subckt amp a b", "xq a b 0 0 npn13g2 nx=2", "xl a b line len=1u", ".ends",
                 ".subckt line p q", "l1 p m 1p", "c1 m 0 1f", "r1 m q 1", ".ends",
                 "xa n1 n2 amp", ".control", "let x = 1", ".endc"]
        subs = sd.subckt_table(lines)
        elements, counted = sd.walk(lines, subs)
        self.assertEqual(sorted(counted), ["n1", "n2"])
        names = {e["name"]: e for e in elements}
        self.assertEqual(names["xa.xq"]["device"], "npn13g2")
        self.assertFalse(names["xa.xl.l1"]["design"])
        self.assertEqual(names["xa.xl.l1"]["nodes"], ["n1", "xa.xl.m"])

    def test_port_lines(self):
        out, n = sd.port_lines(["V1 in 0 dc 0.5 ac 1 portnum 1 z0 75", "R1 in 0 1k"])
        self.assertEqual(n, 1)
        self.assertEqual(out[:2], ["V1 in simra_port_v1 dc 0.5", "RV1_z0 simra_port_v1 0 75.0 noisy=0"])


@unittest.skipUnless(shutil.which("ngspice"), "ngspice is not installed")
class WithNgspice(unittest.TestCase):
    def test_negative_resistance_and_lc_pair(self):
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root)
        os.mkdir(os.path.join(root, "work"))
        with open(os.path.join(root, "bench.spice"), "w") as fh:
            fh.write(DECK)
        with open(os.path.join(root, "t.s2p"), "w") as fh:
            fh.write(s2p([(4.5e9, 0.2, 0.5, 0.01, 0.2), (5e9, 1.4 + 0j, 0.5, 0.01, 0.2), (5.5e9, 0.2, 0.5, 0.01, 0.2)]))
        request = {"contract": na.CONTRACT, "root": root, "work_dir": os.path.join(root, "work"), "experiment": "t",
                   "operation": "stability_diagnosis", "response_path": os.path.join(root, "response.json"),
                   "inputs": {"deck": "bench.spice", "touchstone": "t.s2p", "window": 0.1, "points": 21}}
        resp = sd.stability_diagnosis(request)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        with open(os.path.join(root, "work", "stability.json")) as fh:
            out = json.load(fh)
        self.assertEqual(out["mu"]["f_hz"], 5e9)
        self.assertEqual(out["ports"], 2)
        node = {r["node"]: r for r in out["nodes"]}["in"]
        self.assertAlmostEqual(node["resonance_hz"] / 5.03e9, 1, delta=0.02)
        self.assertEqual(out["element_pairs"][0]["l"], "ltank {ltank}")
        self.assertAlmostEqual(out["element_pairs"][0]["f_res_hz"] / 5.033e9, 1, delta=0.01)
        self.assertIn("in", out["resonant_nodes"] + out["negative_resistance_nodes"])
        self.assertIn("mu min", resp["diagnostics"][-1]["message"])
        self.assertEqual(out["element_pairs"][0]["c_from"], "value")

    def test_input_files_list_what_the_run_read(self):
        """A completed diagnosis names the deck, its include file, the Touchstone file, the technology pack and the
        model library, each with the hash of the file. Before, input_files was null."""
        packs = demo_technology_dir(self)
        bench = TANK.format(cap="Xc a 0 plate_cap wid=20 len=10 m=3") + '.include "load.inc"\n.end\n'
        resp, out, _ = self.run_tank(None, {"SIMRA_TECHNOLOGY_DIR": packs, "PDK": "demo1"}, bench=bench, extra={"load.inc": "Rload p2 0 1k\n"})
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertIsNotNone(resp["input_files"])
        self.assertTrue(resp["input_files"]["complete"])
        files = {f["role"]: f for f in resp["input_files"]["files"]}
        self.assertEqual(sorted(files), ["deck", "include", "model", "technology", "touchstone"])
        self.assertEqual([files[r]["path"] for r in ("deck", "include", "model", "touchstone")], ["bench.spice", "load.inc", "demo.lib", "t.s2p"])
        self.assertEqual(os.path.realpath(files["technology"]["path"]), os.path.realpath(os.path.join(packs, "demo", "technology.json")))
        self.assertEqual(files["deck"]["sha256"], hashlib.sha256(bench.encode()).hexdigest())
        self.assertEqual(files["model"]["sha256"], hashlib.sha256(DEMO_LIB.encode()).hexdigest())
        with open(os.path.join(packs, "demo", "technology.json"), "rb") as fh:
            self.assertEqual(files["technology"]["sha256"], hashlib.sha256(fh.read()).hexdigest())
        self.assertIn("rload 1k", " ".join(" ".join(s["elements"]) for s in out["suspects"]))  # the include file is in the circuit
        # Control: a run without a pack and without a library lists the deck and the Touchstone file, and is complete.
        resp, _, _ = self.run_tank("Ctank a 0 600f", {"SIMRA_TECHNOLOGY_DIR": packs}, libs=[])
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertEqual(sorted(f["role"] for f in resp["input_files"]["files"]), ["deck", "touchstone"])
        self.assertTrue(resp["input_files"]["complete"])
        # An include file that is not there: the list is not complete, and a warning names the file.
        resp, _, _ = self.run_tank(None, {"SIMRA_TECHNOLOGY_DIR": packs}, libs=[], bench=TANK.format(cap="Ctank a 0 600f") + '.include "gone.inc"\n.end\n')
        self.assertFalse(resp["input_files"]["complete"])
        self.assertTrue(any("not hashed, file not found: gone.inc" in d["message"] for d in resp["diagnostics"]), resp["diagnostics"])

    def run_tank(self, cap_line, env, bench=None, extra=None, libs=None):
        """The diagnosis of the tank bench with a PDK capacitor of the demo library, at the resonance of 600 fF."""
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root)
        os.mkdir(os.path.join(root, "work"))
        texts = dict({"bench.spice": bench or TANK.format(cap=cap_line or "") + ".end\n", "demo.lib": DEMO_LIB}, **(extra or {}))
        for name, text in texts.items():
            with open(os.path.join(root, name), "w") as fh:
                fh.write(text)
        f0 = 1 / (2 * math.pi * math.sqrt(1e-9 * 600e-15))
        with open(os.path.join(root, "t.s2p"), "w") as fh:
            fh.write(s2p([(0.98 * f0, 0.8, 0.2, 0.2, 0.8), (f0, 0.8, 0.19, 0.19, 0.8), (1.02 * f0, 0.8, 0.2, 0.2, 0.8)]))
        request = {"contract": na.CONTRACT, "root": root, "work_dir": os.path.join(root, "work"), "experiment": "t",
                   "operation": "stability_diagnosis", "response_path": os.path.join(root, "response.json"),
                   "inputs": {"deck": "bench.spice", "libs": [{"path": "demo.lib", "section": "tt"}] if libs is None else libs,
                              "touchstone": "t.s2p", "window": 0.3}}
        # The run has its own environment: no .spiceinit of the machine (it can name model files of a PDK).
        with mock.patch.dict(os.environ, dict(env, SPICE_USERINIT_DIR=root, HOME=root)):
            if "PDK" not in env:
                os.environ.pop("PDK", None)
            resp = sd.stability_diagnosis(request)
        path = os.path.join(root, "work", "stability.json")
        if not os.path.isfile(path):
            return resp, None, f0
        with open(path) as fh:
            return resp, json.load(fh), f0

    def test_pdk_capacitor_of_the_pack_is_paired(self):
        """End to end with a pack and a model library that are not in the repository: 20 x 10 um, m=3 at 1 fF/um2 is
        600 fF. The pair comes from the facts of the pack; without a pack the device is listed and a warning says so."""
        packs = demo_technology_dir(self)
        resp, out, f0 = self.run_tank("Xc a 0 plate_cap wid=20 len=10 m=3", {"SIMRA_TECHNOLOGY_DIR": packs, "PDK": "demo1"})
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertEqual(resp["measurements"]["element_pairs"]["value"], 1)
        pair = out["element_pairs"][0]
        self.assertEqual((pair["node"], pair["l"], pair["c"]), ("a", "l1 1n", "xc plate_cap len=10 m=3 wid=20"))
        self.assertAlmostEqual(pair["c_f"] / 600e-15, 1, places=9)
        self.assertAlmostEqual(pair["f_res_hz"] / f0, 1, places=9)
        self.assertIn("estimate", pair["c_from"])
        self.assertEqual((out["capacitors"]["status"], out["capacitors"]["technology"], out["capacitors"]["devices"]), ("read", "demo", ["plate_cap"]))
        self.assertAlmostEqual({r["node"]: r for r in out["nodes"]}["a"]["resonance_hz"] / f0, 1, delta=0.02)  # the simulator agrees
        self.assertEqual(resp["tool"]["technology"], "demo")
        # Without a pack for the PDK the same run pairs nothing, and says why.
        resp, out, _ = self.run_tank("Xc a 0 plate_cap wid=20 len=10 m=3", {"SIMRA_TECHNOLOGY_DIR": packs})
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertEqual((resp["measurements"]["element_pairs"]["value"], out["capacitors"]["status"]), (0, "not run"))
        warning = [d["message"] for d in resp["diagnostics"] if d["severity"] == "warning"]
        self.assertTrue(any("xc plate_cap" in w and "PDK is not set" in w for w in warning), warning)


if __name__ == "__main__":
    unittest.main()
