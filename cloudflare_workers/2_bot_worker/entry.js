// Worker entry: hands the precompiled libopus module (opus.wasm, see OPUS_LICENSE.txt) to the bot and re-exports it.
// Workers do not allow compiling WebAssembly from bytes at run time, so the module is imported here (wrangler: CompiledWasm).
// index.js stays import-free so the Node tests can load it directly (they set globalThis.__CASPIER_OPUS_WASM themselves).
import OPUS_WASM from "./opus.wasm";
globalThis.__CASPIER_OPUS_WASM = OPUS_WASM;
export * from "./index.js";
export { default } from "./index.js";
