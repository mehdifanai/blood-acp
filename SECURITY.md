# Security Policy

## Pre-Alpha Scope

`blood-acp` is an early pre-alpha SDK built on Blood `v0.0.28`. Consistent with [Blood's own security guidance](https://blood-lang.org), do not expose untrusted remote traffic directly to pre-alpha Blood parsers or unaudited cryptographic/TLS stacks.

## Reporting a Vulnerability

If you discover a crash, parser denial-of-service, memory-safety issue in the WASM FFI boundary (`wasm_bridge.blood`), or JSON-RPC framing bug:

1. Please open a [GitHub Security Advisory](https://github.com/mehdifanai/blood-acp/security/advisories/new) on this repository rather than posting an exploit publicly.
2. Include the minimal NDJSON input frame, `blood --version`, and target (`native` or `wasm32-unknown-unknown`).
3. We aim to acknowledge reports within 48 hours and publish a minimal fix with a regression test.
