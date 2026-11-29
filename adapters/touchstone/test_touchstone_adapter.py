"""Unit tests for the touchstone adapter. They need numpy, not a simulator: a small AC nodal solver in this file
simulates the written subcircuit. The data are synthetic lumped networks with closed-form S-parameters."""

import json
import math
import os
import shutil
import tempfile
import unittest

try:
    import numpy as np
except ImportError:  # pragma: no cover
    np = None

if np is not None:
    import rational
    import touchstone_adapter as adapter


def s_from_y(y, z0):
    """S from Y (K, n, n) with real reference impedances: S = (I - G Y G)(I + G Y G)^-1, G = diag(sqrt(z0))."""
    g = np.diag(np.sqrt(z0))
    eye = np.eye(len(z0))
    return np.array([(eye - g @ yk @ g) @ np.linalg.inv(eye + g @ yk @ g) for yk in y])


def lowpass_2port(f):
    """Pi network: shunt C 0.4 pF, series R 0.5 ohm + L 1 nH, shunt C 0.4 pF (Y-parameters in closed form)."""
    w = 2 * np.pi * f
    ys = 1.0 / (0.5 + 1j * w * 1e-9)
    yc = 1j * w * 0.4e-12 + 1e-4
    y = np.zeros((len(f), 2, 2), dtype=complex)
    y[:, 0, 0] = y[:, 1, 1] = ys + yc
    y[:, 0, 1] = y[:, 1, 0] = -ys
    return s_from_y(y, np.array([50.0, 50.0]))


def star_3port(f, z0=(50.0, 50.0, 50.0)):
    """Three branches R_k + L_k to a centre node with a shunt C (0.2 pF) and a shunt R (2 kohm) to ground."""
    w = 2 * np.pi * f
    r, l = [2.0, 5.0, 10.0], [0.5e-9, 1e-9, 2e-9]
    yb = np.array([1.0 / (r[k] + 1j * w * l[k]) for k in range(3)]).T
    yc = 1j * w * 0.2e-12 + 1 / 2000.0 + yb.sum(axis=1)
    y = np.zeros((len(f), 3, 3), dtype=complex)
    for i in range(3):
        for j in range(3):
            y[:, i, j] = (yb[:, i] if i == j else 0) - yb[:, i] * yb[:, j] / yc
    return s_from_y(y, np.array(z0))


def ac_solve(lib_text, name, n, z0, f, driven):
    """Node voltages n1..nN of the subcircuit with a 2 V AC source behind Z0 at port `driven` and Z0 at every port.
    Elements: R, C, V (0 V sensors), G (VCCS), F (CCCS)."""
    lines = [l.split() for l in lib_text.splitlines() if l and not l.startswith("*") and not l.startswith(".")]
    nodes = {"0": -1}

    def node(x):
        if x not in nodes:
            nodes[x] = len(nodes) - 1
        return nodes[x]

    port = {"p%d" % (k + 1): "n%d" % (k + 1) for k in range(n)}
    port.update({"p%d_ref" % (k + 1): "0" for k in range(n)})
    elems = [[e[0]] + [port.get(t, t) for t in e[1:]] for e in lines]
    for e in elems:
        for t in e[1:3]:
            node(t)
        if e[0][0] == "g":
            node(e[3]), node(e[4])
    for k in range(n):
        node("n%d" % (k + 1))
    vs = [e for e in elems if e[0][0] == "v"]
    vidx = {e[0]: k for k, e in enumerate(vs)}
    nn = len(nodes) - 1
    out = np.zeros((len(f), n), dtype=complex)
    for q, fk in enumerate(f):
        w = 2 * math.pi * fk
        a = np.zeros((nn + len(vs), nn + len(vs)), dtype=complex)
        b = np.zeros(nn + len(vs), dtype=complex)

        def stamp(i, j, val):
            if i >= 0 and j >= 0:
                a[i, j] += val

        def admit(p, m, y):
            stamp(p, p, y), stamp(m, m, y), stamp(p, m, -y), stamp(m, p, -y)
        for k in range(n):
            pk = nodes["n%d" % (k + 1)]
            admit(pk, -1, 1.0 / z0[k])
            if k == driven:
                b[pk] += 2.0 / z0[k]
        for e in elems:
            p, m = nodes[e[1]], nodes[e[2]]
            kind = e[0][0]
            if kind == "r":
                admit(p, m, 1.0 / float(e[3]))
            elif kind == "c":
                admit(p, m, 1j * w * float(e[3]))
            elif kind == "g":
                cp, cm, g = nodes[e[3]], nodes[e[4]], float(e[5])
                for row, sgn in ((p, 1), (m, -1)):
                    stamp(row, cp, sgn * g), stamp(row, cm, -sgn * g)
            elif kind == "f":
                col = nn + vidx[e[3]]
                stamp(p, col, float(e[4])), stamp(m, col, -float(e[4]))
            elif kind == "v":
                col = nn + vidx[e[0]]
                stamp(p, col, 1), stamp(m, col, -1), stamp(col, p, 1), stamp(col, m, -1)
        x = np.linalg.solve(a, b)
        out[q] = [x[nodes["n%d" % (k + 1)]] for k in range(n)]
    return out


