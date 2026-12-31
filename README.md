<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
  <img src="docs/assets/logo-dark.svg" alt="blood-acp" width="380" />
</picture>

A `205.0 KiB` native &amp; `21.1 KiB` Brotli WASM Agent Client Protocol (ACP v1) SDK in pure [Blood](https://blood-lang.org).

[Live Playground](https://blood-acp.pages.dev/) · [Benchmarks](#benchmarks) · [Why Algebraic Effects?](#why-blood-swap-transport-effects-without-mocks) · [Quick Start](#quick-start) · [Architecture](docs/ARCHITECTURE.md) · [Releases](https://github.com/mehdifanai/blood-acp/releases)

<p>
  <a href="https://github.com/mehdifanai/blood-acp/releases"><img src="https://img.shields.io/badge/Release-v0.2.1-dc1f3a" alt="Release v0.2.1" /></a>
  <a href="https://blood-lang.org"><img src="https://img.shields.io/badge/Blood-0.0.28-dc1f3a" alt="Blood 0.0.28" /></a>
  <a href="https://github.com/mehdifanai/blood-acp/actions"><img src="https://github.com/mehdifanai/blood-acp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://blood-acp.pages.dev/"><img src="https://img.shields.io/badge/WASM-21.1_KiB_br_%7C_0_imports-141312?labelColor=dc1f3a" alt="21.1 KiB Brotli WASM, 0 host imports" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-141312" alt="MIT License" /></a>
</p>

</div>

> [!NOTE]
> Pre-alpha (`v0.2.1`) on Blood `v0.0.28`. `blood-acp` implements single-pass RFC 8259 byte validation (64-container nesting limit, `0` steady-state heap allocations/frame) and `camelCase` JSON-RPC 2.0 NDJSON framing for core ACP v1 (`initialize`, `session/new`, `session/prompt`, streaming `session/update` chunks, and `session/cancel`), verified on Linux, macOS Apple Silicon (`arm64`), and Windows (`x64`). See [ACP v1 Coverage &amp; Roadmap](#acp-v1-coverage--roadmap) for current scope.

---

## Try It Live in Your Browser (Zero Backend)

Every action below runs `docs/blood_acp.wasm` (`21.1 KiB` Brotli / `81.7 KiB` raw, `0` host/WASI imports) directly inside your browser via `@export("acp_dispatch")`:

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

Following [blood-benchmarks](https://github.com/anomalyco/blood-benchmarks) conventions (`> 1.00×` = Blood faster, `< 1.00×` = Blood slower, `0 unsafe`; curated summaries in [v0.2.1-i9-13900kf.json](bench/results/v0.2.1-i9-13900kf.json) and [v0.2.1-macos-arm64.json](bench/results/v0.2.1-macos-arm64.json), peer sources in [`bench/peers/`](bench/peers)):

### 1. Live Stdio Agent Comparison — Windows x64 (`Intel Core i9-13900KF`, 5 Languages)

All five agents were measured in one run of `node bench/compare_sdks.mjs`, streaming both a `session/update` (`agent_message_chunk`) echoing the prompt payload and a `stopReason: "end_turn"` reply on every `session/prompt` turn:

| Target (Live OS Stdio Subprocess) | Cold Start (`initialize`, 15-run p50) | Blood Ratio | Live Stdio `session/prompt` (`1,000` turns) | Blood Ratio | Artifact / Deps |
|---|---:|---:|---:|---:|---:|
| C++20 (`clang++ 23.1`, `-O3 -flto` stdlib) | `5.64 ms` | `0.90×` | `20,339` /s (`45.0 µs` p50) | `0.95×` | `166.0 KiB` (`0` deps) |
| **`blood-acp` (Native `0.2.1`, single-pass RFC 8259)** | **`6.30 ms`** | **baseline** | **`19,329` /s (`47.1 µs` p50)** | **baseline** | **`205.0 KiB` (`0` deps)** |
| Rust `1.89.0` (`-O3 LTO` stdlib) | `6.29 ms` | `1.00×` | `19,037` /s (`46.8 µs` p50) | `1.02×` | `130.0 KiB` (`0` deps) |
| TypeScript (`@agentclientprotocol/sdk@2.16.1`) | `180.98 ms` | `28.7×` | `7,287` /s (`128.2 µs` p50) | `2.65×` | `11.3 MiB` + Node |
| Python (`agent-client-protocol@1.2.0`) | `968.75 ms` | `153.8×` | `1,226` /s (`751.2 µs` p50) | `15.8×` | `24.7 MiB` + Python |

### 2. Cross-Platform Verification — macOS Apple Silicon (`Apple M5 Pro`, `darwin/arm64`)

Measured on `macOS 27.2.1` (`arm64`) comparing `blood 0.0.28` against `rustc 1.101.0` and `Apple clang 21.0.0` (`-O3 -flto`, `15/15` native tests passing in dev & release):

| Target (`Apple M5 Pro`, `darwin/arm64`) | Cold Start (15-run p50) | Blood Ratio | Live Stdio `session/prompt` (`1,000` turns) | Blood Throughput / p50 Ratio | Mach-O Size |
|---|---:|---:|---:|---:|---:|
| **`blood-acp` (Native `0.2.1`)** | **`1.54 ms`** | **baseline** | **`114,878` /s (`6.7 µs` p50)** | **baseline** | **`229.1 KiB`** |
| C++20 (`Apple clang 21.0`, `-O3 -flto`) | `1.40 ms` | `0.91×` | `97,453` /s (`10.0 µs` p50) | `1.18×` / `1.49×` | `36.7 KiB` (dyn) |
| Rust `1.101.0` (`-O3 LTO` stdlib) | `1.78 ms` | `1.16×` | `95,652` /s (`10.1 µs` p50) | `1.20×` / `1.51×` | `311.7 KiB` |

<details>
<summary>Reproduce the stdio benchmarks locally (Windows, macOS, Linux)</summary>

```bash
# 1. Build the three compiled native binaries into bench/
blood build --release --opt 3 --lto full -o bench/echo_agent_blood examples/echo_agent.blood
rustc -C opt-level=3 -C lto=fat -C codegen-units=1 -C strip=symbols bench/peers/echo_agent_rust.rs -o bench/echo_agent_rust

# C++20 peer: use -fuse-ld=lld on Windows MSVC clang++; omit it on macOS Apple Clang (uses ld64 LTO natively)
clang++ -std=c++20 -O3 -flto -fuse-ld=lld bench/peers/echo_agent_cpp.cpp -o bench/echo_agent_cpp   # Windows / Linux LLD
clang++ -std=c++20 -O3 -flto bench/peers/echo_agent_cpp.cpp -o bench/echo_agent_cpp                # macOS Apple Clang

# 2. (Optional) Point env vars at local installs of @agentclientprotocol/sdk@2.16.1 and agent-client-protocol==1.2.0
#    ACP_BENCH_TS_SCRIPT=/path/to/echo_agent_ts.mjs
#    ACP_BENCH_PY_EXE=/path/to/venv/python  ACP_BENCH_PY_SCRIPT=bench/peers/echo_agent_py.py
node bench/compare_sdks.mjs
```

</details>

### 3. In-Process Native (`blood bench`) &amp; WASM Micro-Benchmarks (`10,000` frames)

- Native `blood bench` (`bench_dispatch_prompt`): **`219.3 ns/iter`** (`643.0 MB/s`, ~`4.56M` frames/s, `0` steady-state heap allocs/frame) on `i9-13900KF`, and **`118.7 ns/iter`** (`1,188.4 MB/s`, `2.0 MiB` RSS) on `Apple M5 Pro`.
- WASM cold start (15-run p50 compile + instantiate + first `initialize` inside live Node, no OS spawn): **`0.32 ms`** on Windows x64 / **`0.15 ms`** on Apple M5 Pro.

| ACP v1 Frame (`docs/blood_acp.wasm`, `21.1 KiB` Brotli) | Windows x64 (`Node v24`) | Win p50 | Apple M5 Pro (`Node v26`) | macOS p50 |
|---|---:|---:|---:|---:|
| `session/cancel` (notification) | `949,983` /s | `0.8 µs` | `3,432,887` /s | `0.25 µs` |
| `malformed` (`-32700` ParseError) | `707,764` /s | `1.2 µs` | `3,729,604` /s | `0.21 µs` |
| `session/new` | `527,746` /s | `1.5 µs` | `2,256,594` /s | `0.37 µs` |
| `session/prompt` (2 streamed frames) | `457,078` /s | `1.8 µs` | `2,054,759` /s | `0.42 µs` |
| `initialize` handshake | `336,534` /s | `2.3 µs` | `1,078,909` /s | `0.67 µs` |

### 4. Performance Notes &amp; Honest Limitations (`< 1.00×`)

- Peer results (`>= 1.00×`): On `session/prompt`, `blood-acp` roughly matches `-O3 LTO` Rust on Windows (`1.02×` throughput, `47.1 µs` vs `46.8 µs` p50) and beats both Rust (`1.20×` throughput / `1.51×` p50) and Apple Clang C++20 (`1.18×` / `1.49×`) on Apple M5 Pro. Native cold start matches Rust on Windows (`1.00×`, `6.30 ms` vs `6.29 ms`), beats Rust on Apple M5 Pro (`1.16×`, `1.54 ms` vs `1.78 ms`), and runs `28.7×` / `153.8×` faster than the official TypeScript and Python SDKs.
- Artifact size progress: Compared to the published `v0.2.0` release asset (`49.8 KiB` Brotli / `196.3 KiB` raw at `b4a83d4`), the single-pass byte engine shrinks `docs/blood_acp.wasm` by 58% in both Brotli (`21.1 KiB`) and raw (`81.7 KiB`) size. Against the later post-`v0.2.0` build at `8a08bab` ([v0.2.0-i9-13900kf.json](bench/results/v0.2.0-i9-13900kf.json), `45.6 KiB` Brotli / `180.4 KiB` raw), that is a 54% Brotli / 55% raw reduction.
- Byte-engine throughput progress: Against the same Rust peer and harness on Windows (separate runs; pre-byte-engine baseline at `1d800b6`), `blood-acp` moved from `0.94×` (`17,036` /s) to `1.02×` (`19,329` /s) on `session/prompt` and from `0.79×` (`15,997` /s) to `0.92×` (`19,553` /s) on `session/new` while retaining full RFC 8259 + UTF-8 + 64-container depth validation.
- Limitations &amp; where Blood trails (`< 1.00×`):
  1. Compiled systems peers (`0.90×–0.91×` cold start vs C++20; `0.95×` Windows `session/prompt` vs C++20; `0.86×–0.93×` `session/new` vs Rust &amp; C++20): Both Rust and C++20 local baselines use lightweight key-value scanners without full RFC 8259 validation, whereas `blood-acp` validates every token and UTF-8 sequence. Comparisons against Go and the official `agent-client-protocol` Rust crate (`tokio` + `serde_json`) are planned for Linux CI.
  2. Protocol scope: Official TypeScript and Python SDKs implement the full ACP v1/v2 surface. `blood-acp v0.2.1` covers core ACP v1 methods with numeric `u64` agent request IDs, a 64-container JSON nesting limit, and a 1 MiB NDJSON frame cap (exceeding 1 MiB flushes prior replies and terminates the stream with `AcpError.InvalidFrame`).
  3. Transport framing: Multi-turn sessions over byte-stream transports should use `AcpClient` (`client_initialize`, `client_new_session`, `client_send_prompt`), which retains unread trailing lines and split mid-frame bytes across valid UTF-8 framing and JSON-RPC errors (clearing buffered partial state on invalid UTF-8 transport errors), replies `-32601` echoing numeric or string peer IDs on unsupported reverse Agent→Client requests without aborting in-flight calls, and skips late responses to up to 64 abandoned request IDs. The standalone one-shot helpers (`initialize_handshake`, `new_session`, `send_prompt`) allocate a fresh buffer per call and do not carry unread bytes to subsequent calls.

---

## Quick Start

### 1. Run Native Tests, Benchmarks &amp; Echo Agent (`blood v0.0.28`)

```bash
blood check
blood test
blood bench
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
# Native standalone release binary (~205.0 KiB Win x64 / ~229.1 KiB macOS arm64)
blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood

# Standalone WebAssembly binary (21.1 KiB Brotli, 0 host imports; on macOS install `brew install lld` for wasm-ld)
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
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)
- [GitHub Discussions](https://github.com/mehdifanai/blood-acp/discussions)
- [Releases (WASM + Prebuilt Assets)](https://github.com/mehdifanai/blood-acp/releases)

---

Maintained by [Mehdi Fanai](https://mehdifanai.github.io/) ([GitHub](https://github.com/mehdifanai) · [X `@drmehdifanai`](https://x.com/drmehdifanai)). MIT License.
