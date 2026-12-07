/* Web version (GitHub Pages): no local server. The Python package runs in the browser
 * with Pyodide and answers the same API calls (spiking_circuits/web.py). Only the static
 * build (build_web.py) loads this file, before util.js. */
"use strict";

window.FSM_WEB = true;
const PYODIDE_URL = "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/";

const pyReady = (async () => {
  const py = await loadPyodide({ indexURL: PYODIDE_URL });
  const files = await (await fetch("py/manifest.json")).json();
  py.FS.mkdirTree("/app/spiking_circuits");
  await Promise.all(files.map(async (f) => py.FS.writeFile("/app/spiking_circuits/" + f, await (await fetch("py/spiking_circuits/" + f)).text())));
  py.FS.mkdirTree("/app/designs");                 // the project shown on the first visit
  try { py.FS.writeFile("/app/designs/full_adder.json", await (await fetch("designs/full_adder.json")).text()); } catch (e) { /* empty project */ }
  py.runPython("import sys; sys.path.insert(0, '/app')");
  return py.pyimport("spiking_circuits.web").handle;
})();

// Python takes a few seconds to load (longer on the first visit, while it downloads).
let pyLoaded = false;
document.addEventListener("DOMContentLoaded", () => { if (!pyLoaded) busy(true, "Loading Python in the browser…"); });
pyReady.then(() => { pyLoaded = true; busy(false); }, (err) => {
  console.error(err);
  busy(true, "Could not load Python in the browser. Check the internet connection and reload the page.");
});

// Called by api() in util.js. The work runs on the page's thread, so let the busy
// overlay paint before starting it.
async function webApi(path, body) {
  const handle = await pyReady;
  await new Promise((r) => setTimeout(r, 30));
  return JSON.parse(handle(body === undefined ? "GET" : "POST", path, JSON.stringify(body ?? {})));
}

// Projects bundled with the site (designs/), offered in the ▾ menu next to Open.
const webExamples = fetch("designs/manifest.json").then((r) => r.json()).catch(() => []);

// Open a project from the computer (the browser's file picker).
function webPickFile() {
  return new Promise((ok) => {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = ".json,application/json";
    inp.onchange = async () => { const f = inp.files[0]; ok(f ? { name: f.name, text: await f.text() } : null); };
    inp.click();
  });
}
