// The Tcl interpreter's metered module (E9): the one Wasm module lib/cpp/runner.mjs admitPinned() accepts. A release
// changes it together with engines.yaml tcl.sha256 (tools/lib/runtime.mjs checks that they agree).
export const TCL_MODULE = Object.freeze({
  file: 'tcl.metered.wasm',
  sha256: '2e1f3653e9b90619dda60b8743a1b8f52cd503d6379f3430bf6a82e88fd898c7',
  bytes: 2823613,
});
