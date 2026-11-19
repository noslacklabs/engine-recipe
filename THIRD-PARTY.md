# Third-party engines served by the site

Besides Icarus Verilog (see `NOTICE`), the browser runtime stages these components. They are
not built from this repository; the site installs the pinned published packages and verifies
each file's SHA-256 before serving it.

## Yosys (WebAssembly build)

- **Component:** `yosys` compiled to WebAssembly, served as `yosys/gen/bundle.js`,
  `yosys/gen/yosys-resources.0.tar`, `yosys/gen/yosys.core*.wasm` (the 71.5 MiB core is
  served gzipped).
- **Version:** `0.71.1284` via the npm package `@yowasp/yosys`
  (SHA-512 integrity `sha512-sEqbe2F1XgBk/pkykD8YBAF1/3BvyT6DgeJjzZEubo+piXAkFq/ih9WmXuplrpXtTQ6iHkQg6BbBxBgZYFfHWg==`).
- **License:** ISC.
- **Upstream source:** <https://github.com/YosysHQ/yosys>
- **WebAssembly build source:** <https://github.com/YoWASP/yosys>
  (YoWASP project: <https://yowasp.org/>)
- **Copyright notice (from Yosys `COPYING`):**
  ```
  ISC License
  Copyright (C) 2012 - 2026 Claire Xenia Wolf <claire@yosyshq.com>

  Permission to use, copy, modify, and/or distribute this software for any
  purpose with or without fee is hereby granted, provided that the above
  copyright notice and this permission notice appear in all copies.

  THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
  WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
  MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
  ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
  WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
  ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
  OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
  ```
- **Changes:** none to the Yosys source. The package is the published YoWASP build; the site
  only gzips the core WASM for transfer.

## YoWASP (WebAssembly packaging runtime)

- **Component:** the `@yowasp/runtime` JavaScript runtime bundled into
  `@yowasp/yosys`'s `gen/bundle.js`.
- **License:** ISC (as declared by the published packages).
- **Source:** <https://github.com/YoWASP/runtime> and <https://github.com/YoWASP/runtime-js>

## Pyodide

- **Component:** the Python runtime served as `pyodide/pyodide.mjs`, `pyodide/pyodide.asm.mjs`,
  `pyodide/pyodide.asm.wasm`, `pyodide/python_stdlib.zip` and `pyodide/pyodide-lock.json`.
- **Version:** `314.0.8` (Python 3.14.2), npm package `pyodide`
  (SHA-512 integrity `sha512-74Wq1kXOC+CCEzAfxuRAO701nAcCMLjf8NrwvWpu8S41dVMXwXmLQ05dYB+F4e46AdnGo0oq7YHSVUpHsoarLQ==`).
- **License:** Mozilla Public License 2.0 (MPL-2.0). The bundled CPython standard library is
  under the Python Software Foundation License 2.0.
- **Source:** <https://github.com/pyodide/pyodide> (Pyodide) and
  <https://github.com/python/cpython> (CPython).
- **Changes:** none. The files are the published npm package, byte for byte.
- MPL-2.0 is file-level copyleft: the source of these unmodified files is the tagged Pyodide
  release for version 314.0.8.

## NumPy wheel

- **Component:** `pyodide/numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl`, fetched
  from the Pyodide 314.0.8 distribution and pinned by SHA-256.
- **License:** BSD-3-Clause, plus bundled components under 0BSD, MIT, Zlib and CC0-1.0
  (the wheel's `.dist-info/licenses/` directory contains all notices). The BSD-3-Clause text:
  ```
  Copyright (c) 2005-2025, NumPy Developers.
  All rights reserved.

  Redistribution and use in source and binary forms, with or without
  modification, are permitted provided that the following conditions are
  met:

      * Redistributions of source code must retain the above copyright
         notice, this list of conditions and the following disclaimer.

      * Redistributions in binary form must reproduce the above
         copyright notice, this list of conditions and the following
         disclaimer in the documentation and/or other materials provided
         with the distribution.

      * Neither the name of the NumPy Developers nor the names of any
         contributors may be used to endorse or promote products derived
         from this software without specific prior written permission.

  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
  "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
  LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
  A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
  OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
  SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
  LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
  DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
  THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
  (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
  OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
  ```
- **Source:** <https://github.com/numpy/numpy>, built for Pyodide by the Pyodide project.
- **Changes:** none.

## Not covered here

- **Surfer** (EUPL-1.2, <https://gitlab.com/surfer-project/surfer>) is used only by the
  development spike's waveform harness, not served by the app. If the app starts serving it,
  add its license and source here.
- The Icarus engine and this recipe are covered by `LICENSE` and `NOTICE`.
