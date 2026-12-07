#!/usr/bin/env python3
"""Start the Spiking circuits builder.

    python run_app.py            # opens http://127.0.0.1:8766 in the browser
    python run_app.py --port 9000 --no-browser
"""

import argparse
import os
import sys
import threading
import webbrowser

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from spiking_circuits.server import serve  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description="Spiking circuits builder: digital circuits as spiking neural networks (PyNN)")
    ap.add_argument("--port", type=int, default=8766)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    httpd = serve(args.host, args.port)
    url = f"http://{args.host}:{args.port}/"
    print(f"Spiking circuits builder running at {url}  (Ctrl+C to quit)")
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
        httpd.server_close()


if __name__ == "__main__":
    main()
