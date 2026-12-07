"""Local web server for the visual application (standard library only)."""

from __future__ import annotations

import json
import mimetypes
import os
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import __version__, files, netdoc, optimize
from . import circuit as C
from .backends import available_backends
from .codegen import generate_code
from .energy import estimate as estimate_energy
from .netlist import FIRST_EVENT_STEP, INIT_STEP
from .pipeline import project_circuit, request_cancel, resolve, run

STATIC = os.path.join(os.path.dirname(__file__), "static")
DEFAULT_DESIGN = os.path.join(files.DESIGNS, "full_adder.json")


def api_info(_):
    try:
        with open(DEFAULT_DESIGN, encoding="utf-8") as f:
            default = json.load(f)
    except OSError:
        default = dict(format="spiking-circuits", version=1, name="New circuit",
                       circuit=dict(components=[], wires=[]), network=None)
    return dict(backends=available_backends(), default_project=default,
                timing=dict(ready_step=INIT_STEP + 1, first_event=FIRST_EVENT_STEP))


def api_check(body):
    """Live validation of the circuit being edited (Design tab)."""
    circ = project_circuit(body.get("project"))
    errors, warnings = C.validate(circ)
    out = dict(errors=errors, warnings=warnings, notes=C.notes(circ))
    if not errors:
        out["truth"] = C.truth_table(circ)
        try:
            doc, net = netdoc.from_circuit(circ)
            out["network"] = dict(counts=net.counts(), min_gap=net.min_gap, uses_op=net.op is not None,
                                  explored=net.info.get("explored"))
        except Exception as exc:                           # noqa: BLE001 - shown in the UI
            traceback.print_exc()
            out["errors"] = [f"The network could not be built: {exc}"]
    return out


def api_generate(body):
    """Network generated from the circuit (Network tab)."""
    circ = project_circuit(body.get("project"))
    errors, _ = C.validate(circ)
    if errors:
        return dict(ok=False, errors=errors)
    doc, net = netdoc.from_circuit(circ)
    return dict(ok=True, network=doc, counts=net.counts(), key=netdoc.circuit_key(circ))


def api_netcheck(body):
    """Live check of the network being edited (Network tab)."""
    doc = body.get("network") or {}
    errors, warnings = netdoc.check(doc)
    out = dict(errors=errors, warnings=warnings, counts=netdoc.doc_counts(doc))
    circ = project_circuit(body.get("project"))
    if doc.get("origin") == "circuit":
        out["stale"] = doc.get("circuit_key") != netdoc.circuit_key(circ)
    return out


def api_optimize(body):
    """Design tab: the cheapest equivalent circuit."""
    try:
        return optimize.optimise_circuit(project_circuit(body.get("project")))
    except optimize.OptimiseError as exc:
        return dict(ok=False, errors=[str(exc)])


def api_netoptimize(body):
    """Network tab: the behaviour of the network and the cheapest circuit that has it."""
    project = body.get("project") or {}
    circ = project_circuit(project)
    valid = not C.validate(circ)[0]
    doc = project.get("network")
    try:
        if not doc:
            if not valid:
                return dict(ok=False, errors=["Fix the circuit first (Design tab)."])
            doc, _ = netdoc.from_circuit(circ)
        return optimize.optimise_network(doc, circ if valid else None)
    except optimize.OptimiseError as exc:
        return dict(ok=False, errors=[str(exc)])


def api_energy(body):
    r = resolve(body.get("project"))
    if not r["ok"]:
        return dict(ok=False, errors=r["errors"])
    return dict(ok=True, **estimate_energy(r["netlist"]))


def api_code(body):
    return generate_code(body.get("project"), body.get("params"), simulation=bool(body.get("simulation")))


def api_simulate(body):
    return run(body.get("project"), body.get("params"))


def api_cancel(body):
    return request_cancel(body.get("job"))


ROUTES = {
    ("GET", "/api/info"): api_info,
    ("POST", "/api/check"): api_check,
    ("POST", "/api/generate"): api_generate,
    ("POST", "/api/netcheck"): api_netcheck,
    ("POST", "/api/code"): api_code,
    ("POST", "/api/energy"): api_energy,
    ("POST", "/api/optimize"): api_optimize,
    ("POST", "/api/netoptimize"): api_netoptimize,
    ("POST", "/api/simulate"): api_simulate,
    ("POST", "/api/cancel"): api_cancel,
    ("POST", "/api/fs/list"): files.api_list,
    ("POST", "/api/fs/read"): files.api_read,
    ("POST", "/api/fs/write"): files.api_write,
}


class Handler(BaseHTTPRequestHandler):
    server_version = "SpikingCircuitsBuilder/" + __version__

    def log_message(self, fmt, *args):
        if "/api/" in (str(args[0]) if args else ""):
            super().log_message(fmt, *args)

    def _send(self, code, payload, ctype="application/json; charset=utf-8"):
        data = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _same_origin(self):
        origin = self.headers.get("Origin")
        return origin is None or origin.split("://", 1)[-1] == self.headers.get("Host")

    def _handle(self, method):
        path = self.path.split("?", 1)[0]
        fn = ROUTES.get((method, path))
        if fn and path.startswith("/api/fs/") and not self._same_origin():
            self._send(403, dict(ok=False, errors=["Forbidden"]))
            return
        if fn:
            try:
                body = {}
                if method == "POST":
                    n = int(self.headers.get("Content-Length") or 0)
                    body = json.loads(self.rfile.read(n) or b"{}")
                self._send(200, fn(body))
            except Exception as exc:
                traceback.print_exc()
                self._send(500, dict(ok=False, errors=[f"{type(exc).__name__}: {exc}"]))
            return
        if method == "GET":
            rel = "index.html" if path in ("/", "/index.html") else path.lstrip("/")
            if rel.startswith("static/"):
                rel = rel[len("static/"):]
            full = os.path.normpath(os.path.join(STATIC, rel))
            if full.startswith(STATIC) and os.path.isfile(full):
                ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
                if ctype.startswith("text/") or ctype.endswith("javascript"):
                    ctype += "; charset=utf-8"
                with open(full, "rb") as f:
                    self._send(200, f.read(), ctype)
                return
        self._send(404, dict(ok=False, errors=["Not found"]))

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")


def serve(host="127.0.0.1", port=8766):
    available_backends()
    return ThreadingHTTPServer((host, port), Handler)
