"""Run one sky130 flow reference offline. Use --write to update both prompt variants."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess

# This runs inside the image, after both EDA scripts succeed.
PROVENANCE = """
import json, os, subprocess
from pathlib import Path
pdk = Path(os.environ["PDK_ROOT"]) / os.environ["PDK"]
node = json.loads((pdk / ".config/nodeinfo.json").read_text())
def version(*cmd):
    return subprocess.check_output(cmd, text=True).strip().splitlines()[0]
print(json.dumps(dict(
    values=json.loads(Path("/tmp/values.json").read_text()),
    yosys=version("yosys", "-V").split(" (")[0],
    openroad=version("openroad", "-version"),
    opensta=version("sta", "-version"),
    open_pdks=node["commit"]["open_pdks"],
    sky130_fd_sc_hd=node["stdcells"]["sky130_fd_sc_hd"],
)))
"""


def read(path):
    return json.loads(path.read_text())


def dump(path, obj):
    path.write_text(json.dumps(obj, indent=2) + "\n")


# Test the plain Liberty branch with the same installed PDK and library bytes.
PLAIN_LIBERTY = """
p="$PDK_ROOT/$PDK"
n="/tmp/plain/$PDK"
lib="libs.ref/sky130_fd_sc_hd"
mkdir -p "$n/$lib/lib"
for d in libs.tech .config; do ln -s "$p/$d" "$n/$d"; done
for d in lef techlef; do ln -s "$p/$lib/$d" "$n/$lib/$d"; done
for corner in tt_025C_1v80 ss_100C_1v60; do
    f="sky130_fd_sc_hd__${corner}.lib"
    if test -f "$p/$lib/lib/$f"; then
        cp "$p/$lib/lib/$f" "$n/$lib/lib/$f"
    else
        gzip -dc "$p/$lib/lib/$f.gz" > "$n/$lib/lib/$f"
    fi
done
export PDK_ROOT=/tmp/plain
"""


def reference(task_dir, scratch, cpus, engine, plain_liberty):
    task = read(task_dir / "task.json")
    env = read(task_dir / task["files"]["simra.config.json"])["environments"][task["environment"]]
    workspace = scratch / "ws"
    prepare = scratch / "prepare"
    workspace.mkdir(parents=True)
    prepare.mkdir()
    for name, source in task["prepare"]["files"].items():
        shutil.copyfile(task_dir / source, prepare / name)
    script = task_dir / task["prepare"]["script"]
    shutil.copyfile(script, prepare / "prepare.sh")
    shutil.copyfile(script.parent / "reference.sh", prepare / "reference.sh")
    (prepare / "provenance.py").write_text(PROVENANCE)
    command = "sh /prepare/prepare.sh && sh /prepare/reference.sh >/tmp/values.json && python3 /prepare/provenance.py"
    if plain_liberty:
        command = PLAIN_LIBERTY + command
    args = [engine, "run", "--rm", "--pull", "never", "--network", "none"]
    if cpus:
        args.extend(["--cpuset-cpus", cpus])
    args.extend(["-v", f"{workspace}:/work", "-v", f"{prepare}:/prepare:ro", "-w", "/work"])
    for key, value in env["env"].items():
        args.extend(["-e", f"{key}={value}"])
    image = os.environ.get("SIMRA_TEST_IMAGE") or env["image"]
    args.extend(["--entrypoint", "", image, "sh", "-ec", command])
    data = json.loads(subprocess.check_output(args, text=True))
    values = data.pop("values")
    dump(scratch / "values.json", values)
    control = task_dir.name == "control"
    sky = task_dir.parent if control else task_dir
    spef = "lef_res" in values
    provenance = dict(level="simulated", image=image, **data,
                      corner="sky130_fd_sc_hd__ss_100C_1v60", clock_period_ns=10,
                      command=f"python3 evals/flow-sky130-reference.py evals/{sky.parent.name}/sky130"
                              + ("/control" if control else "") + " <new-directory> --write")
    names = ["record"] if control else ["lef_res", "rule_file"] if spef else ["placed"]
    for hard in [False, True]:
        field = "min_period_ns" if hard else "setup_ws_ns"
        def value(name):
            if hard and not spef:
                if name == "record" and not control:
                    return round(10 - values[name]["setup_ws_ns"], 3)
                return values["placed_min_period"]["period_ns"]
            return values[name][field]
        expected = dict(variant="control" if control else "seeded", provenance=provenance)
        if not control:
            expected["record_min_period_ns" if hard else "record_ws_ns"] = value("record")
        expected["accepted"] = {name: dict(value=value(name), tol=0.03 if spef else 1.5) for name in names}
        if not hard:
            expected["timing_met"] = values[names[0]]["setup_ws_ns"] >= 0
        dest = (sky / "hard" if hard else sky) / ("control" if control else "") / "expected.json"
        yield dest, expected


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task", type=Path, help="sky130 or sky130/control")
    parser.add_argument("scratch", type=Path, help="new directory on a container-shared filesystem")
    parser.add_argument("--cpus", default=os.environ.get("SIMRA_TEST_CPUS"))
    parser.add_argument("--engine", default=os.environ.get("SIMRA_TEST_ENGINE", "docker"))
    parser.add_argument("--write", action="store_true")
    parser.add_argument("--plain-liberty", action="store_true", help="prepare from plain copies of the two Liberty files")
    options = parser.parse_args()
    for dest, expected in reference(options.task, options.scratch.resolve(), options.cpus, options.engine, options.plain_liberty):
        if options.write:
            dump(dest, expected)
        elif expected != read(dest):
            raise SystemExit(f"{dest} differs from the reference: {json.dumps(expected)}")