def run(inputs, files):
    """Run fit_to_spice in a temporary design root with the given files ({name: text}). Returns (response, root)."""
    root = tempfile.mkdtemp(prefix="simra-ts-")
    work = os.path.join(root, "work")
    os.mkdir(work)
    for name, text in files.items():
        with open(os.path.join(root, name), "w") as fh:
            fh.write(text)
    request = {"contract": adapter.CONTRACT, "root": root, "work_dir": work, "inputs": inputs,
               "operation": "fit_to_spice", "response_path": os.path.join(root, "response.json")}
    return adapter.fit_to_spice(request), root


def touchstone_text(f, s, z0, name="x"):
    path = os.path.join(tempfile.mkdtemp(), name)
    rational.write_touchstone(path, f, s, np.asarray(z0, dtype=float), ["synthetic"])
    with open(path) as fh:
        text = fh.read()
    shutil.rmtree(os.path.dirname(path))
    return text


@unittest.skipIf(np is None, "numpy is not installed")
class TouchstoneTest(unittest.TestCase):
    def test_write_and_read_back_two_and_three_ports(self):
        f = np.linspace(1e8, 2e10, 50)
        for s, z0, ext in ((lowpass_2port(f), [50, 50], "s2p"), (star_3port(f, (50, 75, 25)), [50, 75, 25], "s3p")):
            d = rational.parse_touchstone(touchstone_text(f, s, z0, "a." + ext), "a." + ext)
            self.assertEqual(d["nports"], len(z0))
            self.assertTrue(np.allclose(d["z0"], z0))
            self.assertLess(np.max(np.abs(d["s"] - s)), 1e-11)
        self.assertEqual(d["version"], 2, "different reference impedances need version 2")

    def test_a_network_row_is_not_noise_data(self):
        """Noise data of a version 1 2-port is one line of 5 numbers per frequency after the network data. Before, the
        reader took every row whose frequency did not increase as the start of noise data, so a second network row at
        1 GHz (9 numbers) was dropped without a word, and one valid noise line was an error."""
        f = np.linspace(0, 2e10, 101)
        text = touchstone_text(f, lowpass_2port(f), [50, 50], "lp.s2p")
        d = rational.parse_touchstone(text, "lp.s2p")
        self.assertEqual((len(d["f"]), d["noise"]), (101, False))
        with self.assertRaisesRegex(ValueError, "not noise data"):
            rational.parse_touchstone(text + "1e9 10 0 10 0 10 0 10 0\n", "lp.s2p")  # a second network row at 1 GHz
        d = rational.parse_touchstone(text + "1e9 1.5 0.3 0 0.12\n", "lp.s2p")
        self.assertEqual((len(d["f"]), d["noise"], d["noise_points"]), (101, True, 1))
        d = rational.parse_touchstone(text + "1e9 1.5 0.3 0 0.12\n2e9 1.8 0.3 10 0.2\n", "lp.s2p")
        self.assertEqual((len(d["f"]), d["noise_points"]), (101, 2))
        wrapped = text.replace("# Hz S RI R 50\n", "# Hz S RI R 50\n! one point over two lines\n")
        last = wrapped.rstrip("\n").split("\n")[-1].split()
        wrapped = "\n".join(wrapped.rstrip("\n").split("\n")[:-1] + [" ".join(last[:5]), " ".join(last[5:])]) + "\n"
        self.assertEqual(len(rational.parse_touchstone(wrapped, "lp.s2p")["f"]), 101)
        refused = [("1e9 1.5 0.3 0 0.12\n1e9 1.5 0.3 0 0.12\n", "noise data do not increase"),
                   ("1e9 1.5 0.3 0 0.12\n3e10 0.1 0 0.2 0 0.2 0 0.1 0\n", "not noise data"),  # network data after noise data
                   ("3e10 1.5 0.3 0 0.12\n", "5 numbers after the last full point"),     # above the band: not noise data
                   ("3e10 0.1 0 0.2 0 0.2 0 0.1 0 4e10 0.1 0 0.2 0 0.2 0 0.1 0\n", "do not start on a new line")]
        for tail, reason in refused:
            with self.subTest(tail=tail), self.assertRaisesRegex(ValueError, reason):
                rational.parse_touchstone(text + tail, "lp.s2p")
        # The same through the operation: a failed response for the bad row, a completed fit with a note for noise data.
        inputs = {"touchstone": "lp.s2p", "uses": {"band_hz": [2.5e8, 1.8e10]}, "order": 4, "verify": []}
        resp, root = run(inputs, {"lp.s2p": text + "1e9 10 0 10 0 10 0 10 0\n"})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "failed")
        self.assertIn("not noise data", resp["diagnostics"][0]["message"])
        self.assertFalse(os.listdir(os.path.join(root, "work")))
        resp, root = run(inputs, {"lp.s2p": text + "1e9 1.5 0.3 0 0.12\n"})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertTrue(any(d["severity"] == "warning" and "1 noise data point" in d["message"] for d in resp["diagnostics"]))
        with open(os.path.join(root, "work", "fit.json")) as fh:
            rep = json.load(fh)
        self.assertEqual((rep["points"], rep["noise_data_points"]), (101, 1))
        resp, root = run(inputs, {"lp.s2p": text})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertFalse(any("noise data" in d["message"] for d in resp["diagnostics"]))

    def test_version_2_noise_data_is_counted(self):
        f = np.linspace(1e8, 2e10, 20)
        path = os.path.join(tempfile.mkdtemp(), "a.s2p")
        self.addCleanup(shutil.rmtree, os.path.dirname(path))
        rational.write_touchstone(path, f, lowpass_2port(f), np.array([50.0, 75.0]), ["synthetic"])
        with open(path) as fh:
            text = fh.read()
        self.assertIn("[Version] 2.0", text)
        self.assertEqual(rational.parse_touchstone(text, "a.s2p")["noise_points"], 0)
        with_noise = text.replace("[End]", "[Noise Data]\n1e9 1.5 0.3 0 0.12\n2e9 1.8 0.3 10 0.2\n[End]")
        d = rational.parse_touchstone(with_noise, "a.s2p")
        self.assertEqual((len(d["f"]), d["noise"], d["noise_points"]), (20, True, 2))
        with self.assertRaisesRegex(ValueError, "do not increase"):
            rational.parse_touchstone(text.replace("[End]", "1e9 0.1 0 0.2 0 0.2 0 0.1 0\n[End]"), "a.s2p")

    def test_hamiltonian_crossings_match_the_sampled_singular_values(self):
        f = np.linspace(1e8, 2e10, 200)
        model = rational.fit(f, 1.05 * lowpass_2port(f), 8)
        bands = rational.violation_bands(model)
        self.assertTrue(bands, "a scaled lossless-like network is not passive")
        grid = np.linspace(0, 5e10, 20001)
        over = grid[rational.sigma_max(model, grid) > 1]
        lo, hi = bands[0]
        self.assertTrue(np.any((over >= lo) & (over <= hi)))
        covered = np.zeros(len(over), dtype=bool)
        for lo, hi in bands:
            covered |= (over >= lo * (1 - 1e-6)) & (over <= hi * (1 + 1e-6))
        self.assertTrue(np.all(covered), "every sampled violation is inside a band of the Hamiltonian test")

    def test_fit_two_port_and_subcircuit_reproduces_the_data(self):
        f = np.linspace(1e8, 2e10, 200)
        s = lowpass_2port(f)
        resp, root = run({"touchstone": "lp.s2p", "uses": {"f0_hz": 5e9, "harmonics": 4, "dc": False}, "verify": []},
                         {"lp.s2p": touchstone_text(f, s, [50, 50], "lp.s2p")})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        m = resp["measurements"]
        self.assertLess(m["fit_max_abs_ds"]["value"], 1e-3)
        self.assertGreaterEqual(m["passivity_margin"]["value"], 0)
        self.assertEqual(m["s21_max_abs_ds"]["status"], "measured")
        self.assertEqual(m["verify_xyce_max_abs_ds"]["status"], "missing")
        roles = {o.get("role") for o in resp["outputs"]}
        self.assertTrue({"subckt", "touchstone", "report"} <= roles)
        lib = [o for o in resp["outputs"] if o.get("role") == "subckt"][0]["path"]
        with open(os.path.join(root, lib)) as fh:
            text = fh.read()
        self.assertIn(".subckt lp p1 p1_ref p2 p2_ref", text)
        # noiseless realisation: no resistor (a resistor of the realisation adds non-physical noise)
        self.assertFalse([ln for ln in text.splitlines() if ln[:1].lower() == "r"])
        fs = f[::20]
        for j in range(2):
            v = ac_solve(text, "lp", 2, [50.0, 50.0], fs, j)
            sim = v.copy()
            sim[:, j] -= 1.0
            self.assertLess(np.max(np.abs(sim - s[::20, :, j])), 2e-3)

    def test_fit_three_port_with_different_reference_impedances(self):
        f = np.linspace(0, 2e10, 201)
        z0 = [50.0, 75.0, 25.0]
        s = star_3port(f, z0)
        resp, root = run({"touchstone": "star.s3p", "uses": {"band_hz": [1e9, 2e10]}, "verify": []},
                         {"star.s3p": touchstone_text(f, s, z0, "star.s3p")})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertLess(resp["measurements"]["fit_max_abs_ds"]["value"], 1e-3)
        lib = [o for o in resp["outputs"] if o.get("role") == "subckt"][0]["path"]
        with open(os.path.join(root, lib)) as fh:
            text = fh.read()
        fs = f[1::25]
        for j in range(3):
            v = ac_solve(text, "star", 3, z0, fs, j)
            sim = np.array([v[:, k] * math.sqrt(z0[j] / z0[k]) for k in range(3)]).T
            sim[:, j] -= 1.0
            self.assertLess(np.max(np.abs(sim - s[1::25, :, j])), 2e-3)

    def test_refusal_when_the_harmonics_are_outside_the_band(self):
        f = np.linspace(1e8, 2e10, 100)
        resp, root = run({"touchstone": "lp.s2p", "uses": {"f0_hz": 6e9, "harmonics": 5, "dc": False}},
                         {"lp.s2p": touchstone_text(f, lowpass_2port(f), [50, 50], "lp.s2p")})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "failed")
        msg = resp["diagnostics"][0]["message"]
        self.assertIn("refused", msg)
        self.assertIn("harmonic 4 2.4e+10 Hz", msg)
        self.assertEqual(resp["measurements"]["fit_max_abs_ds"]["status"], "failed")
        self.assertFalse(os.listdir(os.path.join(root, "work")), "a refused model is not written")

    def test_dc_policy(self):
        f = np.linspace(1e8, 2e10, 100)
        files = {"lp.s2p": touchstone_text(f, lowpass_2port(f), [50, 50], "lp.s2p")}
        resp, root = run({"touchstone": "lp.s2p", "uses": {"band_hz": [1e9, 2e9]}}, files)
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "failed")
        self.assertIn("no point at 0 Hz", resp["diagnostics"][0]["message"])
        resp, root = run({"touchstone": "lp.s2p", "uses": {"band_hz": [1e9, 2e9]}, "dc_policy": "model", "verify": []}, files)
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertTrue(any("DC value of the model" in d["message"] for d in resp["diagnostics"]))
        resp, root = run({"touchstone": "lp.s2p"}, files)
        self.addCleanup(shutil.rmtree, root)
        self.assertIn("input 'uses' is required", resp["diagnostics"][0]["message"])

    def test_enforcement_makes_a_non_passive_fit_passive(self):
        f = np.linspace(1e8, 2e10, 200)
        s = 1.03 * lowpass_2port(f)
        resp, root = run({"touchstone": "hot.s2p", "uses": {"band_hz": [1e8, 2e10], "dc": False}, "verify": [],
                          "limits": {"max_abs_ds": 0.1}},
                         {"hot.s2p": touchstone_text(f, s, [50, 50], "hot.s2p")})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        m = resp["measurements"]
        self.assertGreaterEqual(m["passivity_margin"]["value"], 0)
        self.assertGreater(m["enforcement_max_abs_ds"]["value"], 0.005)
        with open(os.path.join(root, "work", "fit.json")) as fh:
            rep = json.load(fh)
        self.assertFalse(rep["passivity"]["passive_before"])
        self.assertTrue(rep["passivity"]["enforced"])
        self.assertEqual(rep["passivity"]["hamiltonian_crossings"], [])

    def test_limit_refusal(self):
        f = np.linspace(1e8, 2e10, 100)
        resp, root = run({"touchstone": "lp.s2p", "uses": {"band_hz": [1e9, 2e9], "dc": False}, "order": 2,
                          "limits": {"max_abs_ds": 1e-6}},
                         {"lp.s2p": touchstone_text(f, lowpass_2port(f), [50, 50], "lp.s2p")})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "failed")
        self.assertIn("above the limit", resp["diagnostics"][0]["message"])
        self.assertEqual(resp["measurements"]["fit_max_abs_ds"]["status"], "measured")

    def test_a_malformed_input_gives_a_failed_response_that_names_it(self):
        """An input of the wrong type is an error of the request, not a fault of the adapter: the answer is a failed
        response whose diagnostic names the input, with every measurement in it and nothing written."""
        f = np.linspace(1e8, 2e10, 100)
        files = {"lp.s2p": touchstone_text(f, lowpass_2port(f), [50, 50], "lp.s2p")}
        good = {"touchstone": "lp.s2p", "uses": {"band_hz": [1e9, 2e9], "dc": False}, "verify": []}
        cases = [
            ("'max_order'", {"max_order": "four"}), ("'max_order'", {"max_order": 1}), ("'max_order'", {"max_order": True}),
            ("'order'", {"order": "4"}), ("'order'", {"order": 2.5}), ("'order'", {"order": True}), ("'order'", {"order": 0}),
            ("'limits'", {"limits": [0.01]}), ("'limits'", {"limits": "0.01"}),
            ("'limits.max_abs_ds'", {"limits": {"max_abs_ds": "0.01"}}), ("'limits.max_abs_ds'", {"limits": {"max_abs_ds": -1}}),
            ("'limits.q_rel_error'", {"limits": {"q_rel_error": None}}), ("'limits.use_max_abs_db'", {"limits": {"use_max_abs_db": [1]}}),
            ("'limits.l_rel_error'", {"limits": {"l_rel_error": float("nan")}}), ("'limits.use_max_abs_ds'", {"limits": {"use_max_abs_ds": 10 ** 400}}),
            ("'fit_band_hz'", {"fit_band_hz": ["1e9", "2e9"]}), ("'fit_band_hz'", {"fit_band_hz": 5}), ("'fit_band_hz'", {"fit_band_hz": [2e9, 1e9]}),
            ("'lq_band_hz'", {"lq_band_hz": ["a", "b"]}), ("'lq_band_hz'", {"lq_band_hz": [1e9]}),
            ("'name'", {"name": 7}), ("'name'", {"name": ["lp"]}), ("'name'", {"name": "1 lp"}),
            ("'verify'", {"verify": "ngspice"}), ("'verify'", {"verify": 1}), ("'verify'", {"verify": ["spectre"]}),
            ("'uses.band_hz'", {"uses": {"band_hz": [1e9, "2e9"]}}), ("'uses'", {"uses": [1e9, 2e9]}),
            ("'uses' needs", {"uses": {"f0_hz": "1e9"}}), ("'uses' needs", {"uses": {"f0_hz": 1e9, "harmonics": True}}),
            ("'uses.dc'", {"uses": {"band_hz": [1e9, 2e9], "dc": "no"}}),
            ("'uses.noise_band_hz'", {"uses": {"band_hz": [1e9, 2e9], "dc": False, "noise_band_hz": ["a", 2e9]}}),
            ("'dc_policy'", {"dc_policy": 1}), ("'checks'", {"checks": {"name": "a"}}),
            ("check 'a'", {"checks": [{"name": "a", "kind": "q", "ports": [1], "band_hz": [1e9, 2e9], "tol_rel": "x"}]}),
            ("check 'a'", {"checks": [{"name": "a", "kind": "q", "ports": [1], "short": 0, "band_hz": [1e9, 2e9], "tol_rel": 0.1}]}),
        ]
        names = set(adapter.all_failed(2, False))
        for field, change in cases:
            with self.subTest(change=change):
                resp, root = run(dict(good, **change), files)
                self.addCleanup(shutil.rmtree, root)
                self.assertEqual(resp["status"], "failed")
                errors = [d["message"] for d in resp["diagnostics"] if d["severity"] == "error"]
                self.assertEqual(len(errors), 1, errors)
                self.assertIn(field, errors[0])
                self.assertEqual(resp["input_files"]["files"][0]["path"], "lp.s2p")
                self.assertTrue(names <= set(resp["measurements"]), "a measurement is left out")
                # The band of the data is a fact of the file; no other number exists without a fit.
                self.assertTrue(all(m["value"] is None and m["status"] == "failed"
                                    for k, m in resp["measurements"].items() if k not in ("band_min_hz", "band_max_hz")))
                self.assertFalse(os.listdir(os.path.join(root, "work")), "a refused model is not written")
        for inputs in (["lp.s2p"], "lp.s2p", 3):
            resp, root = run(inputs, files)
            self.addCleanup(shutil.rmtree, root)
            self.assertEqual(resp["status"], "failed")
            self.assertIn("'inputs'", resp["diagnostics"][0]["message"])
        resp, root = run(dict(good, touchstone=7), files)
        self.addCleanup(shutil.rmtree, root)
        self.assertIn("'touchstone'", resp["diagnostics"][0]["message"])
        # Control: the same request with well-formed values of the same inputs completes, and null is "left out".
        for change in ({}, {"max_order": 6, "limits": {"max_abs_ds": 0.01, "use_max_abs_db": 0.1}, "name": "lp_model"},
                       {"order": 4, "fit_band_hz": [1e8, 1e10], "lq_band_hz": [1e9, 2e9]},
                       {"order": None, "max_order": None, "limits": None, "name": None, "verify": None, "fit_band_hz": None,
                        "lq_band_hz": None, "checks": None, "dc_policy": None}):
            with self.subTest(control=change):
                resp, root = run(dict(good, **change), files)
                self.addCleanup(shutil.rmtree, root)
                self.assertEqual(resp["status"], "completed", resp["diagnostics"])
                self.assertEqual(resp["measurements"]["fit_max_abs_ds"]["status"], "measured")

    def test_the_program_writes_the_response_for_a_malformed_input(self):
        """The whole program, as the kernel starts it: a wrong input type ends with exit code 0 and a failed response.
        A request that the adapter cannot answer at all (another contract) keeps its non-zero exit code."""
        f = np.linspace(1e8, 2e10, 100)
        root = tempfile.mkdtemp(prefix="simra-ts-")
        self.addCleanup(shutil.rmtree, root)
        os.mkdir(os.path.join(root, "work"))
        with open(os.path.join(root, "lp.s2p"), "w") as fh:
            fh.write(touchstone_text(f, lowpass_2port(f), [50, 50], "lp.s2p"))
        request = {"contract": adapter.CONTRACT, "root": root, "work_dir": os.path.join(root, "work"), "operation": "fit_to_spice",
                   "inputs": {"touchstone": "lp.s2p", "uses": {"band_hz": [1e9, 2e9], "dc": False}, "verify": [], "max_order": "four"},
                   "response_path": os.path.join(root, "response.json")}
        path = os.path.join(root, "request.json")

        def program(req):
            with open(path, "w") as fh:
                json.dump(req, fh)
            if os.path.exists(req["response_path"]):
                os.remove(req["response_path"])
            code = adapter.main(["touchstone_adapter.py", path])
            if not os.path.exists(req["response_path"]):
                return code, None
            with open(req["response_path"]) as fh:
                return code, json.load(fh)

        code, resp = program(request)
        self.assertEqual(code, 0)
        self.assertEqual(resp["status"], "failed")
        self.assertIn("'max_order'", resp["diagnostics"][0]["message"])
        # Controls: the well-formed value completes; a request of another contract is not answered.
        code, resp = program(dict(request, inputs=dict(request["inputs"], max_order=6)))
        self.assertEqual((code, resp["status"]), (0, "completed"), resp["diagnostics"])
        code, resp = program(dict(request, contract="simra.adapter/none"))
        self.assertEqual((code, resp), (2, None))


