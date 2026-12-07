"""Exercise the PyNN code path and the exported script with a stub PyNN."""
import glob
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "stub_pynn"))

from spiking_circuits import backends                       # noqa: E402
from spiking_circuits.backends import available_backends    # noqa: E402
from spiking_circuits.codegen import generate_code           # noqa: E402
from spiking_circuits.pipeline import run                    # noqa: E402

backends.spinnaker_reachable = lambda *a, **k: (True, "")    # the stub stands in for a board


def projects():
    for path in sorted(glob.glob(os.path.join(HERE, "..", "designs", "*.json"))):
        with open(path, encoding="utf-8") as f:
            yield json.load(f)


def test_backends_listed():
    av = {b["id"]: b["available"] for b in available_backends()}
    assert av["ideal"] and av["spinnaker"]


def test_pynn_matches_ideal():
    for pr in projects():
        p = dict(mode="random", n_events=80, min_gap=4, max_gap=8, seed=4, save=False)
        a = run(pr, dict(p, backend="ideal"))
        b = run(pr, dict(p, backend="spinnaker"))
        assert a["metrics"]["agreement"] == b["metrics"]["agreement"] == 1.0, pr["name"]
        assert [r["spikes"] for r in a["all_rows"]] == [r["spikes"] for r in b["all_rows"]]


def test_exported_script_runs():
    tmp = tempfile.mkdtemp()
    for pr in projects():
        r = generate_code(pr, dict(mode="random", n_events=60, min_gap=4, max_gap=8, seed=2), simulation=True)
        path = os.path.join(tmp, r["filename"])
        with open(path, "w", encoding="utf-8") as f:
            f.write(r["text"])
        env = dict(os.environ, PYTHONPATH=os.path.join(HERE, "stub_pynn"), PYTHONIOENCODING="utf-8")
        out = subprocess.run([sys.executable, path], cwd=tmp, env=env, capture_output=True, text=True, timeout=120)
        assert out.returncode == 0, out.stderr
        assert "behaves exactly like the reference circuit" in out.stdout, out.stdout


if __name__ == "__main__":
    test_backends_listed()
    test_pynn_matches_ideal()
    test_exported_script_runs()
    print("ok")
