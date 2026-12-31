<p align="center">
  <img src="docs/og-card.png" alt="blood-acp v0.2.0 — Pure-Blood Agent Client Protocol SDK and 196 KiB WASM playground" width="100%" />
</p>

# blood-acp

Pure-Blood **Agent Client Protocol (ACP v1)** SDK built on Blood `v0.0.28+` (`anomalyco/blood#13286`), with an explicit algebraic-effect `Transport` boundary, incremental non-EOF stdio streaming, and a **196.3 KiB standalone WebAssembly playground** (`0` host imports).

- **Live Playground (Cloudflare Edge):** [blood-acp.pages.dev](https://blood-acp.pages.dev/)
- **Live Playground (GitHub Pages mirror):** [mehdifanai.github.io/blood-acp](https://mehdifanai.github.io/blood-acp/)
- **Architecture & WASM ABI Docs:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [CHANGELOG.md](CHANGELOG.md) · [CONTRIBUTING.md](CONTRIBUTING.md)

## Live WASM Playground Demo

Every click below executes `acp_dispatch` directly inside the compiled `196.3 KiB` Blood WebAssembly module (`docs/blood_acp.wasm`) in the browser—zero backend server, zero JS re-implementation of the parser.

<p align="center">
  <img src="docs/assets/playground_demo.gif" alt="Live blood-acp WASM playground dispatching initialize, session/new, session/prompt, and malformed JSON frames" width="100%" />
</p>

<details>
<summary>View static Light &amp; Dark desktop screenshots</summary>

| Dark Theme | Light Theme |
|---|---|
| ![Dark playground](docs/assets/playground_dark.png) | ![Light playground](docs/assets/playground_light.png) |

</details>

## Why Algebraic Effects Fit ACP Cleanly

`service Transport` lets the exact same ACP handshake, session, and prompt handlers run unmodified across `StdioTransport` in CLI subprocesses, pure in-memory mock layers in `blood test`, and the zero-import `wasm32` C-ABI bridge:

<p align="center">
  <img src="docs/assets/effect_boundary.svg" alt="service Transport algebraic effect boundary in lib.blood" width="820" />
</p>

## Quick Start

```sh
blood check
blood test
```

Build and pipe official ACP v1 NDJSON frames into the incremental stdio echo agent (responds line-by-line without waiting for EOF):

```sh
blood build main.main -o echo_agent
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}' | ./echo_agent
```

Build the standalone WebAssembly module (requires `wasm-ld` via LLVM):

```sh
blood build blood_acp_wasm.acp_dispatch --target wasm32-unknown-unknown --emit cdylib -o docs/blood_acp.wasm
```

Call `blood_acp.wasm` directly from JavaScript / Bun / Node (`0` imports):

```js
const mod = await WebAssembly.compile(await (await fetch("blood_acp.wasm")).arrayBuffer());
const { exports: e } = new WebAssembly.Instance(mod, {});
e.__wasm_call_ctors?.();
const bytes = new TextEncoder().encode('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}');
const inPtr = e.blood_alloc(bytes.length, 16) >>> 0;
const outPtr = e.blood_alloc(4096, 16) >>> 0;
new Uint8Array(e.memory.buffer).set(bytes, inPtr);
const n = e.acp_dispatch(inPtr, bytes.length, outPtr, 4096);
console.log(new TextDecoder().decode(new Uint8Array(e.memory.buffer, outPtr, n)));
e.blood_free(inPtr, bytes.length);
e.blood_free(outPtr, 4096);
```

## ACP v1 Method Coverage (`v0.2.0`)

| Method | Direction | Status | Notes |
|---|---|---|---|
| `initialize` | Client -> Agent | Implemented | `protocolVersion`, `clientCapabilities.fs`, `clientInfo`, `agentInfo` |
| `session/new` | Client -> Agent | Implemented | `cwd`, `mcpServers` count, returns `sessionId` |
| `session/prompt` | Client -> Agent | Implemented | `ContentBlock[]` text blocks, emits `session/update` + `stopReason` |
| `session/update` | Agent -> Client | Partial | `agent_message_chunk`, `agent_thought_chunk` (`tool_call`/`plan` planned for `v0.3`) |
| `session/cancel` | Client -> Agent | Implemented | Decoded notification; emits no reply frame |
| `session/load`, `authenticate`, string IDs, `resource_link` | Client -> Agent | Not yet | Out of scope for `0.2.0` pre-alpha (numeric `u64` IDs & text blocks only) |
| `fs/*`, `terminal/*` callbacks | Agent -> Client | Not yet | Echo agent only |

## Status & Honest Limitations

Pre-alpha (`0.2.0`), verified on **Blood `v0.0.28`** (`8/8` native tests passing on Windows + LLVM 23.1.7; live non-EOF stdin/stdout streaming verified; `196.3 KiB` / `201,049` B `blood_acp.wasm` smoke-tested with `0` host imports). `run_stdio_echo_agent` streams line-by-line without waiting for EOF; `send_prompt` skips interleaved `session/update` notifications and surfaces `AcpError.Remote`. Remaining limits: numeric `u64` request IDs only, text content blocks only (no `resource_link`), `tool_call`/`plan` schemas deferred to `v0.3.0`, and `StdioTransport.recv` is single-read (use `run_stdio_echo_agent` for buffered NDJSON). Unlike MCP SDKs (`jamesward/blood-mcp`, `reality-tunnel/mcp-blood-sdk`), this package focuses strictly on ACP client/agent framing.

## License

MIT