def lossy_pi(f, l=200e-12, c=20e-15, r0=1.0, f0=60e9, skin=True):
    """A pi network: C and 0.2 mS to the reference at each port and a series L with the loss r0 * sqrt(f / f0) (skin effect), or
    with a constant loss r0 (a lumped network, which a rational model fits exactly)."""
    y = np.empty((len(f), 2, 2), dtype=complex)
    for k, fk in enumerate(f):
        w = 2 * math.pi * fk
        ys = 1 / (r0 * (math.sqrt(fk / f0) if skin else 1.0) + 0.05 + 1j * w * l)
        yc = 2e-4 + 1j * w * c
        y[k] = [[ys + yc, -ys], [-ys, ys + yc]]
    return s_from_y(y, [50.0, 50.0])


@unittest.skipIf(np is None, "numpy is not installed")
class BandOfUseChecks(unittest.TestCase):
    F = np.linspace(1e9, 2e11, 200)

    def fit(self, extra, skin=True):
        inputs = {"touchstone": "pi.s2p", "uses": {"band_hz": [5e10, 7e10], "dc": False}, "verify": []}
        inputs.update(extra)
        resp, root = run(inputs, {"pi.s2p": touchstone_text(self.F, lossy_pi(self.F, skin=skin), [50, 50], "pi.s2p")})
        self.addCleanup(shutil.rmtree, root)
        return resp

    def test_port_impedance_is_the_analytic_value(self):
        f = np.array([6e10])
        z = rational.port_impedance(lossy_pi(f), np.array([50.0, 50.0]), [1, 2])[0]
        w = 2 * math.pi * 6e10
        zs = 1.0 + 0.05 + 1j * w * 200e-12
        yc = 2e-4 + 1j * w * 20e-15
        expect = zs * (2 / yc) / (zs + 2 / yc)
        self.assertAlmostEqual(abs(z / expect - 1), 0, places=9)
        # Port 2 shorted: port 1 sees C in parallel with the series branch.
        z1 = rational.port_impedance(lossy_pi(f), np.array([50.0, 50.0]), [1], short=[2])[0]
        self.assertAlmostEqual(abs(z1 / (1 / (1 / zs + yc)) - 1), 0, places=9)

    def test_a_good_fit_passes_the_q_check(self):
        resp = self.fit({"checks": [{"name": "tank_q", "kind": "q", "ports": [1, 2], "band_hz": [5.8e10, 6.2e10], "tol_rel": 0.05},
                                    {"name": "tank_r", "kind": "re_z", "ports": [1, 2], "band_hz": [5.8e10, 6.2e10], "tol_rel": 0.05}]}, skin=False)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        m = resp["measurements"]
        self.assertLessEqual(m["check_tank_q_max_rel_error"]["value"], 0.05)
        self.assertLessEqual(m["check_tank_r_max_rel_error"]["value"], 0.05)
        self.assertTrue(any(line.startswith("check tank_q (Q") and line.endswith("pass") for line in resp["report"]))

    def test_a_fit_inside_the_ds_limit_with_a_wrong_q_is_refused(self):
        # A skin-effect loss with the default limit (max |dS| 0.01): the S-parameters are close, the loss is not.
        # The order is given: the automatic search would go on to an order that meets the check (see OrderSearch).
        loose = {}
        plain = self.fit(dict(loose))
        self.assertEqual(plain["status"], "completed", plain["diagnostics"])
        loose = {"order": plain["measurements"]["order"]["value"]}
        resp = self.fit(dict(loose, checks=[{"name": "tank_q", "kind": "q", "ports": [1, 2], "band_hz": [5.8e10, 6.2e10], "tol_rel": 0.05}]))
        self.assertEqual(resp["status"], "failed")
        self.assertIn("check 'tank_q'", resp["diagnostics"][0]["message"])
        self.assertIn("does not bound", resp["diagnostics"][0]["message"])
        self.assertGreater(resp["measurements"]["check_tank_q_max_rel_error"]["value"], 0.05)
        self.assertFalse(any(o.get("role") == "subckt" for o in resp["outputs"]))

    def test_check_inputs(self):
        for bad in ([{"name": "a", "kind": "x", "ports": [1], "band_hz": [1e10, 2e10], "tol_rel": 0.1}],
                    [{"name": "a", "kind": "q", "ports": [3], "band_hz": [1e10, 2e10], "tol_rel": 0.1}],
                    [{"name": "a", "kind": "q", "ports": [1], "short": [1], "band_hz": [1e10, 2e10], "tol_rel": 0.1}],
                    [{"name": "a", "kind": "q", "ports": [1], "band_hz": [1e10, 2e10]}]):
            self.assertEqual(self.fit({"checks": bad})["status"], "failed")
        none = self.fit({"checks": [{"name": "a", "kind": "q", "ports": [1, 2], "band_hz": [3e11, 4e11], "tol_rel": 0.1}]})
        self.assertIn("no point", none["diagnostics"][0]["message"])


