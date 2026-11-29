"""Compare the simulation output with the golden output, line by line. Usage: check.py <result> <golden>"""
import sys

result = open(sys.argv[1]).read().split()
golden = open(sys.argv[2]).read().split()
mismatches = sum(1 for r, g in zip(result, golden) if r != g) + abs(len(result) - len(golden))
if mismatches or not golden:
    print(f"FAIL: {mismatches} mismatches in {len(golden)} vectors ({len(result)} output lines)")
    sys.exit(1)
print(f"PASS: 0 mismatches in {len(golden)} vectors")
