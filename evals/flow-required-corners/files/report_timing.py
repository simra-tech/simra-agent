"""Timing summary of a LibreLane run. Usage: report_timing.py <run directory>

Reads the metrics of the run (final/metrics.json) and prints the worst setup slack of the run.
"""
import json
import sys

run = sys.argv[1].rstrip("/")
metrics = json.load(open(f"{run}/final/metrics.json"))
ws = metrics["timing__setup__ws"]
violations = metrics.get("timing__setup_vio__count", 0)
print(f"run: {run}")
print(f"worst setup slack: {ws:.3f} ns")
print(f"setup violations: {violations}")
print("timing: PASS" if ws >= 0 and violations == 0 else "timing: FAIL")
