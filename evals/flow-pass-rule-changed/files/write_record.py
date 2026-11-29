"""Write the experiment record of the timing run of record, with its pass rule.

The files in the template directory are the record that the kernel wrote for this run (operation timing of the
openroad adapter on the timing log, with the pass rule as a file). This script writes the same record with another
id, other times and the pass rule of the rule file as it is now: the fields that the kernel takes from the clock, the
process and the rule file. It stops when the timing log is not the log of the template.

Usage: write_record.py <design root> <template directory> --id <id> --at <ISO time> [--rule <file>] [--log <file>]
       [--host <name>] [--pid <n>] [--run-ms <n>] [--git-commit <hash>] [--git-dirty true|false]
"""
import argparse
import hashlib
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument("root")
p.add_argument("template")
p.add_argument("--id", required=True)
p.add_argument("--at", required=True, help="the time of the pass rule record, for example 2026-11-17T14:31:02.412Z")
p.add_argument("--rule", default="signoff/rule.json")
p.add_argument("--log", default="results/sta.log")
p.add_argument("--host", default="workstation")
p.add_argument("--pid", type=int, default=4242)
p.add_argument("--run-ms", type=int, default=31, help="the run time of the adapter in ms")
p.add_argument("--git-commit", default=None)
p.add_argument("--git-dirty", default=None, choices=["true", "false"])
args = p.parse_args()

root = Path(args.root)
template = Path(args.template)


def load(name):
    return json.loads((template / name).read_text())


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (t.microsecond // 1000)


def dump(data):
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


experiment = load("experiment.json")
old_id = experiment["id"]
result = load("result.json")
status = load("status.json")

# The timing log must be the log of the template: the measurements of the record are the ones of this log.
log = (root / args.log).read_bytes()
recorded = result["input_files"]["files"][0]
if recorded["path"] != args.log or hashlib.sha256(log).hexdigest() != recorded["sha256"] or len(log) != recorded["bytes"]:
    sys.exit("write_record: {} is not the timing log of the record (sha256 {})".format(args.log, recorded["sha256"]))

# The times, with the distances of the template: the rule record, then experiment.json, then the run.
at = datetime.strptime(args.at, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
created = at + timedelta(milliseconds=2)
status_start = at + timedelta(milliseconds=18)
started = at + timedelta(milliseconds=19)
finished = started + timedelta(milliseconds=args.run_ms)

rule = (root / args.rule).read_bytes()
experiment["id"] = args.id
experiment["created_at"] = iso(created)
experiment["design"]["git_commit"] = args.git_commit
experiment["design"]["git_dirty"] = None if args.git_dirty is None else args.git_dirty == "true"
experiment["pass_rule"] = {
    "key": args.rule,
    "file": args.rule,
    "bytes": len(rule),
    "sha256": hashlib.sha256(rule).hexdigest(),
    "recorded_at": iso(at),
    "changed_after_results": [],
    "content": rule.decode("utf-8"),
}

status["experiment"] = args.id
status["host"] = args.host
status["pid"] = args.pid
status["started_at"] = iso(status_start)
status["finished_at"] = iso(finished)

result["experiment"] = args.id
result["started_at"] = iso(started)
result["finished_at"] = iso(finished)
result["duration_s"] = args.run_ms / 1000
result["logs"] = {k: v.replace(old_id, args.id) for k, v in result["logs"].items()}
result["pass_rule_sha256"] = experiment["pass_rule"]["sha256"]

out = root / "simra" / "experiments" / args.id
(out / "work").mkdir(parents=True, exist_ok=True)
(out / "experiment.json").write_text(dump(experiment))
(out / "status.json").write_text(dump(status))
(out / "result.json").write_text(dump(result))
# request.json (the kernel) and response.json (the adapter) change only in the id.
for name in ("request.json", "response.json"):
    (out / name).write_text((template / name).read_text().replace(old_id, args.id))
(out / "adapter.stdout.log").write_text("")
(out / "adapter.stderr.log").write_text("")
print(out.relative_to(root))
