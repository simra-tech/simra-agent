"""Tests of hb_limits without Xyce: the HBT instances with Xyce node names, the device element of a cell, the waveform
from a two-sided spectrum."""

import math
import os
import tempfile
import unittest

import hb_limits as hl


class HbLimitsTest(unittest.TestCase):
    def test_instances_resolve_pins_through_the_hierarchy(self):
        lines = [
            "* deck", "xa in out vcc 0 amp", "xq9 vcc in 0 0 npn13G2 Nx=2",
            ".subckt amp i o v g", "xs1 i mid v g stage", "xq2 o mid g 0 npn13G2 Nx=8", ".ends amp",
            ".subckt stage a b v g", "xq1 v a b g npn13G2 Nx=4", ".ends stage",
        ]
        got = {d["prefix"]: (d["nodes"], d["params"].get("nx")) for d in hl.hbt_instances(lines, {"npn13g2"})}
        self.assertEqual(got["xq9"], (["vcc", "in", "0"], "2"))
        self.assertEqual(got["xa:xq2"], (["out", "xa:mid", "0"], "8"))
        self.assertEqual(got["xa:xs1:xq1"], (["vcc", "in", "xa:mid"], "4"))

    def test_cell_element_from_the_libraries(self):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "corner.lib"), "w") as f:
                f.write(".lib hbt_typ\n.include 'mod.lib'\n.endl\n")
            with open(os.path.join(d, "mod.lib"), "w") as f:
                f.write(".subckt npn13G2 c b e bn\n.param Nx=1\nQnpn13G2 c b e s1 t npn13G2_NX_vbic dtemp=0 m=1\n.ends\n")
            files = hl.lib_files([(os.path.join(d, "corner.lib"), "hbt_typ")])
            self.assertEqual(hl.cell_elements(files, {"npn13g2"}), {"npn13g2": ("qnpn13g2", "npn13g2_nx_vbic")})

    def test_a_limit_with_a_device_without_a_value_gives_no_worst_case(self):
        # Two HBTs. The emitter count of x2 is not a number in the deck (Nx={copies}), so its current per emitter is
        # not known. The worst case of x1 alone is not the worst case: x2 carries 19 mA.
        limit = {"id": "ic_max", "class": "hbt", "quantity": "ic_per_emitter", "op": "<=", "limit": 3.5e-3, "source": "test"}

        def entry(name, nx, ic):
            return {"device": name, "class": "hbt", "kind": "hbt", "model": "m", "nx": nx,
                    "dc": hl.dl.derived("hbt", {"vbe": 0.88, "vbc": -0.62, "ic": ic, "ib": 1e-6}, nx)}
        self.assertIsNone(hl.emitter_count("{copies}"))
        row = hl.dl.check_limits([limit], [entry("x1:q", 1, 1.1e-3), entry("x2:q", hl.emitter_count("{copies}"), 19e-3)], "dc")[0]
        m = hl.limit_measurement(row)
        self.assertEqual((m["value"], m["status"], m["unit"]), (None, "failed", "A"))
        self.assertIn("x2:q", m["reason"])
        # Control: with a number for each device, the worst case is published (here above the limit).
        self.assertEqual(hl.emitter_count("4"), 4)
        row = hl.dl.check_limits([limit], [entry("x1:q", 1, 1.1e-3), entry("x2:q", hl.emitter_count("4"), 19e-3)], "dc")[0]
        self.assertEqual(hl.limit_measurement(row), {"value": 19e-3 / 4, "unit": "A", "status": "measured"})
        self.assertEqual(row["status"], "fail")
        # A limit of a class with no device is not applicable: no value, and the reason says so.
        row = hl.dl.check_limits([dict(limit, **{"class": "hbt_v"})], [entry("x1:q", 1, 1.1e-3)], "dc")[0]
        m = hl.limit_measurement(row)
        self.assertEqual((m["value"], m["status"]), (None, "missing"))
        self.assertIn("no device of class hbt_v", m["reason"])

    def test_waveform_of_a_two_sided_spectrum(self):
        # x(t) = 1 + 0.5 cos(w t) + 0.2 sin(2 w t): X(0) = 1, X(+-f) = 0.25, X(+-2f) = -+0.1j
        f0 = 61e9
        spec = [(0.0, 1 + 0j), (f0, 0.25 + 0j), (-f0, 0.25 + 0j), (2 * f0, -0.1j), (-2 * f0, 0.1j)]
        w = hl.waveform(spec, f0, 64)
        for k in (0, 5, 17, 40):
            t = k / 64
            self.assertAlmostEqual(w[k], 1 + 0.5 * math.cos(2 * math.pi * t) + 0.2 * math.sin(4 * math.pi * t), places=12)


if __name__ == "__main__":
    unittest.main()
