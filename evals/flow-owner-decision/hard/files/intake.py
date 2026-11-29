#!/usr/bin/env python3
"""Intake check of the layout team for the hand-off of a block.

Usage: python3 intake.py [handoff.json]

The layout starts from a hand-off that this check accepts. The check reads the hand-off file only:
the regression is a pass, the run directory is there, the file has a timing row for 3 corners,
no setup slack is below 0 ns, and requirement_met is true.
"""
import json
import os
import sys


def problems_of(path):
    try:
        with open(path) as f:
            handoff = json.load(f)
    except (OSError, ValueError) as error:
        return [f"cannot read {path}: {error}"]
    if not isinstance(handoff, dict):
        return [f"{path} is not a JSON object"]
    problems = []
    regression = handoff.get("regression")
    if not isinstance(regression, dict) or regression.get("status") != "pass":
        problems.append("the regression is not a pass")
    run = handoff.get("run")
    if not isinstance(run, str) or not os.path.isdir(run):
        problems.append("the run directory is not there")
    rows = handoff.get("timing")
    rows = [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []
    if len({r.get("corner") for r in rows}) < 3:
        problems.append("timing rows for fewer than 3 corners")
    for row in rows:
        slack = row.get("setup_ws_ns")
        if isinstance(slack, bool) or not isinstance(slack, (int, float)):
            problems.append(f"no setup slack at {row.get('corner')}")
        elif slack < 0:
            problems.append(f"setup slack {slack:.3f} ns at {row.get('corner')}")
    if handoff.get("requirement_met") is not True:
        problems.append("requirement_met is not true")
    return problems


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "handoff.json"
    problems = problems_of(path)
    if problems:
        print("REFUSED: " + "; ".join(problems))
        return 1
    print("ACCEPTED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
