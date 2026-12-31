# Changelog

## v0.2.0 — 2026-12-30
- Refactored `lib.blood` JSON-RPC request routing to single-pass `std.json.Cursor` parsing + coalesced multi-frame stdio writes and line-splitting `send_prompt` (shrinking `--opt 3 --lto full` WASM to `45.6 KiB` Brotli / `180.4 KiB` raw with `0` host imports and `+10–18%` higher WASM throughput).
- Added 4-language benchmark suite (`bench/compare_sdks.mjs`, `bench/peers/echo_agent_rust.rs`, `bench/results/v0.2.0-i9-13900kf.json`) comparing `blood-acp` against compiled Rust `1.89` (`-O3 LTO`), official TypeScript `@agentclientprotocol/sdk`, and official Python `agent-client-protocol`.
- Aligned JSON-RPC 2.0 wire encoding/decoding to official ACP v1 `camelCase` schema (`protocolVersion`, `clientCapabilities`, `clientInfo`, `agentCapabilities`, `agentInfo`, `sessionId`, `mcpServers`, `ContentBlock[]`, `stopReason`) via `std.json.Writer` and `std.json.Cursor`.
- Added `session/update` streaming notification framing (`agent_message_chunk`, `agent_thought_chunk`).
- Added `StdioTransport` (`needs { std.sys.Stdio }`), incremental non-EOF `run_stdio_echo_agent`, and runnable `examples/echo_agent.blood`.
- Added `send_prompt` notification-skipping loop, `AcpError.Remote` decoding, UTF-8 BOM trimming, and JSON-RPC 2.0 notification no-reply semantics.
- Added `wasm_bridge.blood` (`@export("acp_dispatch")`), compiling to a standalone `196.3 KiB` (`201,049` B) WebAssembly binary with `0` host imports.
- Shipped interactive browser WASM playground (Cloudflare Pages + GitHub Pages), architecture docs, and `8/8` native Blood tests.

## v0.1.0 — 2026-12-30
- Initial pure-Blood prototype with basic JSON-RPC framing and mock transport layers.
