import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { performance } from "node:perf_hooks";

const wasmPath = path.resolve(process.argv[2] || "docs/blood_acp.wasm");
const iterations = Number(process.argv[3] || 10000);
const wasmBytes = fs.readFileSync(wasmPath);
const gzipBytes = zlib.gzipSync(wasmBytes, { level: 9 });
const brotliBytes = zlib.brotliCompressSync(wasmBytes);

const tCompileStart = performance.now();
const mod = await WebAssembly.compile(wasmBytes);
const compileMs = performance.now() - tCompileStart;
const imports = WebAssembly.Module.imports(mod);

const tInstStart = performance.now();
const inst = await WebAssembly.instantiate(mod, {});
if (inst.exports.__wasm_call_ctors) {
  inst.exports.__wasm_call_ctors();
}
const instantiateMs = performance.now() - tInstStart;

const { memory, blood_alloc, blood_free, acp_dispatch } = inst.exports;
const enc = new TextEncoder();
const dec = new TextDecoder();

function dispatchWasm(lineText) {
  const inBytes = enc.encode(lineText);
  const outCap = 4096;
  const inPtr = blood_alloc(inBytes.length || 1, 16) >>> 0;
  const outPtr = blood_alloc(outCap, 16) >>> 0;
  try {
    new Uint8Array(memory.buffer).set(inBytes, inPtr);
    const ret = acp_dispatch(inPtr, inBytes.length, outPtr, outCap);
    if (ret <= 0) return "";
    return dec.decode(new Uint8Array(memory.buffer, outPtr, ret));
  } finally {
    blood_free(inPtr, inBytes.length || 1);
    blood_free(outPtr, outCap);
  }
}

const frames = {
  initialize: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: false },
        terminal: true,
      },
      clientInfo: { name: "zed-bench", version: "0.200" },
    },
  }),
  "session/new": JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    method: "session/new",
    params: { cwd: "/workspace/demo", mcpServers: [] },
  }),
  "session/prompt": JSON.stringify({
    jsonrpc: "2.0",
    id: 3,
    method: "session/prompt",
    params: {
      sessionId: "sess_blood_01",
      prompt: [{ type: "text", text: "ping from Blood WASM" }],
    },
  }),
  "session/cancel": JSON.stringify({
    jsonrpc: "2.0",
    method: "session/cancel",
    params: { sessionId: "sess_blood_01" },
  }),
  malformed: "{not valid json-rpc",
};

// Measure 15-run cold start from raw WASM bytes -> compile -> instantiate -> first `initialize` JSON reply
async function measureWasmColdStartToInit(runs = 15) {
  const initBytes = enc.encode(frames.initialize);
  const samples = [];
  for (let r = 0; r < runs + 1; r++) {
    const t0 = performance.now();
    const m = await WebAssembly.compile(wasmBytes);
    const instance = await WebAssembly.instantiate(m, {});
    if (instance.exports.__wasm_call_ctors) instance.exports.__wasm_call_ctors();
    const ex = instance.exports;
    const inPtr = ex.blood_alloc(initBytes.length, 16) >>> 0;
    const outPtr = ex.blood_alloc(4096, 16) >>> 0;
    new Uint8Array(ex.memory.buffer).set(initBytes, inPtr);
    const n = ex.acp_dispatch(inPtr, initBytes.length, outPtr, 4096);
    const reply = dec.decode(new Uint8Array(ex.memory.buffer, outPtr, n));
    ex.blood_free(inPtr, initBytes.length);
    ex.blood_free(outPtr, 4096);
    const elapsed = performance.now() - t0;
    const parsed = JSON.parse(reply);
    if (!parsed.result || parsed.id !== 1) throw new Error(`Unexpected WASM cold-start reply: ${reply}`);
    if (r > 0) samples.push(elapsed);
  }
  samples.sort((a, b) => a - b);
  return {
    runs,
    p50_ms: Number(samples[Math.floor(runs * 0.5)].toFixed(2)),
    mean_ms: Number((samples.reduce((s, v) => s + v, 0) / runs).toFixed(2)),
    min_ms: Number(samples[0].toFixed(2)),
    max_ms: Number(samples[runs - 1].toFixed(2)),
  };
}

const coldStartInit = await measureWasmColdStartToInit(15);

// Warmup
for (let i = 0; i < 500; i++) {
  for (const payload of Object.values(frames)) {
    dispatchWasm(payload);
  }
}

const results = {};
for (const [name, payload] of Object.entries(frames)) {
  const lats = new Float64Array(iterations);
  let sampleOutBytes = 0;
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const a = performance.now();
    const out = dispatchWasm(payload);
    lats[i] = (performance.now() - a) * 1000; // microseconds
    if (i === 0) sampleOutBytes = enc.encode(out).length;
  }
  const totalMs = performance.now() - t0;
  lats.sort();
  results[name] = {
    iterations,
    input_bytes: enc.encode(payload).length,
    output_bytes: sampleOutBytes,
    total_ms: Number(totalMs.toFixed(2)),
    frames_per_sec: Math.round(iterations / (totalMs / 1000)),
    mean_us: Number(((totalMs * 1000) / iterations).toFixed(2)),
    p50_us: Number(lats[Math.floor(iterations * 0.5)].toFixed(2)),
    p95_us: Number(lats[Math.floor(iterations * 0.95)].toFixed(2)),
    p99_us: Number(lats[Math.floor(iterations * 0.99)].toFixed(2)),
  };
}

console.log(
  JSON.stringify(
    {
      wasm_file: path.basename(wasmPath),
      raw_bytes: wasmBytes.length,
      raw_kib: Number((wasmBytes.length / 1024).toFixed(1)),
      gzip_bytes: gzipBytes.length,
      gzip_kib: Number((gzipBytes.length / 1024).toFixed(1)),
      brotli_bytes: brotliBytes.length,
      brotli_kib: Number((brotliBytes.length / 1024).toFixed(1)),
      host_imports: imports.length,
      compile_ms: Number(compileMs.toFixed(2)),
      instantiate_ms: Number(instantiateMs.toFixed(2)),
      cold_start_to_first_initialize_15_runs: coldStartInit,
      runtime: `Node ${process.version} (${process.platform}/${process.arch})`,
      benchmarks: results,
    },
    null,
    2
  )
);