def pi_with_dc(f, c1, r, l, c2):
    """A pi network with a DC point: C1 at port 1, a series R + L, C2 at port 2. At 0 Hz the largest singular value of
    S is 1 (equal voltages at both ports give no current), and at infinite frequency also (each C is a short): the
    network is at the limit of passivity at both ends, where the enforcement is hardest."""
    w = 2 * np.pi * f
    ys = 1.0 / (r + 1j * w * l)
    y = np.zeros((len(f), 2, 2), dtype=complex)
    y[:, 0, 0] = ys + 1j * w * c1
    y[:, 1, 1] = ys + 1j * w * c2
    y[:, 0, 1] = y[:, 1, 0] = -ys
    return s_from_y(y, np.array([50.0, 50.0]))


@unittest.skipIf(np is None, "numpy is not installed")
class OrderSearch(unittest.TestCase):
    """The automatic order search ends at the lowest order whose model meets every acceptance criterion. Before, it
    ended at the lowest order that met limits.max_abs_ds; when that model was refused for another reason (not passive
    after enforcement, a check above its tolerance), the run failed although a higher order of the search passed."""
    Q_CHECK = {"name": "tank_q", "kind": "q", "ports": [1, 2], "band_hz": [5.8e10, 6.2e10], "tol_rel": 0.05}

    def fit(self, inputs, f, s):
        resp, root = run(dict({"touchstone": "x.s2p", "verify": []}, **inputs), {"x.s2p": touchstone_text(f, s, [50, 50], "x.s2p")})
        self.addCleanup(shutil.rmtree, root)
        with open(os.path.join(root, "work", "fit.json")) as fh:
            return resp, json.load(fh)["fit"]["search"]

    def check_search(self, resp, search):
        """The accepted order is the last entry; each earlier entry that met the fit limit has its reason."""
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertEqual(search[-1]["order"], resp["measurements"]["order"]["value"])
        self.assertNotIn("refused", search[-1])
        for entry in search[:-1]:
            self.assertTrue(entry["max_abs_ds"] > 0.01 or entry["refused"].startswith("refused: "), entry)

    def test_a_pi_network_with_a_dc_point_gets_a_passive_model(self):
        nets = {"a": ((0.08e-12, 2.0, 1.0e-9, 0.025e-12), np.linspace(0, 2.4e10, 97)),
                "b": ((0.1e-12, 3.0, 1.5e-9, 0.02e-12), np.linspace(0, 3e10, 61)),
                "c": ((0.15e-12, 4.0, 1.3e-9, 0.015e-12), np.linspace(0, 3e10, 121))}
        for name, (values, f) in nets.items():
            with self.subTest(net=name):
                resp, search = self.fit({"uses": {"band_hz": [float(f[1]), float(f[-1])]}}, f, pi_with_dc(f, *values))
                self.check_search(resp, search)
                self.assertGreaterEqual(resp["measurements"]["passivity_margin"]["value"], 0)
                self.assertLessEqual(resp["measurements"]["fit_max_abs_ds"]["value"], 0.01)
                # A given order gets no search: an order that the search refused is refused with the same reason.
                for entry in search:
                    if "refused" in entry:
                        one, _ = self.fit({"uses": {"band_hz": [float(f[1]), float(f[-1])]}, "order": entry["order"]}, f, pi_with_dc(f, *values))
                        self.assertEqual(one["status"], "failed")
                        self.assertEqual(one["diagnostics"][0]["message"], entry["refused"])
                        self.assertFalse(any(o.get("role") == "subckt" for o in one["outputs"]))

    def test_the_search_goes_on_after_a_refused_check(self):
        f = np.linspace(1e9, 2e11, 200)
        s = lossy_pi(f, skin=True)
        uses = {"band_hz": [5e10, 7e10], "dc": False}
        # Control: without a check the lowest order that meets the fit limit is taken, and nothing is refused.
        plain, plain_search = self.fit({"uses": uses}, f, s)
        self.check_search(plain, plain_search)
        self.assertFalse(any("refused" in e for e in plain_search))
        low = plain["measurements"]["order"]["value"]
        # With the Q check the model of that order is refused (7 % against 5 %), and a higher order meets the check.
        resp, search = self.fit({"uses": uses, "checks": [self.Q_CHECK]}, f, s)
        self.check_search(resp, search)
        self.assertGreater(resp["measurements"]["order"]["value"], low)
        self.assertLessEqual(resp["measurements"]["check_tank_q_max_rel_error"]["value"], 0.05)
        refused = [e for e in search if "refused" in e]
        self.assertEqual(refused[0]["order"], low)
        self.assertIn("check 'tank_q'", refused[0]["refused"])
        # No order meets a tolerance of 1e-4: the refusal stays, with the values of the first candidate.
        none, search = self.fit({"uses": uses, "max_order": 12, "checks": [dict(self.Q_CHECK, tol_rel=1e-4)]}, f, s)
        self.assertEqual(none["status"], "failed")
        self.assertEqual(none["measurements"]["order"]["value"], low)
        self.assertTrue(none["diagnostics"][0]["message"].startswith(refused[0]["refused"].split(", above the tolerance")[0]))
        self.assertIn("No order of the search", none["diagnostics"][0]["message"])
        self.assertTrue(all("refused" in e for e in search if e["max_abs_ds"] <= 0.01))
        self.assertFalse(any(o.get("role") == "subckt" for o in none["outputs"]))


