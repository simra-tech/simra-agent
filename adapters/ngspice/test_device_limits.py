"""Unit tests of the operation device_limits of the ngspice adapter (deck text and parsing). They do not need ngspice."""

import json
import os
import shutil
import tempfile
import unittest

import device_limits as dl
import ngspice_adapter as adapter

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")


class DeviceLimitsText(unittest.TestCase):
    DEV = [{"device": "q.xdut.xq1.qnpn13g2", "kind": "hbt"}]

    def test_control_text_op_and_peak(self):
        t = dl.control_text(self.DEV, {"step_s": 1e-13, "stop_s": 9e-9, "start_s": 8.5e-9, "dc": "op"})
        self.assertIn("\nop\n", t)
        self.assertIn("print @q.xdut.xq1.qnpn13g2[ic]", t)
        self.assertIn("tran 1e-13 9e-09 8.5e-09 1e-13", t)
        self.assertIn("print maximum(@q.xdut.xq1.qnpn13g2[vbe]) minimum(@q.xdut.xq1.qnpn13g2[vbe])", t)
        self.assertNotIn("mean(", t)

    def test_control_text_mean(self):
        t = dl.control_text(self.DEV, {"step_s": 1e-13, "stop_s": 9e-9, "start_s": 8.5e-9, "dc": "mean"})
        self.assertNotIn("\nop\n", t)
        self.assertIn("wrdata means.dat @q.xdut.xq1.qnpn13g2[vbe] @q.xdut.xq1.qnpn13g2[vbc] @q.xdut.xq1.qnpn13g2[ic] @q.xdut.xq1.qnpn13g2[ib]", t)
        for q in ("vbe", "vbc", "ic", "ib"):
            self.assertIn("@q.xdut.xq1.qnpn13g2[%s]" % q, [w for line in t.splitlines() if line.startswith("save ") for w in line.split()[1:]])

    def test_whole_period_means(self):
        import math
        # 10.3 periods of a sine; the charging current cos() has mean 0 over whole periods, not over the window
        t = [k * 1e-3 for k in range(10301)]
        vbe = [0.8 + 0.1 * math.sin(2 * math.pi * x) for x in t]
        ib = [1e-6 + 1e-4 * math.cos(2 * math.pi * x) for x in t]
        plain = sum(ib) / len(ib)
        self.assertGreater(abs(plain - 1e-6), 1e-6)
        (mv, mi), n = dl.whole_period_means(t, [vbe, ib], 0)
        self.assertIn(n, (9, 10))  # rising crossings near 0, 1, ..., 10
        self.assertAlmostEqual(mv, 0.8, places=6)
        self.assertAlmostEqual(mi / 1e-6, 1.0, places=3)
        # a device without signal: the plain mean, 0 periods
        (c,), n = dl.whole_period_means(t[:10], [[0.5] * 10], 0)
        self.assertEqual(n, 0)
        self.assertAlmostEqual(c, 0.5)


