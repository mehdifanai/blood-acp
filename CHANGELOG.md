# Changelog

## v0.2.0 — 2026-12-30
- Aligned JSON-RPC 2.0 wire encoding/decoding to official ACP v1 `camelCase` schema (`protocolVersion`, `clientCapabilities`, `clientInfo`, `agentCapabilities`, `agentInfo`, `sessionId`, `mcpServers`, `ContentBlock[]`, `stopReason`) via `std.json.Writer` and `std.json.Cursor`.
- Added `session/update` streaming notification framing (`agent_message_chunk`, `agent_thought_chunk`).
- Added `StdioTransport` (`needs { std.sys.Stdio }`), incremental non-EOF `run_stdio_echo_agent`, and runnable `examples/echo_agent.blood`.
- Added `send_prompt` notification-skipping loop, `AcpError.Remote` decoding, UTF-8 BOM trimming, and JSON-RPC 2.0 notification no-reply semantics.
- Added `wasm_bridge.blood` (`@export("acp_dispatch")`), compiling to a standalone `196.3 KiB` (`201,049` B) WebAssembly binary with `0` host imports.
- Shipped interactive browser WASM playground (Cloudflare Pages + GitHub Pages), architecture docs, and `8/8` native Blood tests.

## v0.1.0 — 2026-12-30
- Initial pure-Blood prototype with basic JSON-RPC framing and mock transport layers.
