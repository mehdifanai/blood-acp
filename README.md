# blood-acp

Minimal, pure-Blood **Agent Client Protocol (ACP)** core SDK built for Blood `v0.0.28+` (`anomalyco/blood#13286`).

- **Typed JSON-RPC 2.0 NDJSON framing** using `@derive(std.Json)` (`initialize`, `session/new`, `session/prompt`, `session/cancel`, standard error codes).
- **Explicit effect boundary (`service Transport`)** so applications inject stdio/socket transports while tests swap pure in-memory mock layers via `provide { ... }`.
- **Distinct from MCP SDKs** (`jamesward/blood-mcp`, `reality-tunnel/mcp-blood-sdk`): focuses strictly on ACP client/agent session framing.

## Status

Pre-alpha (`0.1.0`), verified with `blood check` and `blood test --engine vm` on Blood `v0.0.28`.

## Quick Check

```sh
blood check
blood test --engine vm
```

## License

MIT
