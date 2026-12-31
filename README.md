# blood-acp

Pure-Blood **Agent Client Protocol (ACP v1)** SDK built on Blood `v0.0.28+` (`anomalyco/blood#13286`).

- **Live browser playground:** [mehdifanai.github.io/blood-acp](https://mehdifanai.github.io/blood-acp/) (runs a real 196.3 KiB / 201 KB `blood_acp.wasm` binary with zero host imports and zero backend).
- **Official ACP v1 wire format:** `camelCase` JSON-RPC 2.0 NDJSON framing via `std.json.Writer` and `std.json.Cursor` (`initialize`, `session/new`, `session/prompt` with `ContentBlock[]`, `session/update` streaming notifications, `session/cancel`, and standard error codes).
- **Explicit effect boundary (`service Transport`):** `StdioTransport` runs over `std.sys.Stdio`, tests swap in pure `Mock*Transport` / `std.sys.Stdio.Capture` layers via `provide { ... }`, and `wasm_bridge.blood` exports `acp_dispatch` directly to `wasm32-unknown-unknown`.

![Transport effect boundary](docs/assets/effect_boundary.svg)

## Quick Start

```sh
blood check
blood test
```

Build and run the NDJSON stdio echo agent (from the package root):

```sh
blood build main.main -o echo_agent
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}' | ./echo_agent
```

Build the standalone WebAssembly module (requires `wasm-ld` via LLVM):

```sh
blood build blood_acp_wasm.acp_dispatch --target wasm32-unknown-unknown --emit cdylib -o docs/blood_acp.wasm
```

## ACP v1 Method Coverage (`v0.2.0`)

| Method | Direction | Status | Notes |
|---|---|---|---|
| `initialize` | Client -> Agent | Implemented | `protocolVersion`, `clientCapabilities.fs`, `clientInfo`, `agentInfo` |
| `session/new` | Client -> Agent | Implemented | `cwd`, `mcpServers` count, returns `sessionId` |
| `session/prompt` | Client -> Agent | Implemented | `ContentBlock[]` text blocks, emits `session/update` + `stopReason` |
| `session/update` | Agent -> Client | Partial | `agent_message_chunk`, `agent_thought_chunk` (`tool_call`/`plan` planned for v0.3) |
| `session/cancel` | Client -> Agent | Implemented | Decoded notification; emits no reply frame |
| `session/load`, `authenticate`, string IDs, `resource_link` | Client -> Agent | Not yet | Out of scope for `0.2.0` pre-alpha (numeric `u64` IDs & text blocks only) |
| `fs/*`, `terminal/*` callbacks | Agent -> Client | Not yet | Echo agent only |

## Limitations & Status

Pre-alpha (`0.2.0`), tested on Blood `v0.0.28` (native `8/8` passing on Windows + LLVM 23.1.7; live `blood_acp.wasm` smoke-tested with `0` imports). `run_stdio_echo_agent` streams line-by-line without waiting for EOF; `send_prompt` skips interleaved `session/update` notifications and surfaces `AcpError.Remote`. Remaining limits: numeric `u64` request IDs only, text content blocks only (no `resource_link`), `tool_call`/`plan` schemas deferred to `0.3.0`, and `StdioTransport.recv` is single-read (use `run_stdio_echo_agent` for buffered NDJSON). Unlike MCP SDKs (`jamesward/blood-mcp`, `reality-tunnel/mcp-blood-sdk`), this package targets ACP client/agent session framing.

## License

MIT
