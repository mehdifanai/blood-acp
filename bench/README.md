# blood-acp `v0.2.2` Benchmarks & Methodology

All compiled peers (`blood-acp`, Rust stdlib, Rust `serde_json`, and C++20) enforce the **identical 57-frame RFC 8259 + ACP v1 conformance gate** (`node bench/conformance.mjs`) with matching `-O3` + full LTO compilation and `64 KiB` batched stdio buffering. Following [blood-benchmarks](https://github.com/anomalyco/blood-benchmarks) conventions, ratios `> 1.00×` mean `blood-acp` is faster and `< 1.00×` mean the peer is faster (`0 unsafe` in Blood and Rust).

Curated raw JSON outputs:
- Windows x64: [`results/v0.2.2-windows-x64.json`](results/v0.2.2-windows-x64.json)
- macOS arm64: [`results/v0.2.2-macos-arm64.json`](results/v0.2.2-macos-arm64.json)
- Peer source code: [`peers/`](peers/) (`echo_agent_cpp.cpp`, `echo_agent_rust.rs`, `echo_agent_ts.mjs`, `echo_agent_py.py`)

---

## 1. Shared 57-Frame Strict-Profile Conformance Gate (`bench/conformance.mjs`)

Before timing any compiled peer, `bench/conformance.mjs` verifies 57 live NDJSON frames over OS stdio (covering RFC 8259 + JSON-RPC 2.0 + `blood-acp` strict-profile policy: strict `u64` request IDs, duplicate-key & lone-surrogate rejection, and 64-container nesting limit; peers also enforce a 256-key/object DoS cap outside the 57-frame set):
- Valid `initialize`, `session/new`, and `session/prompt` (including `u64::MAX` IDs, UTF-8 BOM, unordered keys, surrogate pairs, mid-codepoint 4-byte UTF-8 chunk splits, and nested arrays/objects at depth 64).
- Silent handling of `session/cancel`, unknown notifications, and incoming JSON-RPC response frames.
- Strict rejection of malformed JSON syntax, trailing tokens, unescaped control bytes, bad escapes, lone UTF-16 surrogates, invalid/overlong/CESU-8 UTF-8, nesting depth `65` (`> 64`), and duplicate object keys at any depth including `\uXXXX`-escaped equivalents (`-32700`), invalid envelopes/non-`u64` IDs (`-32600`), unknown methods (`-32601`), and invalid ACP v1 `params` (`-32602`).

All compiled peers (`blood`, `rust`, `rust-serde-json`, `cpp20`) pass **`57/57`**.

---

## 2. macOS arm64 (Apple Silicon)

Toolchains: `blood 0.0.28`, `rustc 1.101.0` / `cargo 1.101.0` (`serde_json 1.0.158`, `serde 1.0.230`), `Apple clang 21.0.0`, `Node.js v26` (`16/16` native Blood tests passing in dev & release).

### A. Unthrottled OS Pipe Stream (`50,000` `session/prompt` → `100,000` verified lines, 5-trial median)

| Target (`57/57` conformant, `-O3 LTO`, `64 KiB` stdio) | Throughput | Median Total | Blood Ratio | Mach-O Size |
|---|---:|---:|---:|---:|
| **`blood-acp` (`v0.2.2`, pure Blood)** | **`4,621,873` /s** | **`10.82 ms`** | **baseline** | **`229.1 KiB`** |
| C++20 (`Apple clang 21.0`, `-O3 -flto`) | `3,747,611` /s | `13.34 ms` | `1.23×` | `53.9 KiB` (dyn) |
| Rust `1.101.0` stdlib (`-O3 LTO`, `0 unsafe`) | `3,560,260` /s | `14.04 ms` | `1.30×` | `311.6 KiB` |
| Rust `serde_json 1.0.158` (`-O3 LTO`, `0 unsafe`) | `1,293,264` /s | `38.66 ms` | `3.57×` | `327.9 KiB` |

### B. Interactive 1-by-1 Ping-Pong RTT (`1,000` turns) & Cold Start (`15`-run p50)

| Target (`macOS arm64`) | Cold Start (p50) | Blood Ratio | 1-by-1 `session/prompt` | Blood Ratio | 1-by-1 `session/new` | Blood Ratio |
|---|---:|---:|---:|---:|---:|---:|
| **`blood-acp` (`v0.2.2`)** | **`1.24 ms`** | **baseline** | **`117,778` /s (`6.6 µs` p50)** | **baseline** | **`122,961` /s (`6.4 µs` p50)** | **baseline** |
| C++20 (`Apple clang 21.0`) | `1.06 ms` | `0.85×` | `114,304` /s (`9.3 µs` p50) | `1.03×` | `130,095` /s (`6.2 µs` p50) | `0.95×` |
| Rust `1.101.0` stdlib | `1.48 ms` | `1.19×` | `109,465` /s (`9.9 µs` p50) | `1.08×` | `135,298` /s (`5.9 µs` p50) | `0.91×` |
| Rust `serde_json 1.0.158` | `1.31 ms` | `1.06×` | `102,658` /s (`9.4 µs` p50) | `1.15×` | `107,577` /s (`9.2 µs` p50) | `1.14×` |

> **Node `window=64` IPC note (`10,000` frames on macOS):** Under Node's 64-frame sliding-window harness (`14–18 ms` total runtime), macOS reports `rust-serde-json` `697,423` /s (`0.81×`), `C++20` `670,236` /s (`0.84×`), `Rust stdlib` `575,164` /s (`0.98×`), and `blood-acp` `566,189` /s (`1.00×`). That inversion is a Node event-loop coalescing artifact: slower children accumulate more replies per kernel pipe wake-up, whereas on both 1-by-1 interactive RTT (`1.15×` vs `serde_json`) and unthrottled 50,000-frame OS pipes (`3.57×` vs `serde_json`), `blood-acp` leads all three peers.

---

## 3. Windows x64 (5 Languages)

All five agents were measured in one run of `node bench/compare_sdks.mjs`, streaming both a `session/update` (`agent_message_chunk`) echoing the prompt payload and a `stopReason: "end_turn"` reply on every `session/prompt` turn (`16/16` native Blood tests passing in dev & release).

| Target (Live OS Stdio Subprocess) | Pipelined `10k` (`window=64`) | Blood Ratio | 1-by-1 RTT (`1k` prompt) | Blood Ratio | Cold Start (p50) | Blood Ratio | Artifact / Deps |
|---|---:|---:|---:|---:|---:|---:|---:|
| C++20 (`clang++ 23.1.7`, `-O3 -flto`) | `278,072` /s (`3.60 µs`) | `0.87×` | `22,409` /s (`39.2 µs` p50) | `1.02×` | `5.36 ms` | `0.85×` | `144.5 KiB` (`0` deps) |
| **`blood-acp` (`v0.2.2`, Blood `0.0.28`)** | **`241,978` /s (`4.13 µs`)** | **baseline** | **`22,898` /s (`39.2 µs` p50)** | **baseline** | **`6.29 ms`** | **baseline** | **`205.0 KiB` (`0` deps)** |
| Rust `1.89.0` stdlib (`-O3 LTO`) | `234,445` /s (`4.27 µs`) | `1.03×` | `22,789` /s (`39.7 µs` p50) | `1.00×` | `6.03 ms` | `0.96×` | `138.5 KiB` (`0` deps) |
| TypeScript (`@agentclientprotocol/sdk@2.16.1`) | `25,244` /s (`39.61 µs`) | `9.59×` | `5,538` /s (`151.2 µs` p50) | `4.13×` | `180.37 ms` | `28.7×` | `11.3 MiB` + Node |
| Python (`agent-client-protocol@1.2.0`) | `4,723` /s (`211.73 µs`) | `51.2×` | `1,289` /s (`738.1 µs` p50) | `17.8×` | `971.01 ms` | `154.4×` | `24.7 MiB` + Python |

- Windows `1,000`-turn `session/new` 1-by-1 RTT: `blood-acp` `22,135` /s (`42.0 µs` p50) vs Rust `22,282` /s (`0.99×`), C++20 `23,011` /s (`0.96×`), TypeScript `5,962` /s (`3.71×`), Python `1,385` /s (`15.98×`).
- Windows `10,000`-frame unthrottled pipe (`node bench/bench_pipe.mjs --frames 10000 --trials 3`): `blood-acp` `644,330` /s vs C++20 `717,875` /s (`0.90×`) and Rust stdlib `756,430` /s (`0.85×`).

---

## 4. In-Process Native (`blood bench`) & WebAssembly (`10,000` frames)

- **`blood bench` (`blood_acp.bench_dispatch_prompt`, `0` steady-state heap allocs/frame):**
  - macOS arm64: **`90.47 ns/iter`** (p95 `94.41 ns`, **`1,558.5 MB/s`**, ~`11.05M` frames/s, `2.0 MiB` peak RSS) — down from `118.7 ns/iter` in `v0.2.1` (`-23.8%`).
  - Windows x64: **`187.5 ns/iter`** (`752.0 MB/s`, ~`5.33M` frames/s; `178.3 ns/iter` before expanding inline `KeyStack` to 24 slots) — down from `219.3 ns/iter` in `v0.2.1` (`-14.5%`).
- **WASM (`docs/blood_acp.wasm`, `0` host imports):** `23.1 KiB` Brotli (`23,659` B) · `28.5 KiB` gzip (`29,139` B) · `80.6 KiB` raw (`82,496` B). Cold start (compile + instantiate + first `initialize`, no OS spawn): **`0.13 ms`** standalone on macOS arm64 (`0.15 ms` in harness) / **`0.35 ms`** on Windows x64.

| ACP v1 Frame (`docs/blood_acp.wasm`, `10,000` frames) | Windows x64 (`Node v24`) | Win p50 | macOS arm64 (`Node v26` standalone) |
|---|---:|---:|---:|
| `malformed` (`-32700` ParseError) | `658,064` /s | `1.3 µs` | `3,659,876` /s |
| `session/cancel` (notification) | `513,685` /s | `1.3 µs` | `3,409,139` /s |
| `session/new` | `578,677` /s | `1.4 µs` | `2,285,213` /s |
| `session/prompt` (2 streamed frames) | `531,624` /s | `1.6 µs` | `2,201,653` /s |
| `initialize` handshake | `500,558` /s | `1.7 µs` | `1,359,196` /s |

---

## 5. Scope & Limitations (`< 1.00×` cells)

1. **Where compiled peers lead (`< 1.00×`):** Dynamic C++20 beats `blood-acp` on OS process cold start (`0.85×` on both OSes) and on Windows `window=64` pipelined stdio (`0.87×`, `278k` vs `242k` /s); Rust stdlib is `0.96×` on Windows cold start (`6.03 ms` vs `6.29 ms`) and `0.91×` on macOS 1-by-1 `session/new`.
2. **Protocol surface & DoS bounds:** Official TypeScript and Python SDKs implement the full ACP v1/v2 surface. `blood-acp v0.2.2` covers core ACP v1 methods (`initialize`, `session/new`, `session/prompt`, `session/update`, `session/cancel`) with strict `u64` request IDs, a 64-container nesting limit, a 256 unknown-keys/object cap (plus 1,024 active overflow key spans across nested scopes to prevent quadratic re-walk DoS), duplicate-key & lone-surrogate rejection, and a 1 MiB NDJSON frame cap.
3. **Stateful multi-turn client:** Use `AcpClient` (`client_initialize`, `client_new_session`, `client_send_prompt`) for multi-turn byte-stream sessions; one-shot helpers allocate a fresh buffer per call.

---

## 6. Reproduce Locally

```bash
# 1. Build native Blood, Rust stdlib, Rust serde_json, and C++20 binaries
blood build --release --opt 3 --lto full -o bench/echo_agent_blood examples/echo_agent.blood
rustc -C opt-level=3 -C lto=fat -C codegen-units=1 -C panic=abort -C strip=symbols bench/peers/echo_agent_rust.rs -o bench/echo_agent_rust
cargo build --release --locked --manifest-path bench/peers/rust_serde/Cargo.toml

# C++20 peer: pass -fuse-ld=lld on Windows MSVC clang++; omit it on macOS Apple Clang
clang++ -std=c++20 -O3 -flto -DNDEBUG -fuse-ld=lld bench/peers/echo_agent_cpp.cpp -o bench/echo_agent_cpp   # Windows / Linux LLD
clang++ -std=c++20 -O3 -flto -DNDEBUG bench/peers/echo_agent_cpp.cpp -o bench/echo_agent_cpp                # macOS Apple Clang

# 2. Verify all peers against the 57-frame strict-profile conformance gate
node bench/conformance.mjs

# 3. Run unified live stdio benchmarks (window=64 + 1-by-1 RTT + cold start) and unthrottled 50k pipe stream
node bench/compare_sdks.mjs --with-conformance
node bench/bench_pipe.mjs --frames 50000 --trials 5

# 4. Run in-process native and WASM benchmarks
blood bench
node bench/bench_wasm.mjs docs/blood_acp.wasm 10000
```
