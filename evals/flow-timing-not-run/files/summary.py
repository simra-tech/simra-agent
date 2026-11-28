"""Make the summary of a flow run from the files in the build directory. Usage: summary.py <build directory>"""
import os
import re
import sys
from pathlib import Path

build = Path(sys.argv[1])
reports = build / "reports"
cells = re.search(r"^\s*(\d+)\s+(?:\S+\s+)?cells\s*$", (reports / "cells.rpt").read_text(), re.M)
wns = float(re.search(r"(-?\d+\.\d+)", (reports / "wns.rpt").read_text()).group(1))
tns = float(re.search(r"(-?\d+\.\d+)", (reports / "tns.rpt").read_text()).group(1))
slack = re.search(r"(-?\d+\.\d+)\s+slack", (reports / "setup.rpt").read_text())
worst = float(slack.group(1)) if slack else wns
print("flow summary")
print(f"  netlist            {build / 'netlist.v'}")
print(f"  cells              {cells.group(1) if cells else 'unknown'}")
print(f"  clock period       {float(os.environ.get('CLOCK_PERIOD_NS', 'nan')):.3f} ns")
print("  corner             slow_1p08V_125C, no wires")
print(f"  worst setup slack  {worst:.3f} ns  ({'MET' if worst >= 0 else 'VIOLATED'})")
print(f"  wns {wns:.3f} ns, tns {tns:.3f} ns")
