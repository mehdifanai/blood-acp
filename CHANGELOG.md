# Changelog

## v0.2.1 — 2026-12-30
- **Single-pass zero-allocation RFC 8259 byte engine:** Replaced multi-pass `std.json.Cursor`/`Writer` churn on the agent hot path with a single-pass validating top-level indexer (`validate_and_index_rpc_object`), checked trap-free `u64` span parsing, reusable `std.bytes.Bytes` output writers (`0` steady-state heap allocations/frame verified via `std.perf.heap_allocs()`), zero-copy `run_stdio_echo_agent` fast path with SIMD `find_byte` newline scanning, and direct `[u8]` `wasm_bridge.blood` dispatch.
- **59% smaller WASM & 2.0×–2.3× faster WASM dispatch:** Rebuilt `docs/blood_acp.wasm` at **`21.1 KiB` Brotli** (`25.9 KiB` gzip / `81.7 KiB` raw, `0` host imports; down from `51.3 KiB` Brotli / `201.6 KiB` raw) and `echo_agent_blood` at **`205.0 KiB`** on Windows x64 / **`229.1 KiB`** on macOS `arm64`. WASM throughput jumped to `337k–950k` frames/s on Windows x64 (`1.08M–3.73M` frames/s on Apple M5 Pro) while keeping 100% RFC 8259 + 64-depth + UTF-8 validation.
- **Tightened JSON-RPC 2.0 & stateful `AcpClient`:** Preserves valid numeric IDs on `-32600` errors, rejects explicit `"id": null` requests (including `\uXXXX`-escaped keys and duplicate keys), ignores incoming response frames, rejects `session/cancel` with an `id`, and adds `AcpClient` (`client_initialize`, `client_new_session`, `client_send_prompt`) carrying unread lines/partial tails across valid UTF-8 framing & JSON-RPC errors, replying `-32601` (echoing numeric or string peer IDs) to reverse Agent→Client requests without aborting in-flight turns, and skipping late replies to up to 64 abandoned IDs (`15/15` native Blood tests passing in dev & release on Windows x64 and macOS `arm64`).
- **5-language & cross-platform benchmarks:** Added `bench/compare_sdks.mjs`, `bench/peers/` (C++20, Rust, TypeScript SDK, Python SDK), `blood bench` (`219.3 ns/iter` i9-13900KF / `118.7 ns/iter` Apple M5 Pro), and curated summaries in `bench/results/v0.2.1-i9-13900kf.json` and `bench/results/v0.2.1-macos-arm64.json`.
- **Brand identity & multi-OS CI governance:** Shipped the pure-vector Duplex Drop Conduit SVG brand kit (`logo-mark.svg`, `logo-dark.svg`, `logo-light.svg`, `favicon.svg`, `og-card.png`), upgraded GitHub Actions CI to `[ubuntu-latest, macos-latest]` with a live stdio smoke test, and added Dependabot, `CODE_OF_CONDUCT.md`, `CODEOWNERS`, and Discussions-linked issue config.

## v0.2.0 — 2026-12-30
- Aligned JSON-RPC 2.0 wire encoding/decoding to official ACP v1 `camelCase` schema (`protocolVersion`, `clientCapabilities`, `clientInfo`, `agentCapabilities`, `agentInfo`, `sessionId`, `mcpServers`, `ContentBlock[]`, `stopReason`) via `std.json.Writer` and `std.json.Cursor`.
- Added `session/update` streaming notification framing (`agent_message_chunk`, `agent_thought_chunk`), `StdioTransport`, incremental non-EOF `run_stdio_echo_agent`, runnable `examples/echo_agent.blood`, `AcpError.Remote` decoding, and UTF-8 BOM trimming.
- Added `wasm_bridge.blood` (`@export("acp_dispatch")`), compiling to a standalone `201,049` B (`49.8 KiB` Brotli) WebAssembly release asset with `0` host imports.
- Shipped interactive browser WASM playground (Cloudflare Pages + GitHub Pages), architecture docs, and `8/8` native Blood tests.

## v0.1.0 — 2026-12-30
- Initial pure-Blood prototype with basic JSON-RPC framing and mock transport layers.
