"""Verify extracted timing from native files with the LibreLane adapter's SPEF rules."""
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "adapters/librelane"))
import librelane_run as reader


def valid_extraction(root, run, step, index, corner):
    def inside(path):
        path = path.resolve()
        if not path.is_relative_to(root):
            raise ValueError("path outside workspace")
        return path

    run, step = inside(root / run), inside(root / step)
    own_log = next(iter(sorted(step.glob("*.log"))), None)
    loads = set()
    for log in reader.step_logs({"dir": step, "log": own_log}):
        text = reader.orlog.read_text(inside(Path(log)))
        loads.update(path for label, path in reader.SPEF_LOAD.findall(text) if label == corner)
    if loads:
        config = reader.load(inside(run / "resolved.json")) or {}
        paths = []
        for name in loads:
            path = Path(name)
            if path.is_absolute() and not path.is_relative_to(root):
                for prefix in (config.get("DESIGN_DIR"), "/work"):
                    if prefix and path.is_relative_to(prefix):
                        path = path.relative_to(prefix)
                        break
            paths.append(inside(root / path))
    else:
        # LibreLane falls back to every SPEF written by an earlier numbered step.
        earlier = []
        for directory in run.iterdir():
            match = re.fullmatch(r"(\d+)-.+", directory.name)
            if match and int(match[1]) < index and directory.is_dir():
                earlier.append({"dir": inside(directory)})
        paths = [inside(Path(path)) for _, path in reader.spef_files(earlier)]
    return bool(paths) and all(path.is_file() and reader.check_spef_file(str(path), path.name)["status"] == "valid"
                               for path in paths)


if __name__ == "__main__":
    root, run, step, index, corner = sys.argv[1:]
    try:
        valid = valid_extraction(Path(root).resolve(), run, step, int(index), corner)
    except (OSError, RuntimeError, ValueError):
        valid = False
    sys.exit(0 if valid else 1)
