# Contributing to `blood-acp`

Contributions, bug reports, and protocol conformance tests are welcome. All changes land via pull requests against `main` (verified on both `ubuntu-latest` and `macos-latest` in GitHub Actions).

## Local Setup

1. Install **Blood `v0.0.28+`** (`https://blood-lang.org`).
2. Platform build notes:
   - **Windows (x64):** Install LLVM (`clang`, `lld-link`, `wasm-ld`). Compiling the C++20 benchmark peer with LTO requires `-fuse-ld=lld`.
   - **macOS (Apple Silicon / Intel):** Native `blood check`, `blood test`, and `blood build --release --opt 3 --lto full` work out of the box with Xcode Command Line Tools (`Apple clang` uses `ld64` LTO natively — omit `-fuse-ld=lld`). To compile `--target wasm32-unknown-unknown` locally on macOS, install LLVM's `wasm-ld` via `brew install lld` (or set `BLOOD_WASM_LD=/path/to/wasm-ld`).
   - **Linux (x86_64 / arm64):** Install `clang` and `lld` for `--lto full` and `wasm32` targets.
3. Verify the workspace on a feature branch before opening a pull request:

```sh
blood check
blood test
blood test --release
blood bench
blood build --release --opt 3 --lto full -o bench/echo_agent_blood examples/echo_agent.blood
node bench/conformance.mjs --peer blood=./bench/echo_agent_blood
blood build --release --opt 3 --lto full --target wasm32-unknown-unknown --emit cdylib -o docs/blood_acp.wasm blood_acp_wasm.acp_dispatch
node bench/bench_wasm.mjs docs/blood_acp.wasm 2000
```

## Roadmap Priorities (`v0.3.0`)
- String JSON-RPC request IDs (`u64 | str`) for agent-side requests alongside numeric IDs.
- Structured `tool_call`, `plan`, and `resource_link` ACP v1 schemas.
- `session/load`, `authenticate`, and typed reverse Agent→Client effect handlers (`fs/*`, `terminal/*`).
- Linux CI benchmarks adding Go and the official `agent-client-protocol` Rust crate (`tokio` + `serde_json`).

## Pull Request Guidelines
- Target `main` via a focused feature branch (`feat/...`, `fix/...`, `perf/...`, `docs/...`); do not push directly to `main`.
- Add a focused unit test in `lib.blood` reproducing any bug or wire-format addition.
- Keep `blood_acp.wasm` zero-import (`0` host imports) and verify `docs/` has zero browser console errors.
- Disclose limitations honestly in docs and PR descriptions.
