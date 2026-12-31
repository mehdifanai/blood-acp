<p align="center">
  <a href="https://blood-acp.pages.dev/">
    <img src="docs/og-card.png" alt="blood-acp — Agent Client Protocol v1 SDK in pure Blood" width="100%" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/mehdifanai/blood-acp/releases/tag/v0.2.0"><img src="https://img.shields.io/badge/Release-v0.2.0-dc1f3a" alt="Release v0.2.0" /></a>
  <a href="https://blood-lang.org"><img src="https://img.shields.io/badge/Blood-0.0.28-dc1f3a" alt="Blood 0.0.28" /></a>
  <a href="https://github.com/mehdifanai/blood-acp/actions"><img src="https://github.com/mehdifanai/blood-acp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://blood-acp.pages.dev/"><img src="https://img.shields.io/badge/Playground-Cloudflare_Edge-dc1f3a" alt="Live Cloudflare Playground" /></a>
  <a href="#benchmarks"><img src="https://img.shields.io/badge/WASM-49.8_KiB_br_%7C_0_imports-141312?labelColor=dc1f3a" alt="49.8 KiB Brotli WASM, 0 host imports" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-141312" alt="MIT License" /></a>
</p>

# blood-acp

Pure-[Blood](https://blood-lang.org) SDK for the **Agent Client Protocol (ACP v1)** — `camelCase` JSON-RPC 2.0 NDJSON framing, `session/update` streaming, and an algebraic-effect `service Transport` boundary that runs identically over stdio, in-memory unit tests, and a standalone **49.8 KiB Brotli** (`196.3 KiB` raw) WebAssembly binary with **zero host imports**.

> [!NOTE]
> **Pre-alpha (`v0.2.0`) on Blood `v0.0.28`.** `blood-acp` implements the core ACP v1 handshake, session creation, text prompts, streaming `session/update` chunks, and `session/cancel` notifications. See [ACP v1 Coverage & Limits](#acp-v1-coverage--limits) for what is not implemented yet.

**Live Zero-Backend Playground:** [blood-acp.pages.dev](https://blood-acp.pages.dev/) (Cloudflare Edge) · [mehdifanai.github.io/blood-acp](https://mehdifanai.github.io/blood-acp/) (GitHub Pages)

---

## Live Browser WASM Demo

Every frame below runs inside `docs/blood_acp.wasm` directly in the browser via `@export("acp_dispatch")` — zero server round-trips, zero WASI imports:

<p align="center">
  <a href="https://blood-acp.pages.dev/">
    <img src="docs/assets/playground_demo.gif" alt="Interactive blood-acp WASM playground dispatching initialize, session/new, session/prompt, and malformed JSON" width="100%" />
  </a>
</p>

<details>
<summary>Static screenshots (Dark &amp; Light themes — official Blood crimson &amp; obsidian palette)</summary>
<br />
<p align="center">
  <img src="docs/assets/playground_dark.png" alt="blood-acp playground in Dark mode" width="49%" />
  <img src="docs/assets/playground_light.png" alt="blood-acp playground in Light mode" width="49%" />
</p>
</details>

---

## Benchmarks

<p align="center">
  <img src="docs/assets/benchmarks.svg" alt="blood_acp.wasm throughput and p50 latency across ACP v1 methods" width="100%" />
</p>

Measured end-to-end across the JS ↔ WASM linear-memory boundary (`TextEncoder` → `blood_alloc` → `acp_dispatch` JSON-RPC 2.0 parse/route/encode → `TextDecoder` → `blood_free`), 10,000 iterations per method after 500 warmup calls on **Node v24.24.0 (`win32/x64`)**:

| Metric / ACP v1 Frame | Measured Result | p50 Latency | p95 Latency | Input → Output |
|---|---:|---:|---:|---:|
| **WASM Module Size** | **49.8 KiB br** (`64.9 KiB` gz / `196.3 KiB` raw) | — | — | `0` host imports |
| **Cold Start** (`compile` + `instantiate`) | **1.40 ms** (`1.17 ms` + `0.23 ms`) | — | — | `wasm32-unknown-unknown` |
| `session/cancel` (notification) | **613,185 frames/s** | `1.3 µs` | `1.5 µs` | `82 B` → `0 B` |
| `malformed` (`-32700` ParseError) | **335,767 frames/s** | `2.5 µs` | `3.1 µs` | `19 B` → `133 B` |
| `session/new` | **280,314 frames/s** | `3.2 µs` | `3.7 µs` | `98 B` → `64 B` |
| `session/prompt` (2 streamed frames) | **189,546 frames/s** | `4.6 µs` | `5.3 µs` | `146 B` → `265 B` |
| `initialize` handshake | **165,628 frames/s** | `4.9 µs` | `6.6 µs` | `217 B` → `215 B` |

Reproduce locally in one command (or click **Run Live Browser Benchmark** on [blood-acp.pages.dev](https://blood-acp.pages.dev/#benchmarks)):

```bash
node bench/bench_wasm.mjs docs/blood_acp.wasm 10000
```

---

## Algebraic-Effect Transport Architecture

Blood's `service` / `with` algebraic effects keep protocol logic 100% pure and transport-agnostic. Full module map and FFI memory layout live in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

<p align="center">
  <img src="docs/assets/effect_boundary.svg" alt="ACP v1 handlers calling service Transport backed by StdioTransport, MockTransport, and WASM acp_dispatch" width="100%" />
</p>

## Quick Start

### 1. Run Native Tests & Echo Agent (`blood v0.0.28`)

```bash
blood test
blood run examples/echo_agent.blood
```

Pipe official ACP v1 NDJSON frames incrementally into `examples/echo_agent.blood` (no EOF wait required):

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":false}},"clientInfo":{"name":"zed","version":"0.200"}}}
{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/workspace","mcpServers":[]}}
{"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{"sessionId":"sess-1","prompt":[{"type":"text","text":"hello from ACP"}]}}
```

### 2. Embed `blood_acp.wasm` in Any Browser or JS Runtime

```js
const bytes = await (await fetch("docs/blood_acp.wasm")).arrayBuffer();
const { instance } = await WebAssembly.instantiate(bytes, {});
instance.exports.__wasm_call_ctors?.();
const { memory, blood_alloc, blood_free, acp_dispatch } = instance.exports;

const input = new TextEncoder().encode(
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } })
);
const inPtr = blood_alloc(input.length, 16) >>> 0;
const outPtr = blood_alloc(4096, 16) >>> 0;
new Uint8Array(memory.buffer).set(input, inPtr);
const n = acp_dispatch(inPtr, input.length, outPtr, 4096);
console.log(new TextDecoder().decode(new Uint8Array(memory.buffer, outPtr, n)));
blood_free(inPtr, input.length);
blood_free(outPtr, 4096);
```

### 3. Rebuild the WASM Binary

```bash
blood build --target wasm32-unknown-unknown --lib --output docs/blood_acp.wasm src/wasm_bridge.blood
```

---

## ACP v1 Coverage & Limits

| Method | Direction | Status (`v0.2.0`) | Notes |
|---|---|---|---|
| `initialize` | Client → Agent | Implemented | `protocolVersion`, `clientCapabilities.fs`, `clientInfo`, `agentInfo` |
| `session/new` | Client → Agent | Implemented | `cwd`, `mcpServers` count, returns `sessionId` |
| `session/prompt` | Client → Agent | Implemented | `ContentBlock[]` text items, returns `stopReason` |
| `session/update` | Agent → Client | Partial | Streams `agent_message_chunk` & `agent_thought_chunk` (`tool_call` & `plan` planned for `v0.3.0`) |
| `session/cancel` | Client → Agent | Implemented | Decoded notification; emits no reply frame per JSON-RPC 2.0 |
| `session/load`, `authenticate`, string IDs, `resource_link` | Client → Agent | Planned (`v0.3.0`) | Numeric `u64` request IDs and text blocks only in `v0.2.0` |
| `fs/*`, `terminal/*` reverse calls | Agent → Client | Planned (`v0.4.0`) | Echo agent handler only in `v0.2.0` |

---

## Documentation & Community

- [Architecture & Memory Layout](docs/ARCHITECTURE.md)
- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [Benchmarks Script](bench/bench_wasm.mjs)
- [Release v0.2.0 Binaries (WASM + Demo Video)](https://github.com/mehdifanai/blood-acp/releases/tag/v0.2.0)

---

Maintained by [Mehdi Fanai](https://mehdifanai.github.io/) ([GitHub](https://github.com/mehdifanai) · [X `@drmehdifanai`](https://x.com/drmehdifanai)). MIT License.
