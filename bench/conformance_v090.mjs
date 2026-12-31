#!/usr/bin/env node
/**
 * v0.9.0 WASM + PathJail + Capability Sandbox conformance suite (`15/15` checks).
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
const { memory, blood_alloc, blood_free, acp_dispatch, acp_dispatch_sandbox, acp_check_jail } = inst.exports;
if (typeof acp_dispatch !== "function" || typeof acp_dispatch_sandbox !== "function" || typeof acp_check_jail !== "function") {
  throw new Error("Missing one or more v0.9.0 exports (acp_dispatch, acp_dispatch_sandbox, acp_check_jail)");
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function callExport(fn, inputStr, extraArg = null) {
  const inBytes = enc.encode(inputStr);
  const inPtr = blood_alloc(inBytes.length || 1, 16) >>> 0;
  let outCap = 4096;
  let outPtr = blood_alloc(outCap, 16) >>> 0;
  new Uint8Array(memory.buffer).set(inBytes, inPtr);
  let n = extraArg === null
    ? fn(inPtr, inBytes.length, outPtr, outCap)
    : fn(inPtr, inBytes.length, extraArg, outPtr, outCap);
  if (n < 0) {
    blood_free(outPtr, outCap);
    outCap = -n + 64;
    outPtr = blood_alloc(outCap, 16) >>> 0;
    n = extraArg === null
      ? fn(inPtr, inBytes.length, outPtr, outCap)
      : fn(inPtr, inBytes.length, extraArg, outPtr, outCap);
  }
  const text = n > 0 ? dec.decode(new Uint8Array(memory.buffer, outPtr, n)).trim() : "";
  blood_free(inPtr, inBytes.length || 1);
  blood_free(outPtr, outCap);
  return text ? JSON.parse(text) : null;
}

const checkJail = (obj) => callExport(acp_check_jail, typeof obj === "string" ? obj : JSON.stringify(obj));
const callSandbox = (obj, mask) => callExport(acp_dispatch_sandbox, JSON.stringify(obj), mask);

const checks = [
  ["jail_allows_nested", checkJail({ root: "/workspace", path: "/workspace/src/lib.blood" })?.allowed === true],
  ["jail_normalizes_dot", checkJail({ root: "/workspace", path: "/workspace/./src/../lib.blood" })?.resolved === "/workspace/lib.blood"],
  ["jail_blocks_dotdot_escape", checkJail({ root: "/workspace", path: "/workspace/../../etc/passwd" })?.allowed === false],
  ["jail_blocks_sibling_prefix", checkJail({ root: "/workspace", path: "/workspace-evil/secret.txt" })?.allowed === false],
  ["jail_blocks_backslash", checkJail({ root: "/workspace", path: "/workspace\\..\\secret" })?.allowed === false],
  ["jail_blocks_relative", checkJail({ root: "/workspace", path: "relative/file.txt" })?.allowed === false],
  ["jail_blocks_root_slash", checkJail({ root: "/", path: "/etc/passwd" })?.allowed === false],
  ["jail_rejects_malformed", checkJail("{bad json")?.code === -32700],
  [
    "sandbox_fs_read_jail_escape_blocked_even_when_cap_on",
    callSandbox({ jsonrpc: "2.0", id: "j1", method: "fs/read_text_file", params: { sessionId: "s1", path: "/workspace/../../etc/passwd" } }, 7)?.error?.code === -32601,
  ],
  [
    "sandbox_fs_write_prefix_escape_blocked_even_when_cap_on",
    callSandbox({ jsonrpc: "2.0", id: "j2", method: "fs/write_text_file", params: { sessionId: "s1", path: "/workspace-evil/pwn.txt", content: "x" } }, 7)?.error?.code === -32601,
  ],
  [
    "sandbox_terminal_cwd_escape_blocked_even_when_cap_on",
    callSandbox({ jsonrpc: "2.0", id: "j3", method: "terminal/create", params: { sessionId: "s1", command: "blood", cwd: "/etc" } }, 7)?.error?.code === -32601,
  ],
  [
    "sandbox_fs_read_inside_jail_allowed",
    callSandbox({ jsonrpc: "2.0", id: "j4", method: "fs/read_text_file", params: { sessionId: "s1", path: "/workspace/lib.blood" } }, 1)?.result?.content?.includes("/workspace/lib.blood"),
  ],
  [
    "sandbox_write_denied_when_readonly_mask",
    callSandbox({ jsonrpc: "2.0", id: "j5", method: "fs/write_text_file", params: { sessionId: "s1", path: "/workspace/out.txt", content: "ok" } }, 1)?.error?.code === -32601,
  ],
  [
    "dispatch_server_version_090",
    callExport(acp_dispatch, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } }))?.result?.agentInfo?.version === "0.9.0",
  ],
  ["zero_imports_verified", imports.length === 0],
];

const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
if (failed.length > 0) {
  console.error(`[FAIL] v0.9.0 WASM & PathJail conformance failed: ${failed.join(", ")}`);
  process.exit(1);
}
console.log(`[PASS] v0.9.0 WASM & PathJail conformance: ${checks.length}/${checks.length} checks (${bytes.length} B, 0 imports)`);
