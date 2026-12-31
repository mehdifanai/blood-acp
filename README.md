<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
  <img src="docs/assets/logo-dark.svg" alt="blood-acp" width="380" />
</picture>

A pure-[Blood](https://blood-lang.org) Agent Client Protocol (ACP v1) SDK (`v0.9.1` pre-1.0) — fused single-pass RFC 8259 framing (`78.2 ns/iter`), `PathJail` workspace enforcement (`std.sys.Fs` + `MemFs`), compile-time algebraic-effect capability sandboxing (`FsReadCap`, `FsWriteCap`, `TerminalCap`, `AuthCap`, `PermissionCap`), `SessionStore` history replay, `pkg/verify` property checks, Zed &amp; Neovim (`codecompanion.nvim`) configs, and a `0`-import 3-export standalone WebAssembly build.

[Live Playground](https://blood-acp.pages.dev/) · [Benchmarks](#benchmarks) · [Effect Sandboxing &amp; PathJail](#why-blood-compile-time-effect-capability-sandboxing--transport-swapping) · [Editor Setup](examples/editors/README.md) · [Quick Start](#quick-start) · [Architecture](docs/ARCHITECTURE.md) · [Releases](https://github.com/mehdifanai/blood-acp/releases)

<p>
  <a href="https://github.com/mehdifanai/blood-acp/releases"><img src="https://img.shields.io/badge/Release-v0.9.1-dc1f3a" alt="Release v0.9.1" /></a>
  <a href="https://blood-lang.org"><img src="https://img.shields.io/badge/Blood-0.0.28-dc1f3a" alt="Blood 0.0.28" /></a>
  <a href="https://github.com/mehdifanai/blood-acp/actions"><img src="https://github.com/mehdifanai/blood-acp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://github.com/mehdifanai/blood-acp/actions/workflows/blood-scan.yml"><img src="https://github.com/mehdifanai/blood-acp/actions/workflows/blood-scan.yml/badge.svg?branch=main" alt="Blood Scan" /></a>
  <a href="https://blood-acp.pages.dev/"><img src="https://img.shields.io/badge/WASM-0_host_imports-141312?labelColor=dc1f3a" alt="Zero-import WASM" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-141312" alt="MIT License" /></a>
</p>

</div>

> [!NOTE]
> Pre-1.0 release candidate (`v0.9.1`) on Blood `v0.0.28`. `blood-acp` provides a fused single-pass RFC 8259 byte engine (`78.20 ns/iter`, `1,803.1 MB/s`, `0` steady-state heap allocs/frame on `dispatch_ndjson_bytes_with_state` / `acp_dispatch`), `24/24` native Blood tests (including 800 randomized `pkg/verify` property trials &amp; real `std.sys.MemFs` jailed file I/O), `69/69` live stdio conformance, `10/10` editor stdio + config checks, and `15/15` `v0.9.0` WASM &amp; PathJail conformance checks.
> The dispatcher, `dispatch_sandboxed_ndjson_bytes`, `decode_envelope`, `decode_load_session_request`, `decode_authenticate_request`, `decode_set_mode_request`, reverse-callback decoders (`fs/*`, `terminal/*`), and `encode_*_id` reply helpers accept both `u64` and string `RequestId` values (strict `u64 | str` profile). The other typed client/server helpers (`decode_initialize_request`, `decode_new_session_request`, `decode_prompt_request`, `decode_*_response`, and `encode_*_request` / `encode_*_result`) remain `u64`-only. The bundled echo agent advertises `loadSession: false` and `authMethods: []`.

---

## Try It Live in Your Browser (Zero Backend)

<p align="center">
  <a href="https://blood-acp.pages.dev/">
    <img src="docs/assets/hero_motion.gif" alt="blood-acp v0.2.3 duplex algebraic-effect transport animation, live benchmark race, and zero-import WASM dispatch" width="100%" />
  </a>
</p>

Live Playground (`48.7 KiB` Brotli WASM, `0` host imports, 3 exports: `acp_dispatch` + `acp_dispatch_sandbox` + `acp_check_jail`): [blood-acp.pages.dev](https://blood-acp.pages.dev/) (Cloudflare Pages) · [mehdifanai.github.io/blood-acp](https://mehdifanai.github.io/blood-acp/) (GitHub Pages)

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

## Why Blood? Compile-Time Effect-Capability Sandboxing &amp; Transport Swapping

Blood tracks side effects in function signatures. `blood-acp` uses algebraic effects for **two** boundaries that mainstream ACP SDKs enforce only by runtime convention:

1. **Compile-time host capability sandboxing (`FsReadCap`, `FsWriteCap`, `TerminalCap`):** A read-only agent declaring `needs { FsReadCap }` literally **cannot compile** a call to `FsWriteCap.write_text_file` or `TerminalCap.create_terminal`. At the host boundary, `provide` wires each capability independently to a real handler, a deterministic `SandboxMock*Cap`, or a fail-closed `Denied*Cap` (mapping denied reverse callbacks to ACP v1 `-32601`):

```blood
// Compile-time least-privilege: cannot touch FsWriteCap or TerminalCap
fn inspect_manifest(path: str) -> str needs { FsReadCap } fails { AcpError } {
    FsReadCap.read_text_file(FsReadTextFileParams {
        session_id: "sess_01",
        path: path.clone(),
        has_line: false,
        line: 0,
        has_limit: false,
        limit: 0,
    })?
}

// Host boundary: grant FsReadCap, fail-closed on FsWriteCap and TerminalCap
provide { SandboxMockFsReadCap, DeniedFsWriteCap, DeniedTerminalCap } {
    let reply = handle_reverse_callback_line(frame)
}
```

2. **Swappable `service Transport` without a mocking framework:** The same client handlers (`client_initialize`, `client_new_session`, `client_send_prompt`) execute unmodified over OS stdio in production and over pure in-memory layers in `blood test`. The native echo agent (`run_stdio_echo_agent` on Windows; `run_posix_stdio_echo_agent` via raw POSIX fd `0`/`1` on Linux/macOS) and the `48.7 KiB` Brotli WASM module share the same parser and dispatcher directly:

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
  <img src="docs/assets/effect_boundary.svg" alt="ACP v1 client handlers calling service Transport backed by StdioTransport, MockTransport, or a custom Transport layer" width="100%" />
</p>

---

## Benchmarks

<p align="center">
  <img src="docs/assets/benchmarks.svg" alt="blood-acp v0.2.3 benchmark comparison against C++20, Rust stdlib, Rust serde_json, TypeScript SDK, and Python SDK" width="100%" />
</p>

Every compiled peer passes the identical `57/57` strict-profile conformance gate (`-O3 LTO`, `> 1.00×` = Blood faster, `< 1.00×` = peer faster):

| Target (`session/prompt` live stdio) | macOS arm64 (`50k` pipe) | Windows x64 (`10k` stream) | Cold Start (macOS / Win) | Artifact |
|---|---:|---:|---:|---:|
| **`blood-acp` (`v0.2.3`, pure Blood)** | **`3.32M /s` (`1.00×`)** | **`485k /s` (`1.00×`)** | **`1.65 ms` / `3.53 ms`** | **`23.4 KiB` br WASM · `203 KiB` exe** |
| C++20 (`-O3 -flto`, `57/57`) | `4.14M /s` (`0.80×`) | `545k /s` (`0.89×`) | `0.99 ms` / `3.38 ms` | `54 KiB` dyn / `145 KiB` exe |
| Rust stdlib (`-O3 LTO`, `57/57`) | `4.04M /s` (`0.82×`) | `483k /s` (`1.00×`) | `1.21 ms` / `3.85 ms` | `312 KiB` / `139 KiB` exe |
| Rust `serde_json` (`-O3 LTO`, `57/57`) | `1.65M /s` (`2.02×`) | — | `1.28 ms` / — | `344 KiB` Mach-O |
| TypeScript (`@agentclientprotocol/sdk`) | — | `71.5k /s` (`6.78×`) | — / `100.0 ms` (`28.3×`) | `11.3 MiB` + Node |
| Python (`agent-client-protocol`) | — | `11.3k /s` (`42.9×`) | — / `566.8 ms` (`161×`) | `24.7 MiB` + Python |

- **Highlights (`v0.9.0` &amp; `v0.2.3` cross-OS baseline):** Fresh `v0.9.0` reused-state in-process `blood bench` reaches **`78.20 ns/iter` (`1,803.1 MB/s`, `4.3 MiB` peak RSS)** on Windows x64 (`88.13 ns/iter` on macOS arm64 in `v0.2.3`); `v0.9.0` 3-export zero-import WASM (`48.7 KiB` Brotli, `--opt z`) reaches **`639k–1.68M /s`** (`0.23 ms` cold start) in Node v24. In the `v0.2.3` cross-OS stdio comparison, Windows `10k` unthrottled pipe reaches **`1.29M /s`** (`1.02×` Rust stdlib, `0.96×` C++20) and macOS 1-by-1 `session/prompt` RTT hits **`126.0k /s`** (`1.11×` Rust stdlib, `1.20×` `serde_json`, `0.90×` C++20).
- Full methodology, 1-by-1 RTT tables, WASM micro-benchmarks, `< 1.00×` notes, and reproduction commands → **[`bench/README.md`](bench/README.md)**.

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

### 2. Drop-In Editor Integration (Zed &amp; Neovim)

Build the native stdio binary and point your ACP v1 editor directly at it (ready-to-use configs in [`examples/editors/`](examples/editors/README.md)):

```bash
blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood
node examples/editors/verify_editor_stdio.mjs --bin ./echo_agent
```

| Editor / Client | Ready Config |
|---|---|
| **Zed** (`agent_servers`) | [`examples/editors/zed.settings.json`](examples/editors/zed.settings.json) |
| **Neovim** (`codecompanion.nvim` `type = "acp"` adapter) | [`examples/editors/neovim.lua`](examples/editors/neovim.lua) |

### 3. Build Standalone WebAssembly (`acp_dispatch` + `acp_dispatch_sandbox` + `acp_check_jail`)

```bash
# Native standalone release binary (~208.5 KiB Win x64 in v0.9.0; ~213.0 KiB macOS arm64 in v0.2.3)
blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood

# Standalone WebAssembly binary (built fresh in CI/Pages and published on GitHub Releases as `blood_acp.wasm`; 48.7 KiB Brotli / 140.2 KiB raw in v0.9.0, 0 host imports, 3 exports; on macOS install `brew install lld`)
blood build --release --opt z --lto full --target wasm32-unknown-unknown --emit cdylib -o blood_acp.wasm blood_acp_wasm.acp_dispatch
```

### 4. Embed `blood_acp.wasm` in Any Browser or JS Runtime

Download `blood_acp.wasm` from [GitHub Releases](https://github.com/mehdifanai/blood-acp/releases) or build it with the command above:

```js
const bytes = await (await fetch("blood_acp.wasm")).arrayBuffer();
const { instance } = await WebAssembly.instantiate(bytes, {});
instance.exports.__wasm_call_ctors?.();
const { memory, blood_alloc, blood_free, acp_dispatch_sandbox } = instance.exports;

const input = new TextEncoder().encode(
  JSON.stringify({
    jsonrpc: "2.0",
    id: "fs-read-1",
    method: "fs/read_text_file",
    params: { sessionId: "sess_1", path: "/workspace/lib.blood" },
  })
);
const inPtr = blood_alloc(input.length, 16) >>> 0;
const outPtr = blood_alloc(4096, 16) >>> 0;
new Uint8Array(memory.buffer).set(input, inPtr);
// capsMask bits: 1 = FsReadCap, 2 = FsWriteCap, 4 = TerminalCap (1 => read-only sandbox)
const n = acp_dispatch_sandbox(inPtr, input.length, 1, outPtr, 4096);
console.log(new TextDecoder().decode(new Uint8Array(memory.buffer, outPtr, n)));
blood_free(inPtr, input.length);
blood_free(outPtr, 4096);
```

---

## ACP v1 Coverage &amp; Roadmap

| Method / Subsystem | Direction | Status (`v0.9.1`) | Details / Road to `v1.0.0` |
|---|---|---|---|
| `initialize` | Client → Agent | Implemented | `protocolVersion`, `clientCapabilities.fs`, `authMethods` (`u64` &amp; string IDs in dispatcher) |
| `session/new` | Client → Agent | Implemented | `cwd`, `mcpServers`, returns `sessionId` (`u64` &amp; string IDs in dispatcher) |
| `session/load` &amp; `SessionStore` | Client → Agent | Implemented | `decode_load_session_request` + `SessionStore` history replay (`user_message_chunk`/`agent_message_chunk`) + `-32002` missing-session reply |
| `authenticate` &amp; `AuthCap` | Client → Agent | Implemented | `decode_authenticate_request` + algebraic-effect `AuthCap` (`DeniedAuthCap` / `TokenAuthCap`) |
| `session/set_mode` &amp; `session/request_permission` | Bidirectional | Implemented | Mode validation (`default`/`architect`/`code`/`ask`), `current_mode_update`, and HITL `PermissionCap` (`AllowOncePermissionCap` / `AutoDenyPermissionCap`) |
| `session/prompt` | Client → Agent | Implemented | Ordered `ContentBlock[]` (`text` + `resource_link` with required `uri` &amp; `name`), returns `stopReason` |
| `session/update` | Agent → Client | Implemented | `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `current_mode_update` |
| `session/cancel` | Client → Agent | Implemented | Decoded notification; emits no reply frame per JSON-RPC 2.0 |
| `fs/*`, `terminal/*` + `PathJail` + `TerminalPolicy` | Agent → Client | Implemented | Compile-time `FsReadCap`/`FsWriteCap`/`TerminalCap`, `std.sys.Fs` + `MemFs` jailed 1-based line/limit read &amp; bounded write, `pkg/verify` 800-trial property checks, and WASM `acp_dispatch_sandbox` + `acp_check_jail` |
| `v1.0.0` Stabilization | Ecosystem | Planned (`v1.0.0`) | Blood `1.0` ABI stabilization + Go &amp; official Rust ACP crate Linux CI peer comparisons |

---

## Documentation &amp; Community

- [Editor Integration Guide (Zed &amp; Neovim)](examples/editors/README.md)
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
