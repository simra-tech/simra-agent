#!/usr/bin/env python3
"""Make the log fixtures of this directory from the decks in decks/, with the ngspice adapter and real ngspice.

Usage: make_logs.py [<output directory>] [<name> ...]

Each decks/<name>.spice gives <name>.log: work/ngspice.log of the operation "simulate" on the deck, as the adapter
runs it. The default output directory is this directory; without names, every deck runs. Run it where ngspice is on
PATH, for example in the environment image. README.md names the ngspice version of the stored files.
"""

import os
from pathlib import Path
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import ngspice_adapter as adapter  # noqa: E402


def main(argv):
    out = argv[1] if len(argv) > 1 else HERE
    decks = os.path.join(HERE, "decks")
    names = argv[2:] or sorted(n[:-len(".spice")] for n in os.listdir(decks) if n.endswith(".spice"))
    for name in names:
        work = tempfile.mkdtemp()
        try:
            response = adapter.simulate({"contract": adapter.CONTRACT, "experiment": name, "operation": "simulate",
                                         "root": decks, "work_dir": work, "inputs": {"deck": name + ".spice"}})
            log = Path(work) / "ngspice.log"
            target = Path(out) / (name + ".log")
            if name == "meas-no-control":
                text = log.read_text()
                start = text.index("  Measurements for Transient Analysis")
                end = text.index("Total analysis time", start)
                target.write_text(text[start:end].rstrip() + "\n\nStack = 0 bytes.\n")
            else:
                shutil.copyfile(log, target)
            print("{}.log: status {}".format(name, response["status"]))
        finally:
            shutil.rmtree(work)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
