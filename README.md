<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
  <img src="docs/assets/logo-dark.svg" alt="blood-acp" width="320" />
</picture>

**A 291 KiB native &amp; 45.6 KiB WASM Agent Client Protocol (ACP v1) SDK in pure [Blood](https://blood-lang.org).**

[Live Playground](https://blood-acp.pages.dev/) · [Benchmarks](#benchmarks) · [Why Algebraic Effects?](#why-blood-swap-transport-effects-without-mocks) · [Quick Start](#quick-start) · [Architecture](docs/ARCHITECTURE.md) · [Release v0.2.0](https://github.com/mehdifanai/blood-acp/releases/tag/v0.2.0)

<p>
  <a href="https://github.com/mehdifanai/blood-acp/releases/tag/v0.2.0"><img src="https://img.shields.io/badge/Release-v0.2.0-dc1f3a" alt="Release v0.2.0" /></a>
  <a href="https://blood-lang.org"><img src="https://img.shields.io/badge/Blood-0.0.28-dc1f3a" alt="Blood 0.0.28" /></a>
  <a href="https://github.com/mehdifanai/blood-acp/actions"><img src="https://github.com/mehdifanai/blood-acp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://blood-acp.pages.dev/"><img src="https://img.shields.io/badge/WASM-45.6_KiB_br_%7C_0_imports-141312?labelColor=dc1f3a" alt="45.6 KiB Brotli WASM, 0 host imports" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-141312" alt="MIT License" /></a>
</p>

</div>

> [!NOTE]
> **Pre-alpha (`v0.2.0`) on Blood `v0.0.28`.** `blood-acp` implements single-pass `camelCase` JSON-RPC 2.0 NDJSON framing for core ACP v1 (`initialize`, `session/new`, `session/prompt`, streaming `session/update` chunks, and `session/cancel`). See [ACP v1 Coverage &amp; Limits](#acp-v1-coverage--limits) for what is planned next.

---

## Try It Live in Your Browser (Zero Backend)

Every click below executes `docs/blood_acp.wasm` (`45.6 KiB` Brotli, `0` host/WASI imports) directly inside your browser via `@export("acp_dispatch")`:

<p align="center">
  <a href="https://blood-acp.pages.dev/">
    <img src="docs/assets/playground_demo.gif" alt="Live blood-acp WASM playground dispatching initialize, session/prompt streaming, malformed JSON error, and running live browser benchmarks" width="100%" />
  </a>
</p>

**Open Live Playground:** [blood-acp.pages.dev](https://blood-acp.pages.dev/) (Cloudflare Edge) · [mehdifanai.github.io/blood-acp](https://mehdifanai.github.io/blood-acp/) (GitHub Pages)

<details>
<summary>Static screenshots (Dark &amp; Light themes — official Blood palette)</summary>
<br />
<p align="center">
  <img src="docs/assets/playground_dark.png" alt="blood-acp playground in Dark mode" width="49%" />
  <img src="docs/assets/playground_light.png" alt="blood-acp playground in Light mode" width="49%" />
</p>
</details>

---

## Why Blood? Swap Transport Effects Without Mocks

In `blood-acp`, all JSON-RPC I/O lives behind an explicit algebraic-effect `service Transport` boundary. The exact same protocol handlers (`initialize_handshake`, `new_session`, `send_prompt`) run unmodified over real OS stdio in production and over pure in-memory layers in `blood test`—no dependency-injection frameworks, no monkey-patching, no hidden I/O:

```blood
// Production: inject real NDJSON stdio transport
provide { StdioTransport } {
    let init = initialize_handshake(1, "zed", "0.200", caps)?
    let sess = new_session(2, "/workspace")?
    let turn = send_prompt(3, sess.session_id, "summarize lib.blood")?
}

// Tests: swap in a pure in-memory transport layer — zero OS pipes, 100% deterministic
provide { MockPromptTransport } {
    let turn = send_prompt(3, "sess_01", "hello")?
    assert turn.stop_reason == "end_turn"
}
```

<p align="center">
  <img src="docs/assets/effect_boundary.svg" alt="ACP v1 handlers calling service Transport backed by StdioTransport, MockTransport, and WASM acp_dispatch" width="100%" />
</p>

---

## Benchmarks

<p align="center">
  <img src="docs/assets/benchmarks.svg" alt="blood-acp head-to-head cold start and live stdio throughput vs official TypeScript and Python ACP SDKs" width="100%" />
</p>

Measured on the same Windows x64 machine (Blood `v0.0.28` `--release --opt 3 --lto full`, Node `v24.24.0`, Python `3.15`) running identical ACP v1 echo-agent handlers (`initialize`, `session/new`, `session/prompt`, `session/cancel`):

### 1. Real-World Stdio Agent Performance &amp; Footprint

| Implementation | Cold Start to `initialize` (15-run p50) | Live Stdio `session/prompt` (1,000 frames) | Artifact / Package Size | Runtime Required |
|---|---:|---:|---:|---|
| **`blood-acp` (Native `.exe`)** | **`6.67 ms`** (**28.4×** vs TS · **158×** vs Py) | **`16,961` frames/s** (`52.2 µs` p50)\* | **`291 KiB`** single file | **None** (`0` deps) |
| **`blood-acp` (WASM in-process)** | **`0.54 ms`** (`1.16 ms` first load) | **`216,528` frames/s** (`4.0 µs` p50) | **`45.6 KiB` br** (`180.4 KiB` raw) | Any WASM host (`0` imports) |
| Official TypeScript (`@agentclientprotocol/sdk@2.16.1`) | `189.15 ms` | `6,496` frames/s (`131.6 µs` p50) | `11.3 MiB` `node_modules` | Node.js / Bun |
| Official Python (`agent-client-protocol@1.2.0`) | `1,051.29 ms` | `1,389` frames/s (`698.6 µs` p50) | `24.7 MiB` `site-packages` | Python + Pydantic |

*\*`blood-acp` streams two NDJSON frames per `session/prompt` (`session/update` + `end_turn`) and still beats both official stdio SDKs by `2.61×` (TS) and `12.2×` (Python).*

### 2. In-Process WASM Dispatch (`node bench/bench_wasm.mjs docs/blood_acp.wasm 10000`)

| ACP v1 Frame | Throughput | p50 Latency | p95 Latency |
|---|---:|---:|---:|
| `session/cancel` (notification) | **619,909 frames/s** | `1.3 µs` | `1.5 µs` |
| `malformed` (`-32700` ParseError) | **350,458 frames/s** | `2.4 µs` | `2.9 µs` |
| `session/new` | **309,217 frames/s** | `2.7 µs` | `3.2 µs` |
| `session/prompt` (2 streamed frames) | **216,528 frames/s** | `4.0 µs` | `4.6 µs` |
| `initialize` handshake | **182,786 frames/s** | `4.4 µs` | `6.5 µs` |

> [!NOTE]
> **Honest benchmark caveats:**
> 1. **In-process V8 vs. WASM boundary:** Pure in-memory Zod v4 parsing inside Node (`259k–2.27M` frames/s) avoids crossing a JS ↔ WASM linear-memory copy boundary, whereas `blood_acp.wasm` pays `TextEncoder` + `blood_alloc` + `TextDecoder` on each call (`182k–620k` frames/s — still `3×–23×` faster than Python Pydantic's `7.8k–201k` frames/s).
> 2. **Protocol scope:** Official TypeScript and Python SDKs implement the full ACP v1/v2 schema surface; `blood-acp v0.2.0` is a lean pre-alpha covering core ACP v1 methods.
> 3. **Compiled peer (`agentclientprotocol/rust-sdk`):** Rust is Blood's true systems-language peer and is queued for the Linux CI benchmark matrix (`v0.3.0`; local Windows Cargo hit a Schannel TLS store error contacting `crates.io`).

Reproduce locally in one command (or run live in your browser at [blood-acp.pages.dev/#benchmarks](https://blood-acp.pages.dev/#benchmarks)):

```bash
node bench/bench_wasm.mjs docs/blood_acp.wasm 10000
```

---

## Quick Start

### 1. Run Native Tests &amp; Echo Agent (`blood v0.0.28`)

```bash
blood test
blood run examples/echo_agent.blood
```

Pipe official ACP v1 NDJSON frames incrementally into `examples/echo_agent.blood` (responds per newline without waiting for EOF):

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":false}},"clientInfo":{"name":"zed","version":"0.200"}}}
{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/workspace","mcpServers":[]}}
{"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{"sessionId":"sess-1","prompt":[{"type":"text","text":"hello from ACP"}]}}
```

### 2. Build Native Binary or Standalone WASM

```bash
# Native standalone release binary (~291 KiB on Windows x64)
blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood

# Standalone WebAssembly binary (45.6 KiB Brotli, 0 host imports)
blood build --release --opt 3 --lto full --target wasm32-unknown-unknown --emit cdylib -o docs/blood_acp.wasm blood_acp_wasm.acp_dispatch
```

### 3. Embed `blood_acp.wasm` in Any Browser or JS Runtime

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

---

## ACP v1 Coverage &amp; Roadmap

| Method | Direction | Status (`v0.2.0`) | Roadmap |
|---|---|---|---|
| `initialize` | Client → Agent | Implemented | `protocolVersion`, `clientCapabilities.fs`, `clientInfo`, `agentInfo` |
| `session/new` | Client → Agent | Implemented | `cwd`, `mcpServers` count, returns `sessionId` |
| `session/prompt` | Client → Agent | Implemented | `ContentBlock[]` text items, returns `stopReason` |
| `session/update` | Agent → Client | Partial | Streams `agent_message_chunk` &amp; `agent_thought_chunk` (`tool_call` &amp; `plan` in `v0.3.0`) |
| `session/cancel` | Client → Agent | Implemented | Decoded notification; emits no reply frame per JSON-RPC 2.0 |
| `session/load`, `authenticate`, string IDs, `resource_link` | Client → Agent | Planned (`v0.3.0`) | Plus HOL Blood Scanner CI &amp; Rust peer CI benchmark |
| `fs/*`, `terminal/*` reverse calls | Agent → Client | Planned (`v0.4.0`) | Compile-time effect-capability sandboxing (`needs { FsCap, TerminalCap }`) |

---

## Documentation &amp; Community

- [Architecture &amp; FFI Memory Layout](docs/ARCHITECTURE.md)
- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [WASM Benchmark Script](bench/bench_wasm.mjs)
- [Release v0.2.0 Binaries (WASM + Demo Video)](https://github.com/mehdifanai/blood-acp/releases/tag/v0.2.0)

---

Maintained by [Mehdi Fanai](https://mehdifanai.github.io/) ([GitHub](https://github.com/mehdifanai) · [X `@drmehdifanai`](https://x.com/drmehdifanai)). MIT License.
