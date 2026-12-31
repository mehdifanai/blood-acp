# Changelog

## v0.2.1 — 2026-12-30
- Added zero-allocation RFC 8259 JSON syntax validation with a 64-container nesting limit and strict RFC 8259 whitespace trimming.
- Tightened JSON-RPC 2.0 error classification: `-32700` vs `-32600` preserves valid numeric request IDs, rejects explicit `"id": null` requests including `\uXXXX`-escaped keys, ignores incoming response frames with numeric/null/string IDs, and rejects `session/cancel` requests carrying an `id`.
- Added stateful `AcpClient` (`client_initialize`, `client_new_session`, `client_send_prompt`) to carry unread trailing frames and split partial lines across session turns across valid UTF-8 framing and JSON-RPC errors, reply `-32601` (echoing numeric or string peer request IDs) to unsupported reverse Agent→Client requests without aborting in-flight turns, skip late responses to up to 64 abandoned request IDs, and surface `"id": null` errors as `AcpError.Remote`, alongside `serve_frames_until_eof` (`14/14` native Blood tests passing).
- Added O(N) incremental newline scanning and a 1 MiB frame size cap to `run_stdio_echo_agent`.
- Added a 5-language ACP v1 stdio benchmark suite (`bench/compare_sdks.mjs`, `bench/peers/`, curated summary in `bench/results/v0.2.1-i9-13900kf.json`) comparing `blood-acp` against C++20 (`clang++ 23.1 -O3 -flto`), Rust `1.89` (`-O3 LTO`), TypeScript `@agentclientprotocol/sdk 2.16.1`, and Python `agent-client-protocol 1.2.0`.
- Rebuilt `docs/blood_acp.wasm` (`51.3 KiB` Brotli / `67.3 KiB` gzip / `201.6 KiB` raw, `0` host imports). Upfront RFC 8259 byte validation reduces valid-frame in-memory WASM micro-benchmark throughput by 10%–28% (`165k–449k` frames/s vs `183k–620k` frames/s) while speeding up malformed-frame rejection by 23% (`431k` frames/s).

## v0.2.0 — 2026-12-30
- Aligned JSON-RPC 2.0 wire encoding/decoding to official ACP v1 `camelCase` schema (`protocolVersion`, `clientCapabilities`, `clientInfo`, `agentCapabilities`, `agentInfo`, `sessionId`, `mcpServers`, `ContentBlock[]`, `stopReason`) via `std.json.Writer` and `std.json.Cursor`.
- Added `session/update` streaming notification framing (`agent_message_chunk`, `agent_thought_chunk`), `StdioTransport`, incremental non-EOF `run_stdio_echo_agent`, runnable `examples/echo_agent.blood`, `AcpError.Remote` decoding, and UTF-8 BOM trimming.
- Added `wasm_bridge.blood` (`@export("acp_dispatch")`), compiling to a standalone `201,049` B (`49.8 KiB` Brotli) WebAssembly release asset with `0` host imports.
- Shipped interactive browser WASM playground (Cloudflare Pages + GitHub Pages), architecture docs, and `8/8` native Blood tests.

## v0.1.0 — 2026-12-30
- Initial pure-Blood prototype with basic JSON-RPC framing and mock transport layers.
