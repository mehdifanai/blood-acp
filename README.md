<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
  <img src="docs/assets/logo-dark.svg" alt="blood-acp" width="320" />
</picture>

A `290.0 KiB` native &amp; `51.3 KiB` Brotli WASM Agent Client Protocol (ACP v1) SDK in pure [Blood](https://blood-lang.org).

[Live Playground](https://blood-acp.pages.dev/) · [Benchmarks](#benchmarks) · [Why Algebraic Effects?](#why-blood-swap-transport-effects-without-mocks) · [Quick Start](#quick-start) · [Architecture](docs/ARCHITECTURE.md) · [Releases](https://github.com/mehdifanai/blood-acp/releases)

<p>
  <a href="https://github.com/mehdifanai/blood-acp/releases"><img src="https://img.shields.io/badge/Release-v0.2.1-dc1f3a" alt="Release v0.2.1" /></a>
  <a href="https://blood-lang.org"><img src="https://img.shields.io/badge/Blood-0.0.28-dc1f3a" alt="Blood 0.0.28" /></a>
  <a href="https://github.com/mehdifanai/blood-acp/actions"><img src="https://github.com/mehdifanai/blood-acp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://blood-acp.pages.dev/"><img src="https://img.shields.io/badge/WASM-51.3_KiB_br_%7C_0_imports-141312?labelColor=dc1f3a" alt="51.3 KiB Brotli WASM, 0 host imports" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-141312" alt="MIT License" /></a>
</p>

</div>

> [!NOTE]
> Pre-alpha (`v0.2.1`) on Blood `v0.0.28`. `blood-acp` implements RFC 8259 byte validation with a 64-container nesting limit and `camelCase` JSON-RPC 2.0 NDJSON framing for core ACP v1 (`initialize`, `session/new`, `session/prompt`, streaming `session/update` chunks, and `session/cancel`). See [ACP v1 Coverage &amp; Roadmap](#acp-v1-coverage--roadmap) for current scope.

---

## Try It Live in Your Browser (Zero Backend)

Every action below runs `docs/blood_acp.wasm` (`51.3 KiB` Brotli / `201.6 KiB` raw, `0` host/WASI imports) directly inside your browser via `@export("acp_dispatch")`:

<p align="center">
  <a href="https://blood-acp.pages.dev/">
    <img src="docs/assets/playground_demo.gif" alt="Live blood-acp WASM playground dispatching initialize, session/prompt streaming, malformed JSON error, and running live browser benchmarks" width="100%" />
  </a>
</p>

Live Playground: [blood-acp.pages.dev](https://blood-acp.pages.dev/) (Cloudflare Pages) · [mehdifanai.github.io/blood-acp](https://mehdifanai.github.io/blood-acp/) (GitHub Pages)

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

In `blood-acp`, all JSON-RPC I/O sits behind an explicit algebraic-effect `service Transport` boundary. The same protocol handlers (`client_initialize`, `client_new_session`, `client_send_prompt`) execute unmodified over OS stdio in production and over in-memory layers in `blood test`, without mock frameworks or monkey-patching:

```blood
// Production: stateful AcpClient preserves unread trailing bytes across turns
provide { StdioTransport } {
    let client = new_client()
    let init = client_initialize(mut client, 1, "zed", "0.200", caps)?
    let sess = client_new_session(mut client, 2, "/workspace")?
    let turn = client_send_prompt(mut client, 3, sess.session_id, "summarize lib.blood")?
}

// Tests: swap in an in-memory transport layer — no OS pipes, deterministic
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
  <img src="docs/assets/benchmarks.svg" alt="5-language ACP v1 benchmark comparing blood-acp against C++20, Rust 1.89, TypeScript ACP SDK, and Python ACP SDK" width="100%" />
</p>

Following [blood-benchmarks](https://github.com/anomalyco/blood-benchmarks) conventions (`> 1.00×` = Blood faster, `< 1.00×` = Blood slower, `0 unsafe`; curated benchmark summary in [bench/results/v0.2.1-i9-13900kf.json](bench/results/v0.2.1-i9-13900kf.json) and peer sources in [`bench/peers/`](bench/peers)):

- Host: `13th Gen Intel Core i9-13900KF` (`win32/x64`)
- Compilers / Runtimes: `blood 0.0.28 (#905363dd)` (`--release --opt 3 --lto full`, `0 unsafe`) · `rustc 1.89.0` (`-C opt-level=3 -C lto=fat -C strip=symbols`) · `clang++ 23.1.7` (`-std=c++20 -O3 -flto -fuse-ld=lld`) · `Node.js v24.24.0` (`@agentclientprotocol/sdk@2.16.1`) · `Python 3.15` (`agent-client-protocol@1.2.0`)

### 1. Live Stdio Agent Comparison (5 Languages)

All five agents stream both a `session/update` (`agent_message_chunk`) notification echoing the prompt payload and a `stopReason: "end_turn"` response frame on every `session/prompt` turn:

| Target (Live OS Stdio Subprocess) | Cold Start (`initialize`, 15-run p50) | Blood Ratio | Live Stdio `session/prompt` (`1,000` turns) | Blood Ratio | Artifact / Deps |
|---|---:|---:|---:|---:|---:|
| C++20 (`clang++ 23.1`, `-O3 -flto` stdlib) | `5.78 ms` | `0.87×` | `20,571` /s (`42.2 µs` p50) | `0.83×` | `166.0 KiB` (`0` deps) |
| Rust `1.89.0` (`-O3 LTO` stdlib) | `6.65 ms` | `1.00×` | `18,179` /s (`47.6 µs` p50) | `0.94×` | `130.0 KiB` (`0` deps) |
| `blood-acp` (Native `0.2.1`, `std.json` + effects) | `6.62 ms` | baseline | `17,036` /s (`51.1 µs` p50) | baseline | `290.0 KiB` (`0` deps) |
| TypeScript (`@agentclientprotocol/sdk@2.16.1`) | `187.37 ms` | `28.3×` | `6,394` /s (`142.7 µs` p50) | `2.66×` | `11.3 MiB` + Node |
| Python (`agent-client-protocol@1.2.0`) | `1,039.47 ms` | `157.0×` | `1,256` /s (`772.1 µs` p50) | `13.6×` | `24.7 MiB` + Python |

<details>
<summary>Reproduce the 5-language stdio benchmark locally</summary>

```bash
# 1. Build the three compiled native binaries into bench/
blood build --release --opt 3 --lto full -o bench/echo_agent_blood examples/echo_agent.blood
rustc -C opt-level=3 -C lto=fat -C codegen-units=1 -C strip=symbols bench/peers/echo_agent_rust.rs -o bench/echo_agent_rust
clang++ -std=c++20 -O3 -flto -fuse-ld=lld bench/peers/echo_agent_cpp.cpp -o bench/echo_agent_cpp

# 2. (Optional) Point env vars at local installs of @agentclientprotocol/sdk@2.16.1 and agent-client-protocol==1.2.0
#    ACP_BENCH_TS_SCRIPT=/path/to/echo_agent_ts.mjs
#    ACP_BENCH_PY_EXE=/path/to/venv/python  ACP_BENCH_PY_SCRIPT=bench/peers/echo_agent_py.py
node bench/compare_sdks.mjs
```

</details>

### 2. Performance Notes &amp; Limitations (`< 1.00×`)

- Results (`>= 1.00×`): Native cold start matches Rust `-O3 LTO` (`6.62 ms` vs `6.65 ms`, `1.00×`), runs `28.3×` faster than the official TypeScript SDK on Node.js, and `157.0×` faster than the official Python SDK. Inside an already running Node process (no OS subprocess spawn), `blood_acp.wasm` compiles, instantiates, and answers its first `initialize` request in `0.54 ms` p50 across 15 runs. Over live OS stdio pipes, `blood-acp` reaches `2.66×` the throughput of TypeScript and `13.6×` the throughput of Python.
- Limitations &amp; where Blood trails (`< 1.00×`):
  1. Compiled systems peers (`0.87×` cold start vs C++20; `0.94×` vs Rust and `0.83×` vs C++20 on `session/prompt`; `0.79×–0.80×` on `session/new`): Both Rust and C++20 baselines scan flat key-value offsets directly without full RFC 8259 syntax validation, typed `std.json.Cursor` / `std.json.Writer` layers, or algebraic-effect dispatch. Comparisons against Go and the official `agent-client-protocol` Rust crate (`tokio` + `serde_json`) are planned for Linux CI.
  2. In-process V8 vs JS↔WASM boundary: In-memory Zod v4 inside Node avoids linear-memory copies, whereas `blood_acp.wasm` pays `TextEncoder` + `blood_alloc` + `TextDecoder` plus full RFC 8259 byte validation on every call (`165k–449k` frames/s in `v0.2.1` vs `183k–620k` frames/s unvalidated `Cursor` lookups in [v0.2.0](bench/results/v0.2.0-i9-13900kf.json) — a 10%–28% valid-frame reduction in exchange for 23% faster malformed-frame rejection).
  3. Protocol scope: Official TypeScript and Python SDKs implement the full ACP v1/v2 surface. `blood-acp v0.2.1` covers core ACP v1 methods with numeric `u64` request IDs, a 64-container JSON nesting limit, and a 1 MiB NDJSON frame cap (exceeding 1 MiB terminates the stream with `AcpError.InvalidFrame`).
  4. Transport framing: Multi-turn sessions over byte-stream transports should use `AcpClient` (`client_initialize`, `client_new_session`, `client_send_prompt`), which retains unread trailing lines and split mid-frame bytes across valid UTF-8 framing and JSON-RPC errors (clearing buffered partial state on invalid UTF-8 transport errors), replies `-32601` echoing numeric or string peer IDs on unsupported reverse Agent→Client requests without aborting in-flight calls, and skips late responses to up to 64 abandoned request IDs. The standalone one-shot helpers (`initialize_handshake`, `new_session`, `send_prompt`) allocate a fresh buffer per call and do not carry unread bytes to subsequent calls.

### 3. Reproducible WASM Micro-Benchmark (`node bench/bench_wasm.mjs docs/blood_acp.wasm 10000`)

| ACP v1 Frame | Throughput | p50 Latency | p95 Latency |
|---|---:|---:|---:|
| `session/cancel` (notification) | `448,601` frames/s | `1.9 µs` | `2.1 µs` |
| `malformed` (`-32700` ParseError) | `431,047` frames/s | `2.0 µs` | `2.3 µs` |
| `session/new` | `265,714` frames/s | `3.3 µs` | `3.8 µs` |
| `session/prompt` (2 streamed frames) | `195,258` frames/s | `4.6 µs` | `5.4 µs` |
| `initialize` handshake | `165,343` frames/s | `5.1 µs` | `7.0 µs` |

---

## Quick Start

### 1. Run Native Tests &amp; Echo Agent (`blood v0.0.28`)

```bash
blood check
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
# Native standalone release binary (~290.0 KiB on Windows x64)
blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood

# Standalone WebAssembly binary (51.3 KiB Brotli, 0 host imports)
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

| Method | Direction | Status (`v0.2.1`) | Roadmap |
|---|---|---|---|
| `initialize` | Client → Agent | Implemented | `protocolVersion`, `clientCapabilities.fs`, `clientInfo`, `agentInfo` |
| `session/new` | Client → Agent | Implemented | `cwd`, `mcpServers` count, returns `sessionId` |
| `session/prompt` | Client → Agent | Partial | `ContentBlock[]` text items, returns `stopReason` (`resource_link` in `v0.3.0`) |
| `session/update` | Agent → Client | Partial | Streams `agent_message_chunk` &amp; `agent_thought_chunk` (`tool_call` &amp; `plan` in `v0.3.0`) |
| `session/cancel` | Client → Agent | Implemented | Decoded notification; emits no reply frame per JSON-RPC 2.0 |
| `session/load`, `authenticate`, string IDs, `resource_link` | Client → Agent | Planned (`v0.3.0`) | Plus Go &amp; `agent-client-protocol` Rust crate CI benchmarks |
| `fs/*`, `terminal/*` reverse calls | Agent → Client | Planned (`v0.4.0`) | Compile-time effect-capability sandboxing (`needs { FsCap, TerminalCap }`) |

---

## Documentation &amp; Community

- [Architecture &amp; FFI Memory Layout](docs/ARCHITECTURE.md)
- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [WASM Benchmark Script](bench/bench_wasm.mjs)
- [Releases (WASM + Demo Video)](https://github.com/mehdifanai/blood-acp/releases)

---

Maintained by [Mehdi Fanai](https://mehdifanai.github.io/) ([GitHub](https://github.com/mehdifanai) · [X `@drmehdifanai`](https://x.com/drmehdifanai)). MIT License.
