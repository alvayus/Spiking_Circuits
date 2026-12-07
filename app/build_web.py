#!/usr/bin/env python3
"""Build the web version of the Spiking circuits builder (a static site for GitHub Pages).

    python build_web.py              # writes _site/
    python build_web.py --out DIR

The site is the same page as the local application. web.js loads Pyodide (Python compiled
to WebAssembly) and runs the spiking_circuits package in the browser, so Design, Network
(with Optimise and its PyNN code), Simulate with the Ideal simulator and Power analysis work
without a server. Files are opened with the browser's file picker and downloaded when
saved; PyNN simulators and SpiNNaker are not available.
"""

import argparse
import json
import os
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.join(HERE, "spiking_circuits")
STATIC = os.path.join(PKG, "static")
DESIGNS = os.path.join(HERE, "designs")
PYODIDE_JS = "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.js"


def build(out):
    if os.path.isdir(out):
        shutil.rmtree(out)
    shutil.copytree(STATIC, os.path.join(out, "static"), ignore=shutil.ignore_patterns("index.html"))

    # the page, with Pyodide and web.js loaded before the application scripts
    with open(os.path.join(STATIC, "index.html"), encoding="utf-8") as f:
        html = f.read()
    hook = '<script src="static/util.js"></script>'
    assert hook in html, "index.html no longer loads static/util.js"
    html = html.replace(hook, f'<script src="{PYODIDE_JS}"></script>\n'
                              f'<script src="static/web.js"></script>\n{hook}')
    with open(os.path.join(out, "index.html"), "w", encoding="utf-8") as f:
        f.write(html)

    # the Python package, file by file, and the list that web.js reads
    py = os.path.join(out, "py", "spiking_circuits")
    os.makedirs(py)
    files = sorted(f for f in os.listdir(PKG) if f.endswith(".py"))
    for f in files:
        shutil.copy2(os.path.join(PKG, f), py)
    with open(os.path.join(out, "py", "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(files, f)

    # the example projects (and the designs of the papers), offered in the ▾ menu
    examples = []
    for root, _, names in sorted(os.walk(DESIGNS)):
        for n in sorted(names):
            if not n.endswith(".json"):
                continue
            rel = os.path.relpath(os.path.join(root, n), DESIGNS).replace(os.sep, "/")
            dst = os.path.join(out, "designs", rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(os.path.join(root, n), dst)
            with open(os.path.join(root, n), encoding="utf-8") as fh:
                name = json.load(fh).get("name") or n[:-5]
            examples.append(dict(file=rel, name=("Paper: " if "/" in rel else "") + name))
    with open(os.path.join(out, "designs", "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(examples, f, ensure_ascii=False)

    open(os.path.join(out, ".nojekyll"), "w").close()     # serve the files as they are
    print(f"Web version written to {out} ({len(files)} Python modules, {len(examples)} examples)")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Build the web version (GitHub Pages)")
    ap.add_argument("--out", default=os.path.join(HERE, "_site"))
    build(os.path.abspath(ap.parse_args().out))