class DeviceLimitsRun(unittest.TestCase):
    """The whole operation with a stand-in for ngspice that prints fixtures/limits-nx-listing.log and
    fixtures/limits-nx-values.log (ngspice 47, see fixtures/README.md): X1 has one emitter and 1.103 mA, X2 has four
    emitters and 18.98034 mA, so 4.745085 mA per emitter. The limit of the test pack is 3.5 mA per emitter."""

    DECK = "* two HBTs\n.param emit=4\nV1 c 0 1.2\nV2 b 0 0.88\nX1 c b 0 0 npn13G2 Nx=1\nV3 bh 0 1.0\nX2 c bh 0 0 npn13G2 Nx={}\n"
    PACK = {"schema": "simra.technology/0", "name": "test-hbt", "pdks": ["test-pdk"], "ngspice": {"limits": {"test-pdk": {
        "hbt_cells": ["npn13G2"],
        "classes": {"hbt": {"kind": "hbt", "letter": "q", "models": "^npn13g2_nx_vbic$"}},
        "limits": [{"id": "ic_max", "class": "hbt", "quantity": "ic_per_emitter", "op": "<=", "limit": 3.5e-3, "source": "test"},
                   {"id": "vbe_max", "class": "hbt", "quantity": "vbe", "op": "<=", "limit": 1.6, "source": "test"}]}}}}

    def setUp(self):
        self.root = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        os.makedirs(os.path.join(self.root, "tech", "test-hbt"))
        with open(os.path.join(self.root, "tech", "test-hbt", "technology.json"), "w") as f:
            json.dump(self.PACK, f)
        os.mkdir(os.path.join(self.root, "bin"))
        with open(os.path.join(self.root, "bin", "ngspice"), "w") as f:
            f.write("#!/bin/sh\ncase \"$2\" in\nlist.cir) cat '{0}/limits-nx-listing.log' ;;\n"
                    "values.cir) cat '{0}/limits-nx-values.log' ;;\nesac\n".format(FIXTURES))
        os.chmod(os.path.join(self.root, "bin", "ngspice"), 0o755)
        saved = {k: os.environ.get(k) for k in ("PATH", "PDK", "SIMRA_TECHNOLOGY_DIR")}
        self.addCleanup(lambda: [os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v) for k, v in saved.items()])
        os.environ.update(PATH=os.path.join(self.root, "bin") + os.pathsep + os.environ["PATH"], PDK="test-pdk",
                          SIMRA_TECHNOLOGY_DIR=os.path.join(self.root, "tech"))

    def run_limits(self, nx, inputs=None, name=None):
        work = os.path.join(self.root, "work-" + (name or nx.strip("{}")))
        os.mkdir(work)
        with open(os.path.join(self.root, "tb.spice"), "w") as f:
            f.write(self.DECK.format(nx))
        r = dl.device_limits({"contract": adapter.CONTRACT, "experiment": "t", "operation": "device_limits", "root": self.root,
                              "work_dir": work, "inputs": dict(inputs or {}, deck="tb.spice")})
        if inputs is not None and r["status"] == "failed":
            return r, None
        with open(os.path.join(work, "limits.json")) as f:
            return r, {row["id"]: row for row in json.load(f)["limits"]}

    def test_a_device_without_a_value_gives_no_worst_value(self):
        # Nx of X2 is an expression: the adapter has no current per emitter for X2 (which is over the limit).
        r, rows = self.run_limits("{emit}")
        self.assertEqual(r["status"], "completed")
        m = r["measurements"]["limit.ic_max.dc"]
        self.assertEqual((m["value"], m["unit"], m["status"]), (None, "A", "failed"))
        self.assertIn("no value for ic_per_emitter of 1 devices (q.x2.qnpn13g2)", m["reason"])
        row = rows["ic_max"]
        self.assertEqual((row["status"], row["value"], row["device"]), ("not_measured", None, None))
        self.assertIn("q.x1.qnpn13g2", row["reason"])  # the device that has a value is named, its value is not the worst value
        self.assertEqual(r["measurements"]["devices_hbt"]["value"], 2)
        # A limit with a value for each device is not affected.
        self.assertEqual(r["measurements"]["limit.vbe_max.dc"], {"value": 0.8748837, "unit": "V", "status": "measured"})
        self.assertEqual(rows["vbe_max"]["status"], "pass")

    def test_each_device_with_a_value_gives_the_worst_value(self):
        # The control: the same circuit with Nx=4 as a number. The worst device is X2, and it fails the limit.
        r, rows = self.run_limits("4")
        self.assertEqual(r["status"], "completed")
        m = r["measurements"]["limit.ic_max.dc"]
        self.assertEqual(m["status"], "measured")
        self.assertAlmostEqual(m["value"], 4.745085e-3, places=9)
        self.assertEqual((rows["ic_max"]["status"], rows["ic_max"]["device"]), ("fail", "q.x2.qnpn13g2"))
        self.assertTrue(any("ic_max dc ic_per_emitter" in d["message"] for d in r["diagnostics"]))

    def test_an_input_of_the_wrong_type_is_a_failed_run(self):
        limit = {"id": "vce_test", "class": "hbt", "quantity": "vce", "op": "<=", "limit": 1.5, "assumption": "a limit of the test"}
        override = {"id": "vce_test", "limit": 1.7, "assumption": "an override of the test"}
        tran = {"step_s": 1e-9, "stop_s": 1e-7}
        cases = (({"extra_limits": 7}, "input 'extra_limits' must be a list"),
                 ({"extra_limits": [dict(limit, **{"class": ["hbt"]})]}, "class must be one of hbt"),
                 ({"extra_limits": [dict(limit, id=["vce_test"])]}, "an id (a string)"),
                 ({"extra_limits": [dict(limit, models=7)]}, "models must be a regular expression"),
                 ({"extra_limits": [dict(limit, models="(")]}, "models must be a regular expression"),
                 ({"extra_limits": [limit], "tran": tran, "peak_overrides": 7}, "input 'peak_overrides' must be a list"),
                 ({"extra_limits": [limit], "tran": tran, "peak_overrides": [dict(override, id=["vce_test"])]}, "each peak_overrides entry needs id"),
                 ({"extra_limits": [limit], "tran": tran, "peak_overrides": [dict(override, limit=True)]}, "each peak_overrides entry needs id"))
        for k, (inputs, message) in enumerate(cases):
            with self.subTest(inputs=inputs):
                r, _ = self.run_limits("4", inputs, "bad{}".format(k))
                self.assertEqual(r["status"], "failed")
                self.assertIn(message, r["diagnostics"][0]["message"])
        # The control: the limit of the right types is a row of the table, with the value of the worst device.
        r, rows = self.run_limits("4", {"extra_limits": [dict(limit, models="^npn13g2")]}, "good")
        self.assertEqual(r["status"], "completed")
        self.assertEqual(rows["vce_test"]["status"], "pass")
        self.assertEqual(r["measurements"]["limit.vce_test.dc"]["status"], "measured")


if __name__ == "__main__":
    unittest.main()