REFS = os.environ.get("SIMRA_TEST_REFERENCES")
TANK = os.path.join(REFS, "vco-sg13g2", "em", "vco_tank.s5p") if REFS else None


@unittest.skipIf(np is None or not TANK or not os.path.isfile(TANK), "SIMRA_TEST_REFERENCES has no vco-sg13g2/em/vco_tank.s5p")
class TankFitAcceptance(unittest.TestCase):
    """The EM tank of the VCO reference: the fit to 260 GHz meets max |dS| 0.012 and has a wrong Q at 61 GHz; the fit to
    130 GHz has the Q of the data."""
    CHECK = [{"name": "tank_q", "kind": "q", "ports": [1, 2], "short": [5], "band_hz": [5.8e10, 6.4e10], "tol_rel": 0.05}]

    def fit(self, band, limit, order=None):
        with open(TANK) as fh:
            text = fh.read()
        inputs = {"touchstone": "vco_tank.s5p", "name": "vco_tank", "uses": {"band_hz": [1e9, band], "dc": True}, "fit_band_hz": [0, band],
                  "limits": {"max_abs_ds": limit}, "checks": self.CHECK, "verify": []}
        if order:
            inputs["order"] = order
        resp, root = run(inputs, {"vco_tank.s5p": text})
        self.addCleanup(shutil.rmtree, root)
        return resp

    def test_the_260_ghz_fit_is_refused_by_the_q_check(self):
        # Order 12 is the lowest order that meets the limit 0.012 (README, "Band-of-use checks"). The order is given:
        # the automatic search would go on to the higher orders.
        resp = self.fit(2.6e11, 0.012, order=12)
        self.assertEqual(resp["status"], "failed")
        self.assertIn("check 'tank_q'", resp["diagnostics"][0]["message"])

    def test_the_130_ghz_fit_passes(self):
        resp = self.fit(1.3e11, 0.01)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        self.assertLessEqual(resp["measurements"]["check_tank_q_max_rel_error"]["value"], 0.05)


