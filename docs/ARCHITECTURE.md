# blood-acp Architecture & Protocol Reference

## 1. Design Philosophy

`blood-acp` implements the **Agent Client Protocol (ACP v1)** over JSON-RPC 2.0 newline-delimited JSON (NDJSON) using two core Blood capabilities:

1. **Fused single-pass RFC 8259 byte validation + zero-allocation `Bytes` writer** via `validate_and_index_rpc_object` (64-container nesting limit, zero-alloc duplicate-key and bitwise lone UTF-16 surrogate checks, checked trap-free `u64` span parsing, division-free `push_u64_fast`, `0` steady-state heap allocations/frame), emitting official ACP v1 `camelCase` wire keys (`protocolVersion`, `clientCapabilities`, `sessionId`, `stopReason`) and `ContentBlock[]` arrays.
2. **Explicit algebraic effects (`service Transport`, `FsReadCap`, `FsWriteCap`, `TerminalCap`)** so client, agent, and host-permission boundaries are checked by the Blood type system:
   - **Transport boundary (`needs { Transport } fails { AcpError }`):** Production CLI servers use `run_stdio_echo_agent` over `std.sys.Stdio` on Windows and `run_posix_stdio_echo_agent` over raw POSIX fd 0/1 (`std.os.Libc.read`/`write` with `EINTR` retry, bypassing `Stdio` effect overhead) on Linux and macOS. Both use a `64 KiB` read buffer, `128 KiB` write buffer (`120 KiB` flush watermark), reusable `KeyStack` state, a zero-copy `chunk.view_of()` fast path when `pending` is empty, SIMD `std.bytes.find_byte` newline scanning, a 1 MiB frame cap, and per-line invalid-UTF-8 `-32700` recovery without dropping earlier valid lines in the same read batch. Custom `str`-based `Transport` servers use `serve_frames_until_eof`.
   - **Host capability sandbox (`needs { FsReadCap, FsWriteCap, TerminalCap }`):** Reverse Agent→Client callbacks (`fs/read_text_file`, `fs/write_text_file`, `terminal/create`, `terminal/output`, `terminal/wait_for_exit`, `terminal/kill`, `terminal/release`) require the exact corresponding Blood effect service. Functions declaring only `needs { FsReadCap }` cannot compile calls to `FsWriteCap` or `TerminalCap`. At the host boundary, `Denied*Cap` layers fail closed (`AcpError.CapabilityDenied` → ACP v1 `-32601`), while `SandboxMock*Cap` or custom host layers handle permitted calls.
   - Multi-turn clients use `AcpClient` (`new_client`, `client_initialize`, `client_new_session`, `client_send_prompt`) so unread trailing lines and split mid-frame bytes are preserved across calls.
   - Native unit tests inject pure in-memory layers (`MockInitTransport`, `MockSessionTransport`, `MockPromptTransport`, `Denied*Cap`, `SandboxMock*Cap`, or `std.sys.Stdio.Capture`) with `provide { ... }`.
   - Browser playgrounds compile `wasm_bridge.blood` directly to a standalone `wasm32-unknown-unknown` `cdylib` (`0` host imports).

## 2. Wire Format (ACP v1 / JSON-RPC 2.0)

| Method | Kind | Wire Payload Summary |
|---|---|---|
| `initialize` | Request (`id: u64 \| str`) | `params: { protocolVersion, clientCapabilities: { fs: { readTextFile, writeTextFile }, terminal }, clientInfo: { name, version } }` -> `result: { protocolVersion: 1, agentCapabilities: { loadSession: false, ... }, authMethods: [], agentInfo }` (SDK `InitializeResult` supports custom `loadSession` and `authMethods`) |
| `session/new` | Request (`id: u64 \| str`) | `params: { cwd, mcpServers?: [...] }` -> `result: { sessionId }` (echo agent keeps lenient `cwd`/`mcpServers` for 57-frame peer parity) |
| `session/load` | Request (`id: u64 \| str`) | `params: { sessionId, cwd, mcpServers: [...] }` (`decode_load_session_request` validates non-empty `sessionId`, absolute `cwd`, and `mcpServers` array; echo agent advertises `loadSession: false` and returns `-32601` per ACP v1) |
| `authenticate` | Request (`id: u64 \| str`) | `params: { methodId }` (`decode_authenticate_request` validates non-empty `methodId`; echo agent advertises `authMethods: []` and returns `-32602`) |
| `session/prompt` | Request (`id: u64 \| str`) | `params: { sessionId, prompt: [{ type: "text", text } \| { type: "resource_link", uri, name }] }` -> streams `session/update` notification(s), then returns `result: { stopReason: "end_turn" }` |
| `session/update` | Notification (no `id`) | `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan` |
| `session/cancel` | Notification (no `id`) | `params: { sessionId }` (omitted `id` emits no reply; carrying an `id` returns `-32600 InvalidRequest`) |
| `fs/read_text_file`, `fs/write_text_file` | Reverse Request (`id: u64 \| str`) | Gated by `FsReadCap` / `FsWriteCap`; denied capabilities return `-32601`, permitted `SandboxMock*Cap` returns `{ content }` or `{}` |
| `terminal/create`, `terminal/output`, `terminal/wait_for_exit`, `terminal/kill`, `terminal/release` | Reverse Request (`id: u64 \| str`) | Gated by `TerminalCap`; denied capability returns `-32601`, permitted `SandboxMockTerminalCap` returns typed terminal payloads |

