<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
  <img src="docs/assets/logo-dark.svg" alt="blood-acp" width="380" />
</picture>

A `204.0 KiB` native &amp; `22.9 KiB` Brotli WASM Agent Client Protocol (ACP v1) SDK in pure [Blood](https://blood-lang.org).

[Live Playground](https://blood-acp.pages.dev/) · [Benchmarks](#benchmarks) · [Why Algebraic Effects?](#why-blood-swap-transport-effects-without-mocks) · [Quick Start](#quick-start) · [Architecture](docs/ARCHITECTURE.md) · [Releases](https://github.com/mehdifanai/blood-acp/releases)

<p>
  <a href="https://github.com/mehdifanai/blood-acp/releases"><img src="https://img.shields.io/badge/Release-v0.2.2-dc1f3a" alt="Release v0.2.2" /></a>
  <a href="https://blood-lang.org"><img src="https://img.shields.io/badge/Blood-0.0.28-dc1f3a" alt="Blood 0.0.28" /></a>
  <a href="https://github.com/mehdifanai/blood-acp/actions"><img src="https://github.com/mehdifanai/blood-acp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://blood-acp.pages.dev/"><img src="https://img.shields.io/badge/WASM-22.9_KiB_br_%7C_0_imports-141312?labelColor=dc1f3a" alt="22.9 KiB Brotli WASM, 0 host imports" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-141312" alt="MIT License" /></a>
</p>

</div>

> [!NOTE]
> Pre-alpha (`v0.2.2`) on Blood `v0.0.28`. `blood-acp` implements a fused single-pass RFC 8259 byte engine (`57/57` conformance, duplicate-key &amp; lone-surrogate checks, `0` steady-state heap allocs/frame) and `camelCase` JSON-RPC 2.0 NDJSON framing for core ACP v1 (`initialize`, `session/new`, `session/prompt`, `session/update`, `session/cancel`), verified on Linux, macOS Apple Silicon (`arm64`), and Windows (`x64`).

---

## Try It Live in Your Browser (Zero Backend)

<p align="center">
  <a href="https://blood-acp.pages.dev/">
    <img src="docs/assets/hero_motion.gif" alt="blood-acp v0.2.2 duplex algebraic-effect transport animation, live benchmark race, and zero-import WASM dispatch" width="100%" />
  </a>
</p>

Live Playground (`22.9 KiB` Brotli WASM, `0` host imports): [blood-acp.pages.dev](https://blood-acp.pages.dev/) (Cloudflare Pages) · [mehdifanai.github.io/blood-acp](https://mehdifanai.github.io/blood-acp/) (GitHub Pages)

<details>
<summary>Live browser playground recording &amp; Light/Dark screenshots</summary>
<br />
<p align="center">
  <a href="https://blood-acp.pages.dev/">
    <img src="docs/assets/playground_demo.gif" alt="Real browser capture of the blood-acp WASM playground" width="100%" />
  </a>
</p>
<p align="center">
  <img src="docs/assets/playground_dark.png" alt="blood-acp playground in Dark mode" width="49%" />
  <img src="docs/assets/playground_light.png" alt="blood-acp playground in Light mode" width="49%" />
</p>
</details>

---

## Why Blood? Swap Transport Effects Without Mocks

All JSON-RPC I/O sits behind an explicit algebraic-effect `service Transport` boundary. The same protocol handlers (`client_initialize`, `client_new_session`, `client_send_prompt`) execute unmodified over OS stdio in production and over pure in-memory layers in `blood test`, without mock frameworks or monkey-patching:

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
  <img src="docs/assets/benchmarks.svg" alt="blood-acp v0.2.2 benchmark comparison against C++20, Rust stdlib, Rust serde_json, TypeScript SDK, and Python SDK" width="100%" />
</p>

Every compiled peer passes the identical `57/57` RFC 8259 + ACP v1 conformance gate (`-O3 LTO`, `64 KiB` stdio; `> 1.00×` = Blood faster, `< 1.00×` = peer faster):

| Target (`session/prompt` live stdio) | macOS arm64 (`50k` pipe) | Windows x64 (`10k` stream) | Cold Start (macOS / Win) | Artifact |
|---|---:|---:|---:|---:|
| **`blood-acp` (`v0.2.2`, pure Blood)** | **`4.62M /s` (`1.00×`)** | **`242k /s` (`1.00×`)** | **`1.24 ms` / `6.29 ms`** | **`22.9 KiB` br WASM · `204 KiB` exe** |
| C++20 (`-O3 -flto`, `57/57`) | `3.75M /s` (`1.23×`) | `278k /s` (`0.87×`) | `1.06 ms` / `5.36 ms` | `54 KiB` dyn / `145 KiB` exe |
| Rust stdlib (`-O3 LTO`, `57/57`) | `3.56M /s` (`1.30×`) | `234k /s` (`1.03×`) | `1.48 ms` / `6.03 ms` | `312 KiB` / `139 KiB` exe |
| Rust `serde_json` (`-O3 LTO`, `57/57`) | `1.29M /s` (`3.57×`) | — | `1.31 ms` / — | `328 KiB` Mach-O |
| TypeScript (`@agentclientprotocol/sdk`) | — | `25.2k /s` (`9.59×`) | — / `180.4 ms` (`28.7×`) | `11.3 MiB` + Node |
| Python (`agent-client-protocol`) | — | `4.7k /s` (`51.2×`) | — / `971.0 ms` (`154×`) | `24.7 MiB` + Python |

Full methodology, 1-by-1 RTT tables, `blood bench` (`90.5 ns/iter` macOS arm64 / `178.3 ns/iter` Windows x64), WASM micro-benchmarks, honest `< 1.00×` notes, and reproduction commands → **[`bench/README.md`](bench/README.md)**.

---

## Quick Start

### 1. Run Native Tests, Conformance &amp; Echo Agent (`blood v0.0.28`)

```bash
blood check
blood test
blood bench
blood run examples/echo_agent.blood
```

Pipe official ACP v1 NDJSON frames incrementally into `examples/echo_agent.blood`:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":false}},"clientInfo":{"name":"zed","version":"0.200"}}}
{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/workspace","mcpServers":[]}}
{"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{"sessionId":"sess-1","prompt":[{"type":"text","text":"hello from ACP"}]}}
```

### 2. Build Native Binary or Standalone WASM

```bash
# Native standalone release binary (~204.0 KiB Win x64 / ~229.1 KiB macOS arm64)
blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood

# Standalone WebAssembly binary (22.9 KiB Brotli, 0 host imports; on macOS install `brew install lld`)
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

| Method | Direction | Status (`v0.2.2`) | Roadmap |
|---|---|---|---|
| `initialize` | Client → Agent | Implemented | `protocolVersion`, `clientCapabilities.fs`, `clientInfo`, `agentInfo` |
| `session/new` | Client → Agent | Implemented | `cwd`, `mcpServers` count, returns `sessionId` |
| `session/prompt` | Client → Agent | Partial | `ContentBlock[]` text items, returns `stopReason` (`resource_link` in `v0.3.0`) |
| `session/update` | Agent → Client | Partial | Streams `agent_message_chunk` &amp; `agent_thought_chunk` (`tool_call` &amp; `plan` in `v0.3.0`) |
| `session/cancel` | Client → Agent | Implemented | Decoded notification; emits no reply frame per JSON-RPC 2.0 |
| `session/load`, `authenticate`, string IDs, `resource_link` | Client → Agent | Planned (`v0.3.0`) | Plus Go &amp; official `agent-client-protocol` Rust crate CI benchmarks |
| `fs/*`, `terminal/*` reverse calls | Agent → Client | Planned (`v0.4.0`) | Compile-time effect-capability sandboxing (`needs { FsCap, TerminalCap }`) |

---

## Documentation &amp; Community

- [Benchmarks &amp; Reproduction Guide](bench/README.md)
- [Architecture &amp; FFI Memory Layout](docs/ARCHITECTURE.md)
- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)
- [GitHub Discussions](https://github.com/mehdifanai/blood-acp/discussions)
- [Releases (WASM + Prebuilt Assets)](https://github.com/mehdifanai/blood-acp/releases)

---

Maintained by [Mehdi Fanai](https://mehdifanai.github.io/) ([GitHub](https://github.com/mehdifanai) · [X `@drmehdifanai`](https://x.com/drmehdifanai)). MIT License.