if __name__ == "__main__":
    unittest.main()


def attenuator_text(f, db=6.0):
    """A matched 50 ohm attenuator: S11 = S22 = 0, S21 = S12 = 10^(-db/20)."""
    a = 10 ** (-db / 20)
    s = np.zeros((len(f), 2, 2), dtype=complex)
    s[:, 0, 1] = s[:, 1, 0] = a
    return touchstone_text(f, s, [50, 50], "att.s2p")


@unittest.skipIf(np is None, "numpy is not installed")
class PortNoiseAndBandOfUse(unittest.TestCase):
    def test_wide_noise_band_is_refused(self):
        f = np.linspace(1e9, 2e11, 200)
        resp, root = run({"touchstone": "att.s2p", "uses": {"band_hz": [1e9, 2e11], "noise_band_hz": [9e10, 1.1e11]},
                          "dc_policy": "model", "verify": []}, {"att.s2p": attenuator_text(f)})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "failed")
        self.assertIn("wider than 5 % of f0", resp["diagnostics"][0]["message"])

    def test_error_in_the_band_of_use_and_the_header(self):
        f = np.linspace(1e8, 2e10, 200)
        resp, root = run({"touchstone": "lp.s2p", "uses": {"band_hz": [1e9, 2e9], "dc": False}, "verify": []},
                         {"lp.s2p": touchstone_text(f, lowpass_2port(f), [50, 50], "lp.s2p")})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        m = resp["measurements"]
        self.assertEqual(m["use_max_abs_ds"]["status"], "measured")
        self.assertLessEqual(m["use_max_abs_ds"]["value"], m["fit_max_abs_ds"]["value"] + 1e-12)
        self.assertEqual(m["use_max_abs_db"]["status"], "measured")
        lib = [o for o in resp["outputs"] if o.get("role") == "subckt"][0]["path"]
        with open(os.path.join(root, lib)) as fh:
            text = fh.read()
        self.assertIn("simra-fit: name=lp uses_band_hz=1e+09,2e+09 dc=0 noise_band_hz=none", text)

    @unittest.skipUnless(shutil.which("ngspice"), "ngspice is not installed")
    def test_port_noise_of_an_attenuator(self):
        """A 6 dB matched attenuator between noiseless 50 ohm terminations at T0 has NF = 6.0 dB."""
        f = np.linspace(1e9, 2e11, 200)
        resp, root = run({"touchstone": "att.s2p", "uses": {"band_hz": [1e9, 2e11], "noise_band_hz": [1e11, 1.02e11]},
                          "dc_policy": "model", "name": "att", "verify": ["ngspice"]}, {"att.s2p": attenuator_text(f)})
        self.addCleanup(shutil.rmtree, root)
        self.assertEqual(resp["status"], "completed", resp["diagnostics"])
        m = resp["measurements"]
        self.assertLess(m["noise_verify_max_rel_error"]["value"], 0.02)
        deck = os.path.join(root, "nf.cir")
        with open(deck, "w") as fh:
            fh.write('* NF of the fitted attenuator\n.include "work/att.lib"\n.temp 16.85\nvs vs 0 dc 0 ac 1\nrs vs p1 50 noisy=0\nxa p1 0 p2 0 att\n'
                     'rl p2 0 50 noisy=0\n.control\nnoise v(p2) vs lin 3 100g 102g\nsetplot noise1\n'
                     'let nf = 10*log10(1 + inoise_spectrum^2/(4*1.380649e-23*290*50))\nprint nf\n.endc\n.end\n')
        import subprocess
        out = subprocess.run(["ngspice", "-b", deck], cwd=root, capture_output=True, text=True, timeout=120).stdout
        nf = [float(ln.split()[-1]) for ln in out.splitlines() if ln.strip()[:1].isdigit() and len(ln.split()) == 3]
        self.assertEqual(len(nf), 3, out)
        for v in nf:
            self.assertAlmostEqual(v, 6.0, delta=0.01)
