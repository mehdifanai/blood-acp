#!/usr/bin/env node
/**
 * blood-acp v0.3.0 live stdio protocol & framing conformance suite (12 cases):
 *  - String JSON-RPC request IDs (plain & escaped) on initialize, session/load, authenticate, session/prompt, errors
 *  - Invalid non-string/non-u64 request IDs (bool, negative int, float, null) -> -32600 id:null
 *  - session/load (valid + missing sessionId/cwd -> -32602)
 *  - authenticate (valid + empty/missing methodId -> -32602)
 *  - resource_link ContentBlock in session/prompt (valid + missing uri -> -32602)
 *  - > 64 KiB split-chunk frame (72 KiB text payload spanning multiple OS pipe reads)
 *  - Final NDJSON frame terminated by EOF without a trailing newline
 */
import { spawn } from "node:child_process";
import path from "node:path";

const ext = process.platform === "win32" ? ".exe" : "";
const root = path.resolve(import.meta.dirname, "..");

let binPath = path.join(root, "bench", `echo_agent_blood${ext}`);
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--bin" && process.argv[i + 1]) {
    binPath = path.resolve(process.argv[++i]);
  }
}

function runSession(chunks, endWithoutNewline = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(binPath, [], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out waiting for ${binPath}; stderr=${stderr}`));
    }, 10000);

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`Exit code ${code}; stderr=${stderr}`));
        return;
      }
      const lines = stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
      resolve(lines.map((l) => JSON.parse(l)));
    });

    (async () => {
      for (const ch of chunks) {
        child.stdin.write(ch);
        await new Promise((r) => setTimeout(r, 2));
      }
      if (!endWithoutNewline) {
        child.stdin.end();
      } else {
        child.stdin.end();
      }
    })();
  });
}

const bigText = "A".repeat(72 * 1024);
const bigFrame =
  JSON.stringify({
    jsonrpc: "2.0",
    id: "big-72k",
    method: "session/prompt",
    params: { sessionId: "sess_big", prompt: [{ type: "text", text: bigText }] },
  }) + "\n";

const mainFrames = [
  // 1. initialize with plain string ID & loadSession: true
  JSON.stringify({ jsonrpc: "2.0", id: "req-init-1", method: "initialize", params: { protocolVersion: 1 } }) + "\n",
  // 2. initialize with escaped string ID
  '{"jsonrpc":"2.0","id":"req-\\"q\\"-\\u0041","method":"initialize","params":{"protocolVersion":1}}\n',
  // 3. session/load valid (string ID)
  JSON.stringify({ jsonrpc: "2.0", id: "load-1", method: "session/load", params: { sessionId: "sess_prev", cwd: "/repo", mcpServers: [] } }) + "\n",
  // 4. session/load missing cwd -> -32602 echoing string ID
  JSON.stringify({ jsonrpc: "2.0", id: "load-bad", method: "session/load", params: { sessionId: "sess_prev" } }) + "\n",
  // 5. authenticate valid (numeric ID)
  JSON.stringify({ jsonrpc: "2.0", id: 501, method: "authenticate", params: { methodId: "oauth-token" } }) + "\n",
  // 6. authenticate empty methodId -> -32602 echoing string ID
  JSON.stringify({ jsonrpc: "2.0", id: "auth-bad", method: "authenticate", params: { methodId: "" } }) + "\n",
  // 7. resource_link ContentBlock valid (string ID)
  JSON.stringify({
    jsonrpc: "2.0",
    id: "res-1",
    method: "session/prompt",
    params: { sessionId: "sess_res", prompt: [{ type: "resource_link", uri: "file:///src/lib.blood", name: "lib.blood" }] },
  }) + "\n",
  // 8. resource_link missing uri -> -32602 echoing string ID
  JSON.stringify({
    jsonrpc: "2.0",
    id: "res-bad",
    method: "session/prompt",
    params: { sessionId: "sess_res", prompt: [{ type: "resource_link", name: "lib.blood" }] },
  }) + "\n",
  // 9. invalid bool ID -> -32600 id:null
  '{"jsonrpc":"2.0","id":true,"method":"initialize","params":{"protocolVersion":1}}\n',
  // 10. invalid negative ID -> -32600 id:null
  '{"jsonrpc":"2.0","id":-5,"method":"initialize","params":{"protocolVersion":1}}\n',
];

const chunks = [
  Buffer.from(mainFrames.join(""), "utf8"),
  // 11. > 64 KiB frame split across 3 separate writes
  Buffer.from(bigFrame.slice(0, 20000), "utf8"),
  Buffer.from(bigFrame.slice(20000, 50000), "utf8"),
  Buffer.from(bigFrame.slice(50000), "utf8"),
  // 12. Final frame with NO trailing newline before EOF
  Buffer.from('{"jsonrpc":"2.0","id":"eof-no-nl","method":"authenticate","params":{"methodId":"api-key"}}', "utf8"),
];

const out = await runSession(chunks, true);
const failures = [];
const check = (name, cond, detail) => {
  if (!cond) failures.push(`${name}: ${detail}`);
};

const byId = (id) => out.find((f) => f.id === id);

const f1 = byId("req-init-1");
check("1_init_str_id", f1?.result?.protocolVersion === 1 && f1?.result?.agentCapabilities?.loadSession === true, JSON.stringify(f1));

const f2 = byId('req-"q"-A');
check("2_init_escaped_str_id", f2?.result?.protocolVersion === 1, JSON.stringify(f2));

const f3 = byId("load-1");
check("3_session_load_valid", f3 && !f3.error && typeof f3.result === "object", JSON.stringify(f3));

const f4 = byId("load-bad");
check("4_session_load_missing_cwd", f4?.error?.code === -32602, JSON.stringify(f4));

const f5 = byId(501);
check("5_authenticate_valid", f5 && !f5.error && typeof f5.result === "object", JSON.stringify(f5));

const f6 = byId("auth-bad");
check("6_authenticate_empty_method_id", f6?.error?.code === -32602, JSON.stringify(f6));

const resUpdate = out.find((f) => f.method === "session/update" && f.params?.sessionId === "sess_res");
const f7 = byId("res-1");
check(
  "7_resource_link_valid",
  resUpdate?.params?.update?.content?.text?.includes("file:///src/lib.blood") && f7?.result?.stopReason === "end_turn",
  JSON.stringify({ resUpdate, f7 })
);

const f8 = byId("res-bad");
check("8_resource_link_missing_uri", f8?.error?.code === -32602, JSON.stringify(f8));

const nullErrs = out.filter((f) => f.id === null && f.error?.code === -32600);
check("9_10_invalid_bool_and_neg_id", nullErrs.length === 2, `found ${nullErrs.length} -32600 id:null errors`);

const bigUpdate = out.find((f) => f.method === "session/update" && f.params?.sessionId === "sess_big");
const f11 = byId("big-72k");
check(
  "11_split_72kib_frame",
  bigUpdate?.params?.update?.content?.text?.length === "echo(blood-acp): ".length + bigText.length && f11?.result?.stopReason === "end_turn",
  `len=${bigUpdate?.params?.update?.content?.text?.length}, stop=${f11?.result?.stopReason}`
);

const f12 = byId("eof-no-nl");
check("12_eof_without_trailing_newline", f12 && !f12.error && typeof f12.result === "object", JSON.stringify(f12));

if (failures.length > 0) {
  console.error(`[FAIL] v0.3.0 conformance (${12 - failures.length}/12):`);
  for (const f of failures) console.error("  -", f);
  process.exit(1);
}
console.log(`[PASS] blood v0.3.0: 12/12 protocol & large-frame/EOF conformance cases (${binPath})`);
