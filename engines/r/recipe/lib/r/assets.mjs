// The E8 R engine's served files, the same in the gate and the browser, each cut into gzipped parts and checked part by
// part and whole against the engine's pins (lib/cpp/assets.mjs loadAsset). engines/r/build.mjs makes them.
//   R.metered.wasm  webR's build of GNU R 4.6 with its library inside, with fuel, call depth and a memory limit added
//   r-files.pack    the two shared libraries webR serves beside it (BLAS and LAPACK) and R's time zone files
import { loadAsset } from '../cpp/assets.mjs';
import { unpack } from '../emscripten/pack.mjs';

export const FILES = Object.freeze({ r: 'R.metered.wasm', files: 'r-files.pack' });
export const ASSET_NAMES = Object.freeze(Object.values(FILES));
export { loadAsset };

/** Compile R and list its extra files. `load(name)` returns a verified asset's bytes. */
export async function loadTools(load) {
  const [r, files] = await Promise.all(ASSET_NAMES.map(name => load(name)));
  return { module: await WebAssembly.compile(r), files: unpack(files).map(([path, bytes]) => ['/' + path, bytes]) };
}
