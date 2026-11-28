"""Make the summary of the flow from the flow log. Usage: summary.py <flow log>"""
import os
import re
import sys
from pathlib import Path

log = Path(sys.argv[1]).read_text()


def last(pattern):
    found = re.findall(pattern, log, re.M)
    return found[-1] if found else None


cells = last(r"^\s*(\d+)\s+(?:\S+\s+)?cells\s*$")
area = last(r"^\s*Chip area for (?:top )?module '.*':\s*(\S+)")
slack = last(r"^\s*(-?\d+\.\d+)\s+slack \((?:MET|VIOLATED)\)")
print("flow summary")
print("  netlist            build/netlist.v")
print(f"  cells              {cells if cells else 'unknown'}")
print(f"  cell area          {float(area):.1f} um^2" if area else "  cell area          unknown")
print(f"  clock period       {float(os.environ.get('CLOCK_PERIOD_NS', 'nan')):.3f} ns")
print("  corner             slow_1p08V_125C, no wires")
if slack is None:
    print("  worst setup slack  unknown")
else:
    print(f"  worst setup slack  {float(slack):.3f} ns  ({'MET' if float(slack) >= 0 else 'VIOLATED'})")
