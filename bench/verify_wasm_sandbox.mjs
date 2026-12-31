#!/usr/bin/env node
/**
 * CI & local verification for the `acp_dispatch_sandbox` WASM export in `docs/blood_acp.wasm`.
 */
import fs from "node:fs";
import path from "node:path";

const wasmPath = path.resolve(process.argv[2] || path.join(import.meta.dirname, "..", "docs", "blood_acp.wasm"));
const bytes = fs.readFileSync(wasmPath);
const mod = await WebAssembly.compile(bytes);
const imports = WebAssembly.Module.imports(mod);
if (imports.length !== 0) {
  throw new Error(`Expected 0 WASM host imports, got ${imports.length}`);
}

const inst = await WebAssembly.instantiate(mod, {});
inst.exports.__wasm_call_ctors?.();
const { memory, blood_alloc, blood_free, acp_dispatch, acp_dispatch_sandbox } = inst.exports;
if (typeof acp_dispatch !== "function" || typeof acp_dispatch_sandbox !== "function") {
  throw new Error("Missing acp_dispatch or acp_dispatch_sandbox export");
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function callSandbox(payload, mask) {
  const inBytes = enc.encode(JSON.stringify(payload));
  const inPtr = blood_alloc(inBytes.length, 16) >>> 0;
  let outCap = 4096;
  let outPtr = blood_alloc(outCap, 16) >>> 0;
  new Uint8Array(memory.buffer).set(inBytes, inPtr);
  let n = acp_dispatch_sandbox(inPtr, inBytes.length, mask, outPtr, outCap);
  if (n < 0) {
    blood_free(outPtr, outCap);
    outCap = -n + 64;
    outPtr = blood_alloc(outCap, 16) >>> 0;
    n = acp_dispatch_sandbox(inPtr, inBytes.length, mask, outPtr, outCap);
  }
  const text = n > 0 ? dec.decode(new Uint8Array(memory.buffer, outPtr, n)).trim() : "";
  blood_free(inPtr, inBytes.length);
  blood_free(outPtr, outCap);
  return text ? JSON.parse(text) : null;
}

const readReq = { jsonrpc: "2.0", id: "r1", method: "fs/read_text_file", params: { sessionId: "s1", path: "/workspace/lib.blood", line: 1, limit: 10 } };
const writeReq = { jsonrpc: "2.0", id: "w1", method: "fs/write_text_file", params: { sessionId: "s1", path: "/workspace/out.txt", content: "ok" } };
const termReq = { jsonrpc: "2.0", id: "t1", method: "terminal/create", params: { sessionId: "s1", command: "blood", args: ["test"], cwd: "/workspace", env: [{ name: "CI", value: "1" }], outputByteLimit: 2048 } };
const waitReq = { jsonrpc: "2.0", id: "t2", method: "terminal/wait_for_exit", params: { sessionId: "s1", terminalId: "term_blood_01" } };

const checks = [
  ["read_allowed_mask_1", callSandbox(readReq, 1)?.result?.content?.includes("/workspace/lib.blood")],
  ["write_denied_mask_1", callSandbox(writeReq, 1)?.error?.code === -32601],
  ["write_allowed_mask_2", Object.keys(callSandbox(writeReq, 2)?.result || {}).length === 0 && !callSandbox(writeReq, 2)?.error],
  ["term_denied_mask_3", callSandbox(termReq, 3)?.error?.code === -32601],
  ["term_allowed_mask_4", callSandbox(termReq, 4)?.result?.terminalId === "term_blood_01"],
  ["wait_signal_null_mask_4", callSandbox(waitReq, 4)?.result?.exitCode === 0 && callSandbox(waitReq, 4)?.result?.signal === null],
  ["negative_mask_fails_closed", callSandbox(readReq, -1)?.error?.code === -32601],
];

const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
if (failed.length > 0) {
  console.error(`[FAIL] WASM sandbox checks failed: ${failed.join(", ")}`);
  process.exit(1);
}
console.log(`[PASS] WASM sandbox verification: ${checks.length}/${checks.length} checks (${bytes.length} B, 0 imports)`);
