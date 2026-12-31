# blood-acp Architecture & Protocol Reference

## 1. Design Philosophy

`blood-acp` implements the **Agent Client Protocol (ACP v1)** over JSON-RPC 2.0 newline-delimited JSON (NDJSON) using Blood's two standout systems features:

1. **Zero-copy JSON parsing & typed encoding** via `std.json.Cursor` and `std.json.Writer`, emitting exact official ACP v1 `camelCase` wire keys (`protocolVersion`, `clientCapabilities`, `sessionId`, `stopReason`) and `ContentBlock[]` arrays.
2. **Explicit algebraic effects (`service Transport`)** so client/agent protocol logic (`needs { Transport } fails { AcpError }`) is completely decoupled from I/O:
   - Production CLI processes inject `StdioTransport` (or `run_stdio_echo_agent`, which buffers `std.sys.Stdio.read_in` line-by-line so responses flush before EOF without deadlocking interactive editors).
   - Native unit tests inject pure in-memory layers (`MockInitTransport`, `MockSessionTransport`, `MockPromptTransport`, or `std.sys.Stdio.Capture`) with `provide { ... }`.
   - Browser playgrounds compile `wasm_bridge.blood` directly to a standalone `wasm32-unknown-unknown` `cdylib` (`0` host imports).

## 2. Wire Format (ACP v1 / JSON-RPC 2.0)

| Method | Kind | Wire Payload Summary |
|---|---|---|
| `initialize` | Request (`id: u64`) | `params: { protocolVersion, clientCapabilities: { fs: { readTextFile, writeTextFile }, terminal }, clientInfo: { name, version } }` -> `result: { protocolVersion: 1, agentCapabilities, agentInfo }` |
| `session/new` | Request (`id: u64`) | `params: { cwd, mcpServers: [...] }` -> `result: { sessionId }` |
| `session/prompt` | Request (`id: u64`) | `params: { sessionId, prompt: [{ type: "text", text }] }` -> streams `session/update` notification(s), then returns `result: { stopReason: "end_turn" }` |
| `session/update` | Notification (no `id`) | `params: { sessionId, update: { sessionUpdate: "agent_message_chunk" \| "agent_thought_chunk", content: { type: "text", text } } }` |
| `session/cancel` | Notification (no `id`) | `params: { sessionId }` (JSON-RPC 2.0 forbids replying to notifications) |

### Error & Edge-Case Handling
- Leading UTF-8 BOM (`\u{FEFF}`) is stripped consistently across envelope, request, and response decoders (`strip_bom_trim`) for safe Windows PowerShell and file piping.
- JSON-RPC remote error replies (`{"error":{"code":...,"message":...}}`) surface as typed `AcpError.Remote { code, message }`.
- `send_prompt` loops past interleaved `session/update` notifications until the matching numeric response `id` arrives.
- Requests missing `id` on `initialize`, `session/new`, `session/prompt`, or malformed `session/cancel` notifications emit no reply frame per JSON-RPC 2.0.

## 3. WebAssembly C-ABI (`wasm_bridge.blood`)

Build command:

```sh
blood build blood_acp_wasm.acp_dispatch --target wasm32-unknown-unknown --emit cdylib -o docs/blood_acp.wasm
```

Exported symbols (0 host imports):
- `memory`: linear WASM memory (`--export-memory`)
- `__wasm_call_ctors()`: run once immediately after instantiation
- `blood_alloc(bytes: i32, align: i32) -> i32`: scratch allocator (`0` indicates allocation failure)
- `blood_free(ptr: i32, bytes: i32)`: frees allocated buffers
- `acp_dispatch(in_ptr: i32, in_len: i32, out_ptr: i32, out_cap: i32) -> i32`:
  - Returns `>= 0`: number of UTF-8 NDJSON reply bytes written into `out_ptr` (`0` for notifications).
  - Returns `< 0`: negative required buffer length (`-needed`); caller frees `out_ptr`, allocates `(-ret) + 64`, checks non-zero pointer, and retries.
  - Per Blood `v0.0.28` FFI rules, if any trap ever escapes a framed export, the JS host discards the instance and re-instantiates cleanly from the compiled `WebAssembly.Module`.