### Error & Edge-Case Handling
- Strict RFC 8259 whitespace (`0x20`, `0x09`, `0x0A`, `0x0D`) and leading UTF-8 BOM (`\u{FEFF}`) trimming across envelope, request, and response decoders (`strip_bom_trim`).
- Malformed JSON syntax, invalid UTF-8, lone UTF-16 surrogates, duplicate object keys (including `\uXXXX`-escaped equivalents), trailing bytes, `> 256` unknown keys per object (`> 1,024` active overflow keys across nested scopes), or `> 64` nested containers return `-32700 ParseError` (`"id": null`).
- Valid JSON non-objects, missing/wrong `jsonrpc`, missing/non-string `method`, non-`u64`/non-string IDs (including negative integers under `blood-acp`'s strict `u64 | str` ID profile), and explicit `"id": null` requests (including `\uXXXX`-escaped keys) return `-32600 InvalidRequest`, preserving valid numeric or string request IDs when present.
- Incoming JSON-RPC 2.0 response frames (`result` or `error` without `method`, regardless of numeric, null, or string `id`) are ignored so two peers never enter an error ping-pong loop.
- Any single NDJSON frame exceeding 1 MiB terminates the stream loop with `AcpError.InvalidFrame` rather than buffering unbounded memory.
- Stateful `AcpClient` (`recv_matching_response_line_buffered`) saves remaining unread buffer bytes on return or recoverable JSON-RPC error (clearing partial carry on invalid UTF-8 transport errors), replies `-32601` echoing numeric or string peer IDs on unsupported reverse Agent→Client requests without aborting the in-flight call, tracks up to 64 abandoned request IDs so late responses are skipped without desynchronizing subsequent calls, and surfaces `"id": null` remote JSON-RPC errors as `AcpError.Remote`.

## 3. WebAssembly C-ABI (`wasm_bridge.blood`)

Release build command:

```sh
blood build --release --opt z --lto full --target wasm32-unknown-unknown --emit cdylib -o docs/blood_acp.wasm blood_acp_wasm.acp_dispatch
```

Exported symbols (`0` host imports):
- `memory`: linear WASM memory (`--export-memory`)
- `__wasm_call_ctors()`: run once immediately after instantiation
- `blood_alloc(bytes: i32, align: i32) -> i32`: scratch allocator (`0` indicates allocation failure)
- `blood_free(ptr: i32, bytes: i32)`: frees allocated buffers
- `acp_dispatch(in_ptr: i32, in_len: i32, out_ptr: i32, out_cap: i32) -> i32`:
  - Standard zero-alloc ACP v1 NDJSON dispatch (`initialize`, `session/new`, `session/load`, `authenticate`, `session/prompt`, `session/cancel`).
  - Returns `>= 0`: number of UTF-8 NDJSON reply bytes written into `out_ptr` (`0` for notifications or ignored response frames).
  - Returns `< 0`: negative required buffer length (`-needed`); caller frees `out_ptr`, allocates `(-ret) + 64`, checks non-zero pointer, and retries.
- `acp_dispatch_sandbox(in_ptr: i32, in_len: i32, caps_mask: i32, out_ptr: i32, out_cap: i32) -> i32`:
  - Effect-sandboxed ACP v1 dispatcher supporting both standard frames and reverse Agent→Client `fs/*` & `terminal/*` callbacks (inspects the envelope first to route reverse callbacks through `/workspace` PathJail + capability layers, forwarding standard frames to `write_agent_reply_bytes`).
  - `caps_mask` bitmask: `1` (`CAP_FS_READ`), `2` (`CAP_FS_WRITE`), `4` (`CAP_TERMINAL`), `7` (`CAP_ALL`). Unset or negative bits bind `Denied*Cap` (returning `-32601`).
  - Same return-value and retry contract as `acp_dispatch`.
- `acp_check_jail(in_ptr: i32, in_len: i32, out_ptr: i32, out_cap: i32) -> i32`:
  - Pure zero-IO `PathJail` inspector accepting `{"root":"/workspace","path":"..."}` and returning `{"allowed":true,"resolved":"..."}` or `{"allowed":false,"code":-32601|-32602|-32700,"reason":"..."}`.
- Per Blood `v0.0.28` FFI rules, if any trap ever escapes a framed export, the JS host discards the instance and re-instantiates cleanly from the compiled `WebAssembly.Module`.
