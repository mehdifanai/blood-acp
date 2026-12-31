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
> **Pre-alpha (`v0.2.0`) on Blood `v0.0.28`.** `blood-acp` implements single-pass `camelCase` JSON-RPC 2.0 NDJSON framing for core ACP v1 (`initialize`, `session/new`, `session/prompt`, streaming `session/update` chunks, and `session/cancel`). See [ACP v1 Coverage &amp; Roadmap](#acp-v1-coverage--roadmap) for what is planned next.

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
  <img src="docs/assets/benchmarks.svg" alt="4-language ACP v1 benchmark scoreboard comparing blood-acp against Rust 1.89, TypeScript ACP SDK, and Python ACP SDK" width="100%" />
</p>

Following [blood-benchmarks](https://github.com/anomalyco/blood-benchmarks) conventions (`> 1.00×` = Blood faster, `< 1.00×` = Blood slower, `0 unsafe`, honest gaps disclosed; raw receipt in [bench/results/v0.2.0-i9-13900kf.json](bench/results/v0.2.0-i9-13900kf.json)):

- **Host:** `13th Gen Intel Core i9-13900KF` (`win32/x64`)
- **Compilers / Runtimes:** `blood 0.0.28 (#905363dd)` (`--release --opt 3 --lto full`, `0 unsafe`) · `rustc 1.89.0` (`-C opt-level=3 -C lto=fat -C strip=symbols`) · `Node.js v24.24.0` (`@agentclientprotocol/sdk@2.16.1`) · `Python 3.15` (`agent-client-protocol@1.2.0`)

### 1. Live Stdio Agent Scoreboard (Blood vs. Rust, TypeScript &amp; Python)

| Target (Live OS Stdio Subprocess) | Cold Start (`initialize`, 15-run p50) | Blood Ratio | Live Stdio `session/prompt` (`1,000` frames) | Blood Ratio | Artifact / Deps |
|---|---:|---:|---:|---:|---:|
| **`blood-acp` (Native `0.0.28`, `std.json` + effects)** | **`6.75 ms`** | baseline | **`15,096` /s** (`62.4 µs` p50) | baseline | **`291 KiB`** (`0` deps) |
| **Rust `1.89.0` (`-O3 LTO`, raw stdlib scanner)** | `7.04 ms` | **`1.04×` faster** | `16,941` /s (`54.0 µs` p50) | **`0.89×`** (`-8.4 µs`) | `130 KiB` (`0` deps) |
| **TypeScript (`@agentclientprotocol/sdk@2.16.1`)** | `191.50 ms` | **`28.4×` faster** | `5,814` /s (`152.7 µs` p50) | **`2.60×` faster** | `11.3 MiB` + Node |
| **Python (`agent-client-protocol@1.2.0`)** | `1,063.55 ms` | **`157.6×` faster** | `1,329` /s (`737.2 µs` p50) | **`11.4×` faster** | `24.7 MiB` + Python |

*Reproduce the 4-language stdio suite locally: `node bench/compare_sdks.mjs` (peer Rust source in `bench/peers/echo_agent_rust.rs`; raw receipt in `bench/results/v0.2.0-i9-13900kf.json`).*

### 2. Where Blood Wins &amp; Honest Gaps (`< 1.00×`)

- **Wins (`> 1.00×`):** Native cold start ties/edges compiled Rust `-O3 LTO` (`1.04×`, `6.75 ms` vs `7.04 ms`) and outpaces official TypeScript (`28.4×`) and Python (`157.6×`) stdio agents. Over live OS stdio pipes, `blood-acp` (streaming two frames per prompt: `session/update` + `end_turn`) runs **`2.60×` faster than TypeScript** and **`11.4×` faster than Python**.
- **Where Blood trails (`< 1.00×`):**
  1. **vs. Hand-rolled zero-dep Rust (`0.89×` on `session/prompt`, `0.85×` on `session/new`):** Our Rust baseline scans raw JSON substrings without building a structured cursor or algebraic-effect handler dispatch, saving `~8.4 µs`/frame over `blood-acp`'s typed `std.json.Cursor` + `std.json.Writer` + `service Transport` layers (official `agent-client-protocol` Rust crate with `tokio` + `serde_json` will be added in Linux CI).
  2. **In-process V8 vs. JS↔WASM copy boundary:** Pure in-memory Zod v4 inside Node (`259k–2.27M` frames/s) avoids crossing a WASM linear-memory copy boundary, whereas `blood_acp.wasm` pays `TextEncoder` + `blood_alloc` + `TextDecoder` per call (`182k–620k` frames/s — still `3×–23×` faster than Python Pydantic's `7.8k–201k` frames/s).
  3. **Feature scope:** Official TypeScript and Python SDKs validate the full ACP v1/v2 surface; `blood-acp v0.2.0` covers core ACP v1 methods.

### 3. Reproducible WASM Micro-Benchmark (`node bench/bench_wasm.mjs docs/blood_acp.wasm 10000`)

| ACP v1 Frame | Throughput | p50 Latency | p95 Latency |
|---|---:|---:|---:|
| `session/cancel` (notification) | **619,909 frames/s** | `1.3 µs` | `1.5 µs` |
| `malformed` (`-32700` ParseError) | **350,458 frames/s** | `2.4 µs` | `2.9 µs` |
| `session/new` | **309,217 frames/s** | `2.7 µs` | `3.2 µs` |
| `session/prompt` (2 streamed frames) | **216,528 frames/s** | `4.0 µs` | `4.6 µs` |
| `initialize` handshake | **182,786 frames/s** | `4.4 µs` | `6.5 µs` |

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
