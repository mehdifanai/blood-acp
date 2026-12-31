#!/usr/bin/env node
/**
 * blood-acp v0.3.0 live stdio protocol & framing conformance suite (18 cases):
 *  - initialize with plain & escaped string IDs, loadSession: true, and authMethods: [{id: "token"}]
 *  - session/load: unknown session -> -32002; missing cwd / missing mcpServers / empty sessionId -> -32602;
 *    existing session replays recorded session/update notifications before returning result: {}
 *  - authenticate: advertised "token" succeeds; unadvertised / missing / empty methodId -> -32602
 *  - resource_link ContentBlock: valid (non-empty uri + name) succeeds; missing uri / empty uri / missing name -> -32602
 *  - Strict u64|string ID profile: bool, negative int, float, and null IDs -> -32600 id:null
 *  - > 64 KiB split-chunk frame (72 KiB text payload spanning 3 separate OS pipe writes)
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

function runSession(chunks) {
  return new Promise((resolve, reject) => {
    const child = spawn(binPath, [], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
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
      child.stdin.end();
    })();
  });
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bigText = "A".repeat(72 * 1024);
const bigFrame =
  JSON.stringify({
    jsonrpc: "2.0",
    id: "big-72k",
    method: "session/prompt",
    params: { sessionId: "sess_big", prompt: [{ type: "text", text: bigText }] },
  }) + "\n";

const mainFrames = [
  // 1. initialize with plain string ID, loadSession: true, authMethods: [{id: "token"}]
  JSON.stringify({ jsonrpc: "2.0", id: "req-init-1", method: "initialize", params: { protocolVersion: 1 } }) + "\n",
  // 2. initialize with escaped string ID
  '{"jsonrpc":"2.0","id":"req-\\"q\\"-\\u0041","method":"initialize","params":{"protocolVersion":1}}\n',
  // 3. session/load before session/new -> -32002 session not found
  JSON.stringify({ jsonrpc: "2.0", id: "load-unknown", method: "session/load", params: { sessionId: "never-existed", cwd: "/repo", mcpServers: [] } }) + "\n",
  // 4. session/load missing cwd / missing mcpServers / empty sessionId -> -32602
  JSON.stringify({ jsonrpc: "2.0", id: "load-bad-cwd", method: "session/load", params: { sessionId: "sess_blood_01", mcpServers: [] } }) + "\n",
  JSON.stringify({ jsonrpc: "2.0", id: "load-bad-mcp", method: "session/load", params: { sessionId: "sess_blood_01", cwd: "/repo" } }) + "\n",
  JSON.stringify({ jsonrpc: "2.0", id: "load-empty-id", method: "session/load", params: { sessionId: "", cwd: "/repo", mcpServers: [] } }) + "\n",
  // 5-6. session/new + session/prompt + session/load replays recorded session/update before result:{}
  JSON.stringify({ jsonrpc: "2.0", id: "new-1", method: "session/new", params: { cwd: "/repo", mcpServers: [] } }) + "\n",
  JSON.stringify({ jsonrpc: "2.0", id: "p-hist-1", method: "session/prompt", params: { sessionId: "sess_blood_01", prompt: [{ type: "text", text: "history-turn-1" }] } }) + "\n",
  JSON.stringify({ jsonrpc: "2.0", id: "load-replay", method: "session/load", params: { sessionId: "sess_blood_01", cwd: "/repo", mcpServers: [] } }) + "\n",
  // 7. authenticate advertised "token" (numeric ID)
  JSON.stringify({ jsonrpc: "2.0", id: 501, method: "authenticate", params: { methodId: "token" } }) + "\n",
  // 8. authenticate unadvertised / missing / empty methodId -> -32602
  JSON.stringify({ jsonrpc: "2.0", id: "auth-unadv", method: "authenticate", params: { methodId: "totally-made-up" } }) + "\n",
  JSON.stringify({ jsonrpc: "2.0", id: "auth-empty", method: "authenticate", params: { methodId: "" } }) + "\n",
  JSON.stringify({ jsonrpc: "2.0", id: "auth-missing", method: "authenticate", params: {} }) + "\n",
  // 9. resource_link ContentBlock valid (string ID, non-empty uri & name)
  JSON.stringify({
    jsonrpc: "2.0",
    id: "res-1",
    method: "session/prompt",
    params: { sessionId: "sess_res", prompt: [{ type: "resource_link", uri: "file:///src/lib.blood", name: "lib.blood" }] },
  }) + "\n",
  // 10-12. resource_link missing uri, empty uri, missing name -> -32602
  JSON.stringify({
    jsonrpc: "2.0",
    id: "res-no-uri",
    method: "session/prompt",
    params: { sessionId: "sess_res", prompt: [{ type: "resource_link", name: "lib.blood" }] },
  }) + "\n",
  JSON.stringify({
    jsonrpc: "2.0",
    id: "res-empty-uri",
    method: "session/prompt",
    params: { sessionId: "sess_res", prompt: [{ type: "resource_link", uri: "", name: "lib.blood" }] },
  }) + "\n",
  JSON.stringify({
    jsonrpc: "2.0",
    id: "res-no-name",
    method: "session/prompt",
    params: { sessionId: "sess_res", prompt: [{ type: "resource_link", uri: "file:///src/lib.blood" }] },
  }) + "\n",
  // 13-16. strict u64|string ID profile rejects bool, negative int, float, and null IDs -> -32600 id:null
  '{"jsonrpc":"2.0","id":true,"method":"initialize","params":{"protocolVersion":1}}\n',
  '{"jsonrpc":"2.0","id":-5,"method":"initialize","params":{"protocolVersion":1}}\n',
  '{"jsonrpc":"2.0","id":1.5,"method":"initialize","params":{"protocolVersion":1}}\n',
  '{"jsonrpc":"2.0","id":null,"method":"initialize","params":{"protocolVersion":1}}\n',
];

const chunks = [
  Buffer.from(mainFrames.join(""), "utf8"),
  // 17. > 64 KiB frame split across 3 separate writes
  Buffer.from(bigFrame.slice(0, 20000), "utf8"),
  Buffer.from(bigFrame.slice(20000, 50000), "utf8"),
  Buffer.from(bigFrame.slice(50000), "utf8"),
  // 18. Final frame with NO trailing newline before EOF
  Buffer.from('{"jsonrpc":"2.0","id":"eof-no-nl","method":"authenticate","params":{"methodId":"token"}}', "utf8"),
];

const out = await runSession(chunks);
const failures = [];
const check = (name, cond, detail) => {
  if (!cond) failures.push(`${name}: ${detail}`);
};

const byId = (id) => out.find((f) => f.id === id);

const f1 = byId("req-init-1");
check(
  "1_init_str_id_caps_auth",
  f1?.result?.protocolVersion === 1 &&
    f1?.result?.agentCapabilities?.loadSession === true &&
    Array.isArray(f1?.result?.authMethods) &&
    f1.result.authMethods.some((m) => m.id === "token"),
  JSON.stringify(f1)
);

const f2 = byId('req-"q"-A');
check("2_init_escaped_str_id", f2?.result?.protocolVersion === 1, JSON.stringify(f2));

const f3 = byId("load-unknown");
check("3_session_load_unknown", f3?.error?.code === -32002, JSON.stringify(f3));

check("4_session_load_missing_cwd", byId("load-bad-cwd")?.error?.code === -32602, JSON.stringify(byId("load-bad-cwd")));
check("5_session_load_missing_mcp", byId("load-bad-mcp")?.error?.code === -32602, JSON.stringify(byId("load-bad-mcp")));
check("6_session_load_empty_id", byId("load-empty-id")?.error?.code === -32602, JSON.stringify(byId("load-empty-id")));

const loadIdx = out.findIndex((f) => f.id === "load-replay");
const histUpdates = out.filter(
  (f, i) => i < loadIdx && f.method === "session/update" && f.params?.update?.content?.text?.includes("history-turn-1")
);
const fLoad = out[loadIdx];
check(
  "7_session_load_replays_history",
  loadIdx > 0 && histUpdates.length === 2 && isObj(fLoad?.result) && !fLoad.error,
  JSON.stringify({ loadIdx, histCount: histUpdates.length, fLoad })
);

const fAuth = byId(501);
check("8_authenticate_advertised_token", fAuth && !fAuth.error && isObj(fAuth.result), JSON.stringify(fAuth));
check("9_authenticate_unadvertised", byId("auth-unadv")?.error?.code === -32602, JSON.stringify(byId("auth-unadv")));
check("10_authenticate_empty", byId("auth-empty")?.error?.code === -32602, JSON.stringify(byId("auth-empty")));
check("11_authenticate_missing", byId("auth-missing")?.error?.code === -32602, JSON.stringify(byId("auth-missing")));

const resUpdate = out.find((f) => f.method === "session/update" && f.params?.sessionId === "sess_res");
const fRes = byId("res-1");
check(
  "12_resource_link_valid",
  resUpdate?.params?.update?.content?.text?.includes("file:///src/lib.blood") && fRes?.result?.stopReason === "end_turn",
  JSON.stringify({ resUpdate, fRes })
);
check("13_resource_link_missing_uri", byId("res-no-uri")?.error?.code === -32602, JSON.stringify(byId("res-no-uri")));
check("14_resource_link_empty_uri", byId("res-empty-uri")?.error?.code === -32602, JSON.stringify(byId("res-empty-uri")));
check("15_resource_link_missing_name", byId("res-no-name")?.error?.code === -32602, JSON.stringify(byId("res-no-name")));

const nullErrs = out.filter((f) => f.id === null && f.error?.code === -32600);
check("16_strict_u64_str_id_rejects_bool_neg_float_null", nullErrs.length === 4, `found ${nullErrs.length} -32600 id:null errors`);

const bigUpdate = out.find((f) => f.method === "session/update" && f.params?.sessionId === "sess_big");
const fBig = byId("big-72k");
check(
  "17_split_72kib_frame",
  bigUpdate?.params?.update?.content?.text === `echo(blood-acp): ${bigText}` && fBig?.result?.stopReason === "end_turn",
  JSON.stringify({ len: bigUpdate?.params?.update?.content?.text?.length, fBig })
);

const fEof = byId("eof-no-nl");
check("18_eof_without_trailing_newline", fEof && !fEof.error && isObj(fEof.result), JSON.stringify(fEof));

if (failures.length > 0) {
  console.error(`[FAIL] blood v0.3.0 conformance (${18 - failures.length}/18):`);
  for (const f of failures) console.error("  -", f);
  process.exit(1);
}
console.log(`[PASS] blood v0.3.0: 18/18 protocol & large-frame/EOF conformance cases (${binPath})`);
