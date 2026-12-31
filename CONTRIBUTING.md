# Contributing to `blood-acp`

Contributions, bug reports, and protocol conformance tests are welcome.

## Local Setup

1. Install **Blood `v0.0.28+`** (`https://blood-lang.org`).
2. For native tests and `wasm32` compilation, install **LLVM** (`clang`, `lld-link`, `wasm-ld`).
3. Verify the workspace before opening a pull request:

```sh
blood check
blood test
blood build --release --opt 3 --lto full --target wasm32-unknown-unknown --emit cdylib -o docs/blood_acp.wasm blood_acp_wasm.acp_dispatch
```

## Roadmap Priorities (`v0.3.0`)
- String JSON-RPC request IDs (`u64 | str`) alongside numeric IDs.
- Structured `tool_call`, `plan`, and `resource_link` ACP v1 schemas.
- `session/load`, `authenticate`, and typed reverse Agent→Client effect handlers (`fs/*`, `terminal/*`).

## Pull Request Guidelines
- Add a focused unit test in `lib.blood` reproducing any bug or wire-format addition.
- Keep `blood_acp.wasm` zero-import (`0` host imports) and verify `docs/` has zero browser console errors.
- Disclose limitations honestly in docs and PR descriptions.
