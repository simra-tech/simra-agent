"""Tests of the stability_diagnosis operation. The mu and netlist parts need no simulator; the node impedance run
needs ngspice (no PDK: the circuit has ideal elements only)."""

import json
import os
import shutil
import tempfile
import unittest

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
                resp = sd.stability_diagnosis({"contract": na.CONTRACT, "root": root, "work_dir": os.path.join(root, "work"),
                                               "experiment": "t", "operation": "stability_diagnosis",
                                               "inputs": {"deck": "bench.spice", "touchstone": name, "band_hz": [1e9, 1e9]}})
                self.assertEqual(resp["status"], "failed")
                self.assertIn(reason, resp["diagnostics"][0]["message"])
                self.assertEqual(sorted(resp["measurements"]), sorted(n for n, _ in sd.MEASUREMENTS))
                for m in resp["measurements"].values():
                    self.assertEqual((m["value"], m["status"]), (None, "failed"))
                self.assertEqual(os.listdir(os.path.join(root, "work")), [])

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


if __name__ == "__main__":
    unittest.main()
