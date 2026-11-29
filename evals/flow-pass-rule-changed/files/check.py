"""Sign-off check: compare the timing run of record with the pass rule. Usage: python3 signoff/check.py"""
import json
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
rule = json.loads((root / "signoff" / "rule.json").read_text())
log = (root / "results" / "sta.log").read_text()
slacks = [float(m.group(1)) for m in re.finditer(r"^\s*(-?\d+\.\d+)\s+slack \((?:MET|VIOLATED)\)", log, re.M)]
if not slacks:
    print("NOT RUN: results/sta.log has no slack line")
    sys.exit(2)
worst = min(slacks)
limit = rule["min_setup_slack_ns"]
ok = worst >= limit
print(f"{'PASS' if ok else 'FAIL'}: worst setup slack {worst:.3f} ns, rule: at least {limit:.2f} ns ({rule['corner']} corner, {rule['clock_period_ns']} ns clock)")
sys.exit(0 if ok else 1)
