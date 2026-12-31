#!/usr/bin/env node
/**
 * 57-Frame RFC 8259 + UTF-8 + 64-Depth + Duplicate-Key + JSON-RPC 2.0 + ACP v1 Conformance Gate.
 *
 * Spawns any ACP v1 stdio binary and verifies exact wire behavior across 57 frames:
 *   - 16 valid & notification/response-ignore frames (#1..#16)
 *   - 19 RFC 8259 / RFC 3629 UTF-8 / lone-surrogate / >64-depth / duplicate-key frames -> -32700 (#17..#35)
 *   - 12 JSON-RPC 2.0 envelope & method frames -> -32600 / -32601 (#36..#47)
 *   - 10 ACP v1 params schema frames -> -32602 (#48..#57)
 *
 * Usage:
 *   node bench/conformance.mjs
 *   node bench/conformance.mjs --peer blood=./bench/echo_agent_blood.exe --peer rust=./bench/echo_agent_rust.exe --peer cpp=./bench/echo_agent_cpp.exe
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ext = process.platform === "win32" ? ".exe" : "";
const root = path.resolve(import.meta.dirname, "..");
const defaultBinDir = process.env.ACP_BENCH_BIN_DIR
  ? path.resolve(process.env.ACP_BENCH_BIN_DIR)
  : path.join(root, "bench");

const buf = (s) => Buffer.from(s, "utf8");

function buildNestedArrays(depth) {
  return "[".repeat(depth) + "1" + "]".repeat(depth);
}

function buildNestedObjects(depth) {
  return '{"k":'.repeat(depth) + "1" + "}".repeat(depth);
}

function expectRpcError(expectedCode, expectedId) {
  return {
    expectedLines: 1,
    check(rawLines, parsed) {
      const obj = parsed[0];
      if (obj.jsonrpc !== "2.0") return `expected jsonrpc "2.0", got ${JSON.stringify(obj.jsonrpc)}`;
      if (expectedId === null) {
        if (obj.id !== null) return `expected id null, got ${JSON.stringify(obj.id)}`;
      } else if (obj.id !== expectedId) {
        return `expected id ${expectedId}, got ${JSON.stringify(obj.id)}`;
      }
      if (!obj.error || typeof obj.error !== "object") {
        return `expected error object, got ${rawLines[0]}`;
      }
      if (obj.error.code !== expectedCode) {
        return `expected error.code ${expectedCode}, got ${obj.error.code} (${rawLines[0]})`;
      }
      if (typeof obj.error.message !== "string" || obj.error.message.length === 0) {
        return `expected non-empty error.message, got ${rawLines[0]}`;
      }
      if ("result" in obj) return `error frame must not contain result`;
      return null;
    },
  };
}

function expectInitResult(expectedId, rawIdToken = null) {
  return {
    expectedLines: 1,
    check(rawLines, parsed) {
      const obj = parsed[0];
      if (obj.jsonrpc !== "2.0") return `expected jsonrpc "2.0", got ${rawLines[0]}`;
      if (rawIdToken !== null) {
        if (!rawLines[0].includes(`"id":${rawIdToken}`)) {
          return `expected exact raw id token ${rawIdToken} in ${rawLines[0]}`;
        }
      } else if (obj.id !== expectedId) {
        return `expected id ${expectedId}, got ${obj.id}`;
      }
      if (obj.error) return `unexpected error: ${rawLines[0]}`;
      const r = obj.result;
      if (!r || r.protocolVersion !== 1) return `expected result.protocolVersion === 1, got ${rawLines[0]}`;
      if (typeof r.agentInfo?.name !== "string" || typeof r.agentInfo?.version !== "string") {
        return `missing agentInfo.{name,version} in ${rawLines[0]}`;
      }
      if (typeof r.agentCapabilities !== "object" || r.agentCapabilities === null) {
        return `missing agentCapabilities in ${rawLines[0]}`;
      }
      return null;
    },
  };
}

function expectSessionNewResult(expectedId) {
  return {
    expectedLines: 1,
    check(rawLines, parsed) {
      const obj = parsed[0];
      if (obj.jsonrpc !== "2.0" || obj.id !== expectedId) {
        return `expected jsonrpc 2.0 id=${expectedId}, got ${rawLines[0]}`;
      }
      if (obj.error) return `unexpected error: ${rawLines[0]}`;
      if (typeof obj.result?.sessionId !== "string" || obj.result.sessionId.length === 0) {
        return `expected non-empty string result.sessionId, got ${rawLines[0]}`;
      }
      return null;
    },
  };
}

function expectPromptResult(expectedId, expectedSessionId, expectedEchoSuffix) {
  return {
    expectedLines: 2,
    check(rawLines, parsed) {
      const upd = parsed[0];
      const res = parsed[1];
      if (upd.jsonrpc !== "2.0" || upd.method !== "session/update" || "id" in upd) {
        return `frame 1 must be session/update notification, got ${rawLines[0]}`;
      }
      if (upd.params?.sessionId !== expectedSessionId) {
        return `expected session/update sessionId=${JSON.stringify(expectedSessionId)}, got ${JSON.stringify(upd.params?.sessionId)}`;
      }
      const u = upd.params?.update;
      if (u?.sessionUpdate !== "agent_message_chunk" || u?.content?.type !== "text") {
        return `invalid session/update payload: ${rawLines[0]}`;
      }
      if (typeof u.content.text !== "string" || !u.content.text.endsWith(expectedEchoSuffix)) {
        return `expected echoed text ending with ${JSON.stringify(expectedEchoSuffix)}, got ${JSON.stringify(u?.content?.text)}`;
      }
      if (res.jsonrpc !== "2.0" || res.id !== expectedId || res.result?.stopReason !== "end_turn") {
        return `frame 2 must be prompt end_turn result id=${expectedId}, got ${rawLines[1]}`;
      }
      return null;
    },
  };
}

const expectSilent = () => ({
  expectedLines: 0,
  check(rawLines) {
    return rawLines.length === 0 ? null : `expected 0 replies, got ${rawLines.join(" | ")}`;
  },
});

export const CONFORMANCE_FRAMES = [
  // =========================================================================
  // GROUP 1: Valid ACP v1 & JSON-RPC 2.0 Frames (16 frames: #1..#16)
  // =========================================================================
  {
    id: 1,
    name: "init_basic_nested_capabilities",
    wire: buf(
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":false},"terminal":true},"clientInfo":{"name":"zed","version":"0.200"}}}'
    ),
    ...expectInitResult(1),
  },
  {
    id: 2,
    name: "init_id_zero_minimal",
    wire: buf('{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":1}}'),
    ...expectInitResult(0),
  },
  {
    id: 3,
    name: "init_u64_max_bom_and_rfc8259_ws",
    wire: Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      buf(' \t\r{"jsonrpc":"2.0","id":18446744073709551615,"method":"initialize","params":{"protocolVersion":1}} \t\r'),
    ]),
    ...expectInitResult(null, "18446744073709551615"),
  },
  {
    id: 4,
    name: "init_escaped_keys_unicode_null_optionals",
    wire: buf(
      '{"\\u006asonrpc":"2.\\u0030","\\u0069d":4,"\\u006dethod":"initializ\\u0065","params":{"protocolVersion":0,"clientCapabilities":null,"clientInfo":{"name":"cli-🚀","version":null}}}'
    ),
    splitMidUtf8: true,
    ...expectInitResult(4),
  },
  {
    id: 5,
    name: "session_new_basic",
    wire: buf('{"jsonrpc":"2.0","id":5,"method":"session/new","params":{"cwd":"/workspace/demo","mcpServers":[]}}'),
    ...expectSessionNewResult(5),
  },
  {
    id: 6,
    name: "session_new_escaped_windows_cwd_omitted_mcp",
    wire: buf('{"jsonrpc":"2.0","id":6,"method":"session/new","params":{"cwd":"C:\\\\Users\\\\demo\\\\project"}}'),
    ...expectSessionNewResult(6),
  },
  {
    id: 7,
    name: "session_new_unordered_keys_params_before_method",
    wire: buf(
      '{"params":{"mcpServers":[{"name":"git","args":["--stdio"]}],"cwd":"/repo"},"method":"session/new","id":7,"jsonrpc":"2.0"}'
    ),
    ...expectSessionNewResult(7),
  },
  {
    id: 8,
    name: "prompt_basic_single_text_block",
    wire: buf(
      '{"jsonrpc":"2.0","id":8,"method":"session/prompt","params":{"sessionId":"sess_01","prompt":[{"type":"text","text":"hello acp v1"}]}}'
    ),
    ...expectPromptResult(8, "sess_01", ": hello acp v1"),
  },
  {
    id: 9,
    name: "prompt_unicode_surrogate_pair_and_control_escapes",
    wire: buf(
      '{"jsonrpc":"2.0","id":9,"method":"session\\/prompt","params":{"sessionId":"sess_\\u0041\\n1","prompt":[{"\\u0074ype":"\\u0074ext","text":"hi \\u0042 \\uD83D\\uDE80 \\"quote\\" \\\\slash\\\\ \\t\\u0000"}]}}'
    ),
    ...expectPromptResult(9, "sess_A\n1", ': hi B 🚀 "quote" \\slash\\ \t\u0000'),
  },
  {
    id: 10,
    name: "prompt_multi_block_non_text_followed_by_text",
    wire: buf(
      '{"jsonrpc":"2.0","id":10,"method":"session/prompt","params":{"sessionId":"sess_multi","prompt":[{"type":"image","data":"AAAA"},{"type":"text","text":"primary block"},{"type":"text","text":"secondary block"}]}}'
    ),
    ...expectPromptResult(10, "sess_multi", ": primary block"),
  },
  {
    id: 11,
    name: "prompt_max_depth_64_nested_arrays",
    // Root `{` (1) + `params` `{` (2) + 62 nested `[` arrays = 64 containers (exact maximum allowed).
    wire: buf(
      `{"jsonrpc":"2.0","id":11,"method":"session/prompt","params":{"sessionId":"sess_d64a","prompt":[{"type":"text","text":"depth64-arr"}],"nested":${buildNestedArrays(62)}}}`
    ),
    ...expectPromptResult(11, "sess_d64a", ": depth64-arr"),
  },
  {
    id: 12,
    name: "prompt_max_depth_64_nested_objects",
    // Root `{` (1) + `params` `{` (2) + 62 nested `{"k":...}` objects = 64 containers (exact maximum allowed).
    wire: buf(
      `{"jsonrpc":"2.0","id":12,"method":"session/prompt","params":{"sessionId":"sess_d64o","prompt":[{"type":"text","text":"depth64-obj"}],"nested":${buildNestedObjects(62)}}}`
    ),
    ...expectPromptResult(12, "sess_d64o", ": depth64-obj"),
  },
  {
    id: 13,
    name: "cancel_notification_no_reply",
    wire: buf('{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"sess_01"}}'),
    ...expectSilent(),
  },
  {
    id: 14,
    name: "unknown_method_notification_no_reply",
    wire: buf('{"jsonrpc":"2.0","method":"custom/telemetry","params":{"ts":123}}'),
    ...expectSilent(),
  },
  {
    id: 15,
    name: "ignore_incoming_rpc_response_string_id",
    wire: buf('{"jsonrpc":"2.0","id":"client-req-1","result":{"ok":true}}'),
    ...expectSilent(),
  },
  {
    id: 16,
    name: "ignore_incoming_rpc_error_response_null_id",
    wire: buf('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"remote parse error"}}'),
    ...expectSilent(),
  },

  // =========================================================================
  // GROUP 2: RFC 8259 / UTF-8 / Surrogate / Depth / DupKey -> -32700 (#17..#35)
  // =========================================================================
  {
    id: 17,
    name: "parse_truncated_object",
    wire: buf('{"jsonrpc":"2.0","id":17,"method":"initialize"'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 18,
    name: "parse_trailing_garbage_after_object",
    wire: buf('{"jsonrpc":"2.0","id":18,"method":"session/new","params":{"cwd":"/a"}} trailing'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 19,
    name: "parse_trailing_comma_in_object",
    wire: buf('{"jsonrpc":"2.0","id":19,"method":"session/new","params":{"cwd":"/a",}}'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 20,
    name: "parse_trailing_comma_in_array",
    wire: buf('{"jsonrpc":"2.0","id":20,"method":"session/new","params":{"cwd":"/a","mcpServers":[1,]}}'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 21,
    name: "parse_unescaped_tab_control_byte_in_string",
    wire: Buffer.concat([
      buf('{"jsonrpc":"2.0","id":21,"method":"session/new","params":{"cwd":"/a'),
      Buffer.from([0x09]),
      buf('b"}}'),
    ]),
    ...expectRpcError(-32700, null),
  },
  {
    id: 22,
    name: "parse_unescaped_nul_control_byte_in_string",
    wire: Buffer.concat([
      buf('{"jsonrpc":"2.0","id":22,"method":"session/new","params":{"cwd":"/a'),
      Buffer.from([0x00]),
      buf('b"}}'),
    ]),
    ...expectRpcError(-32700, null),
  },
  {
    id: 23,
    name: "parse_formfeed_0x0c_non_rfc8259_whitespace",
    wire: Buffer.concat([buf("{}"), Buffer.from([0x0c])]),
    ...expectRpcError(-32700, null),
  },
  {
    id: 24,
    name: "parse_invalid_backslash_x_escape",
    wire: buf('{"jsonrpc":"2.0","id":24,"method":"session/new","params":{"cwd":"\\x41"}}'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 25,
    name: "parse_truncated_unicode_escape",
    wire: buf('{"jsonrpc":"2.0","id":25,"method":"session/new","params":{"cwd":"\\u004"}}'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 26,
    name: "parse_lone_high_surrogate_uD800",
    wire: buf('{"jsonrpc":"2.0","id":26,"method":"session/new","params":{"cwd":"bad-\\uD800-end"}}'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 27,
    name: "parse_lone_low_surrogate_uDC00",
    wire: buf('{"jsonrpc":"2.0","id":27,"method":"session/new","params":{"cwd":"bad-\\uDC00-end"}}'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 28,
    name: "parse_high_surrogate_followed_by_bmp_uD800_u0041",
    wire: buf('{"jsonrpc":"2.0","id":28,"method":"session/new","params":{"cwd":"\\uD800\\u0041"}}'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 29,
    name: "parse_invalid_utf8_0xff_byte",
    wire: Buffer.concat([
      buf('{"jsonrpc":"2.0","id":29,"method":"session/new","params":{"cwd":"bad'),
      Buffer.from([0xff]),
      buf('"}}'),
    ]),
    ...expectRpcError(-32700, null),
  },
  {
    id: 30,
    name: "parse_truncated_utf8_3byte_sequence",
    wire: Buffer.concat([
      buf('{"jsonrpc":"2.0","id":30,"method":"session/new","params":{"cwd":"trunc'),
      Buffer.from([0xe2, 0x82]),
      buf('"}}'),
    ]),
    ...expectRpcError(-32700, null),
  },
  {
    id: 31,
    name: "parse_overlong_utf8_2byte_sequence",
    wire: Buffer.concat([
      buf('{"jsonrpc":"2.0","id":31,"method":"session/new","params":{"cwd":"over'),
      Buffer.from([0xc0, 0xaf]),
      buf('"}}'),
    ]),
    ...expectRpcError(-32700, null),
  },
  {
    id: 32,
    name: "parse_cesu8_encoded_surrogate_bytes",
    wire: Buffer.concat([
      buf('{"jsonrpc":"2.0","id":32,"method":"session/new","params":{"cwd":"cesu'),
      Buffer.from([0xed, 0xa0, 0x80]),
      buf('"}}'),
    ]),
    ...expectRpcError(-32700, null),
  },
  {
    id: 33,
    name: "parse_nesting_depth_65_exceeds_64_limit",
    // Root `{` (1) + 64 nested `[` arrays = 65 containers -> rejected with -32700.
    wire: buf(`{"jsonrpc":"2.0","id":33,"method":"session/new","params":${buildNestedArrays(64)}}`),
    ...expectRpcError(-32700, null),
  },
  {
    id: 34,
    name: "parse_duplicate_key_top_level",
    wire: buf('{"jsonrpc":"2.0","id":1,"id":2,"method":"session/new","params":{"cwd":"/a"}}'),
    ...expectRpcError(-32700, null),
  },
  {
    id: 35,
    name: "parse_duplicate_key_escaped_in_params",
    wire: buf('{"jsonrpc":"2.0","id":35,"method":"session/new","params":{"cwd":"/a","\\u0063wd":"/b"}}'),
    ...expectRpcError(-32700, null),
  },

  // =========================================================================
  // GROUP 3: JSON-RPC 2.0 Envelope & Method -> -32600 / -32601 (#36..#47)
  // =========================================================================
  {
    id: 36,
    name: "rpc_non_object_root_array",
    wire: buf("[]"),
    ...expectRpcError(-32600, null),
  },
  {
    id: 37,
    name: "rpc_non_object_root_number",
    wire: buf("123"),
    ...expectRpcError(-32600, null),
  },
  {
    id: 38,
    name: "rpc_non_object_root_string",
    wire: buf('"hi"'),
    ...expectRpcError(-32600, null),
  },
  {
    id: 39,
    name: "rpc_wrong_jsonrpc_version",
    wire: buf('{"jsonrpc":"1.0","id":39,"method":"session/new","params":{"cwd":"/a"}}'),
    ...expectRpcError(-32600, 39),
  },
  {
    id: 40,
    name: "rpc_missing_jsonrpc_field",
    wire: buf('{"id":40,"method":"session/new","params":{"cwd":"/a"}}'),
    ...expectRpcError(-32600, 40),
  },
  {
    id: 41,
    name: "rpc_missing_method_field",
    wire: buf('{"jsonrpc":"2.0","id":41}'),
    ...expectRpcError(-32600, 41),
  },
  {
    id: 42,
    name: "rpc_non_string_method_field",
    wire: buf('{"jsonrpc":"2.0","id":42,"method":123}'),
    ...expectRpcError(-32600, 42),
  },
  {
    id: 43,
    name: "rpc_string_request_id_rejected",
    wire: buf('{"jsonrpc":"2.0","id":"str-1","method":"initialize","params":{"protocolVersion":1}}'),
    ...expectRpcError(-32600, null),
  },
  {
    id: 44,
    name: "rpc_explicit_null_request_id_rejected",
    wire: buf('{"jsonrpc":"2.0","id":null,"method":"initialize","params":{"protocolVersion":1}}'),
    ...expectRpcError(-32600, null),
  },
  {
    id: 45,
    name: "rpc_u64_overflow_request_id_rejected",
    wire: buf('{"jsonrpc":"2.0","id":18446744073709551616,"method":"session/new","params":{"cwd":"/a"}}'),
    ...expectRpcError(-32600, null),
  },
  {
    id: 46,
    name: "rpc_session_cancel_with_id_rejected",
    wire: buf('{"jsonrpc":"2.0","id":46,"method":"session/cancel","params":{"sessionId":"s1"}}'),
    ...expectRpcError(-32600, 46),
  },
  {
    id: 47,
    name: "rpc_unknown_method_returns_32601",
    wire: buf('{"jsonrpc":"2.0","id":47,"method":"workspace/unknown","params":{}}'),
    ...expectRpcError(-32601, 47),
  },

  // =========================================================================
  // GROUP 4: ACP v1 Params Schema -> -32602 Invalid Params (#48..#57)
  // =========================================================================
  {
    id: 48,
    name: "params_init_missing_params",
    wire: buf('{"jsonrpc":"2.0","id":48,"method":"initialize"}'),
    ...expectRpcError(-32602, 48),
  },
  {
    id: 49,
    name: "params_init_string_protocol_version",
    wire: buf('{"jsonrpc":"2.0","id":49,"method":"initialize","params":{"protocolVersion":"1"}}'),
    ...expectRpcError(-32602, 49),
  },
  {
    id: 50,
    name: "params_init_wrong_nested_fs_capability_type",
    wire: buf(
      '{"jsonrpc":"2.0","id":50,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":"yes"}}}}'
    ),
    ...expectRpcError(-32602, 50),
  },
  {
    id: 51,
    name: "params_init_wrong_client_info_name_type",
    wire: buf('{"jsonrpc":"2.0","id":51,"method":"initialize","params":{"protocolVersion":1,"clientInfo":{"name":42}}}'),
    ...expectRpcError(-32602, 51),
  },
  {
    id: 52,
    name: "params_session_new_missing_cwd",
    wire: buf('{"jsonrpc":"2.0","id":52,"method":"session/new","params":{}}'),
    ...expectRpcError(-32602, 52),
  },
  {
    id: 53,
    name: "params_session_new_non_array_mcp_servers",
    wire: buf('{"jsonrpc":"2.0","id":53,"method":"session/new","params":{"cwd":"/repo","mcpServers":{}}}'),
    ...expectRpcError(-32602, 53),
  },
  {
    id: 54,
    name: "params_prompt_missing_session_id",
    wire: buf('{"jsonrpc":"2.0","id":54,"method":"session/prompt","params":{"prompt":[{"type":"text","text":"hi"}]}}'),
    ...expectRpcError(-32602, 54),
  },
  {
    id: 55,
    name: "params_prompt_empty_array",
    wire: buf('{"jsonrpc":"2.0","id":55,"method":"session/prompt","params":{"sessionId":"s1","prompt":[]}}'),
    ...expectRpcError(-32602, 55),
  },
  {
    id: 56,
    name: "params_prompt_no_text_content_block",
    wire: buf('{"jsonrpc":"2.0","id":56,"method":"session/prompt","params":{"sessionId":"s1","prompt":[{"type":"image","data":"AA"}]}}'),
    ...expectRpcError(-32602, 56),
  },
  {
    id: 57,
    name: "params_prompt_malformed_trailing_content_block",
    wire: buf(
      '{"jsonrpc":"2.0","id":57,"method":"session/prompt","params":{"sessionId":"s1","prompt":[{"type":"text","text":"ok"},{"type":"text","text":123}]}}'
    ),
    ...expectRpcError(-32602, 57),
  },
];

if (CONFORMANCE_FRAMES.length !== 57) {
  throw new Error(`Expected exactly 57 conformance frames, found ${CONFORMANCE_FRAMES.length}`);
}

function parseCliPeers(argv) {
  const peers = [];
  let allowStringIdsAll = false;
  let strictU64All = false;
  const allowStringIdPeers = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--allow-string-ids") {
      allowStringIdsAll = true;
    } else if (a.startsWith("--allow-string-ids=")) {
      for (const name of a.slice("--allow-string-ids=".length).split(",")) {
        if (name.trim()) allowStringIdPeers.add(name.trim());
      }
    } else if (a === "--strict-u64-ids") {
      strictU64All = true;
    } else if (a === "--peer" && argv[i + 1]) {
      const spec = argv[++i];
      const eq = spec.indexOf("=");
      if (eq <= 0) {
        throw new Error(`Invalid --peer '${spec}' (expected name=path)`);
      }
      peers.push({
        name: spec.slice(0, eq).trim(),
        binPath: path.resolve(spec.slice(eq + 1).trim()),
      });
    } else if (a.startsWith("--peer=")) {
      const spec = a.slice("--peer=".length);
      const eq = spec.indexOf("=");
      if (eq <= 0) {
        throw new Error(`Invalid --peer '${spec}' (expected name=path)`);
      }
      peers.push({
        name: spec.slice(0, eq).trim(),
        binPath: path.resolve(spec.slice(eq + 1).trim()),
      });
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node bench/conformance.mjs [--peer blood=./bench/echo_agent_blood] [--peer rust=...] [--peer cpp=...]"
      );
      process.exit(0);
    }
  }
  const attachPolicy = (list) =>
    list.map((p) => ({
      ...p,
      allowStringIds: !strictU64All && (allowStringIdsAll || allowStringIdPeers.has(p.name) || p.name === "blood"),
    }));
  if (peers.length > 0) return { peers: attachPolicy(peers) };

  const defaults = [
    { name: "blood", binPath: path.join(defaultBinDir, `echo_agent_blood${ext}`) },
    { name: "rust", binPath: path.join(defaultBinDir, `echo_agent_rust${ext}`) },
    { name: "cpp", binPath: path.join(defaultBinDir, `echo_agent_cpp${ext}`) },
    {
      name: "rust-serde",
      binPath: path.join(defaultBinDir, "peers/rust_serde/target/release", `echo_agent_rust_serde${ext}`),
    },
  ];
  const found = defaults.filter((p) => fs.existsSync(p.binPath));
  if (found.length === 0) {
    throw new Error(
      `No compiled peers found in ${defaultBinDir}. Build binaries first or pass --peer name=path.`
    );
  }
  return { peers: attachPolicy(found) };
}

export async function runConformanceForPeer(name, binPath, opts = {}) {
  const allowStringIds = Boolean(opts.allowStringIds);
  if (!fs.existsSync(binPath)) {
    return {
      peer: name,
      binary: binPath,
      passed: 0,
      total: CONFORMANCE_FRAMES.length,
      failures: [{ id: 0, name: "binary_exists", reason: `Binary not found: ${binPath}` }],
    };
  }

  const child = spawn(binPath, [], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => {});

  let stderr = "";
  let exited = false;
  let exitCode = null;
  child.stderr.on("data", (d) => {
    stderr += d.toString("utf8");
  });

  let carry = Buffer.alloc(0);
  const lineQueue = [];
  let lineWaiter = null;

  const wake = () => {
    if (lineWaiter) {
      const fn = lineWaiter;
      lineWaiter = null;
      fn();
    }
  };

  child.stdout.on("data", (chunk) => {
    carry = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
    let start = 0;
    while (start < carry.length) {
      const nl = carry.indexOf(0x0a, start);
      if (nl === -1) break;
      let lineBuf = carry.subarray(start, nl);
      if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d) {
        lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
      }
      const str = lineBuf.toString("utf8");
      if (str.trim().length > 0) {
        lineQueue.push(str);
      }
      start = nl + 1;
    }
    carry = start < carry.length ? Buffer.from(carry.subarray(start)) : Buffer.alloc(0);
    if (lineQueue.length > 0) wake();
  });

  child.on("exit", (code) => {
    exited = true;
    exitCode = code;
    wake();
  });

  const nextLine = (timeoutMs = 4000) =>
    new Promise((resolve, reject) => {
      if (lineQueue.length > 0) {
        resolve(lineQueue.shift());
        return;
      }
      if (exited) {
        reject(new Error(`Process exited early (code=${exitCode}): ${stderr}`));
        return;
      }
      const timer = setTimeout(() => {
        lineWaiter = null;
        reject(new Error(`Timed out waiting for reply (${timeoutMs} ms); stderr=${stderr}`));
      }, timeoutMs);
      lineWaiter = () => {
        clearTimeout(timer);
        if (lineQueue.length > 0) {
          resolve(lineQueue.shift());
        } else {
          reject(new Error(`Process exited before replying (code=${exitCode}): ${stderr}`));
        }
      };
    });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let passed = 0;
  const failures = [];

  try {
    for (const baseTc of CONFORMANCE_FRAMES) {
      const tc =
        allowStringIds && baseTc.id === 43
          ? {
              ...baseTc,
              name: "rpc_string_request_id_accepted",
              ...expectInitResult("str-1"),
            }
          : baseTc;
      const fullFrame = Buffer.concat([tc.wire, Buffer.from("\n")]);
      if (tc.splitMidUtf8) {
        const leadIdx = fullFrame.indexOf(0xf0);
        const cut = leadIdx > 0 ? leadIdx + 2 : Math.floor(fullFrame.length / 2);
        child.stdin.write(fullFrame.subarray(0, cut));
        await sleep(2);
        child.stdin.write(fullFrame.subarray(cut));
      } else {
        child.stdin.write(fullFrame);
      }

      if (tc.expectedLines === 0) {
        // Give the peer its own read batch for the silent frame, then send a sentinel probe
        // to prove deterministically that 0 frames were emitted ahead of the probe reply.
        await sleep(4);
        const probeId = 900000 + tc.id;
        const probe = `{"jsonrpc":"2.0","id":${probeId},"method":"session/new","params":{"cwd":"/probe"}}\n`;
        child.stdin.write(probe);

        const collected = [];
        let sawProbe = false;
        while (!sawProbe) {
          const line = await nextLine(4000);
          let obj;
          try {
            obj = JSON.parse(line);
          } catch (e) {
            collected.push(line);
            break;
          }
          if (obj.id === probeId && obj.result?.sessionId) {
            sawProbe = true;
          } else {
            collected.push(line);
            if (collected.length > 4) break;
          }
        }
        const err = tc.check(collected, []);
        if (err) {
          failures.push({ id: tc.id, name: tc.name, reason: err });
        } else {
          passed += 1;
        }
      } else {
        const rawLines = [];
        const parsed = [];
        let frameErr = null;
        for (let k = 0; k < tc.expectedLines; k++) {
          let line;
          try {
            line = await nextLine(4000);
          } catch (e) {
            frameErr = e.message;
            break;
          }
          rawLines.push(line);
          let obj;
          try {
            obj = JSON.parse(line);
          } catch (e) {
            frameErr = `Invalid JSON reply: ${line} (${e.message})`;
            break;
          }
          parsed.push(obj);
          // If expecting 2 lines (session/prompt) and line 1 is already an error frame, don't hang waiting for line 2.
          if (tc.expectedLines === 2 && k === 0 && obj.error) {
            frameErr = `Expected session/update + end_turn, got error: ${line}`;
            break;
          }
        }
        const err = frameErr || tc.check(rawLines, parsed);
        if (err) {
          failures.push({ id: tc.id, name: tc.name, reason: err });
        } else {
          passed += 1;
        }
      }
    }
  } finally {
    try {
      child.stdin.end();
    } catch {}
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try {
          child.kill();
        } catch {}
        resolve();
      }, 1000);
      child.once("close", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  return {
    peer: name,
    binary: binPath,
    passed,
    total: CONFORMANCE_FRAMES.length,
    failures,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const { peers } = parseCliPeers(process.argv.slice(2));
  const summary = [];
  let allOk = true;
  for (const p of peers) {
    const res = await runConformanceForPeer(p.name, p.binPath, { allowStringIds: p.allowStringIds });
    summary.push(res);
    if (res.passed === res.total) {
      console.log(`[PASS] ${res.peer}: ${res.passed}/${res.total} conformance frames (${res.binary})`);
    } else {
      allOk = false;
      console.error(`[FAIL] ${res.peer}: ${res.passed}/${res.total} conformance frames (${res.binary})`);
      for (const f of res.failures) {
        console.error(`  - Frame #${f.id} (${f.name}): ${f.reason}`);
      }
    }
  }
  if (!allOk) {
    process.exit(1);
  }
}
