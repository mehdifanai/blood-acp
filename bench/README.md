# blood-acp `v0.2.2` Benchmarks & Methodology

All compiled peers (`blood-acp`, Rust stdlib, Rust `serde_json`, and C++20) enforce the **identical 57-frame strict-profile conformance gate** (`node bench/conformance.mjs`) with matching `-O3` + full LTO compilation and `64 KiB` batched stdio buffering. Following [blood-benchmarks](https://github.com/anomalyco/blood-benchmarks) conventions, ratios `> 1.00×` mean `blood-acp` is faster and `< 1.00×` mean the peer is faster (`0 unsafe` in Blood and Rust).

Curated raw JSON outputs:
- Windows x64: [`results/v0.2.2-windows-x64.json`](results/v0.2.2-windows-x64.json)
- macOS arm64: [`results/v0.2.2-macos-arm64.json`](results/v0.2.2-macos-arm64.json)
- Peer source code: [`peers/`](peers/) (`echo_agent_cpp.cpp`, `echo_agent_rust.rs`, `rust_serde/`, `echo_agent_ts.mjs`, `echo_agent_py.py`)

---

## 1. Shared 57-Frame Strict-Profile Conformance Gate (`bench/conformance.mjs`)

Before timing any compiled peer, `bench/conformance.mjs` verifies 57 live NDJSON frames over OS stdio (covering RFC 8259 + JSON-RPC 2.0 + `blood-acp` strict-profile policy: strict `u64` request IDs, duplicate-key & lone-surrogate rejection, and 64-container nesting limit; outside the 57-frame set, `blood-acp` bounds unknown keys at `256` per object and `1,024` active overflow keys across nested scopes, while the compiled peers cap total keys at `256` per object):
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
| Rust `1.101.0` stdlib (`-O3 LTO`, `0 unsafe`) | `3,837,299` /s | `13.03 ms` | `0.86×` | `311.6 KiB` |
| C++20 (`Apple clang 21.0`, `-O3 -flto`) | `3,706,449` /s | `13.49 ms` | `0.89×` | `53.9 KiB` (dyn) |
| **`blood-acp` (`v0.2.2`, pure Blood)** | **`3,291,639` /s** | **`15.19 ms`** | **baseline** | **`229.1 KiB`** |
| Rust `serde_json 1.0.158` (`-O3 LTO`, `0 unsafe`) | `1,589,320` /s | `31.46 ms` | `2.07×` | `344.2 KiB` |

### B. Interactive 1-by-1 Ping-Pong RTT (`1,000` turns) & Cold Start (`15`-run p50)

| Target (`macOS arm64`) | Cold Start (p50) | Blood Ratio | 1-by-1 `session/prompt` | Blood Ratio | 1-by-1 `session/new` | Blood Ratio |
|---|---:|---:|---:|---:|---:|---:|
| **`blood-acp` (`v0.2.2`)** | **`2.07 ms`** | **baseline** | **`114,630` /s (`6.8 µs` p50)** | **baseline** | **`107,625` /s (`9.0 µs` p50)** | **baseline** |
| C++20 (`Apple clang 21.0`) | `1.44 ms` | `0.70×` | `113,503` /s (`9.0 µs` p50) | `1.01×` | `123,447` /s (`7.0 µs` p50) | `0.87×` |
| Rust `1.101.0` stdlib | `1.63 ms` | `0.79×` | `105,954` /s (`9.6 µs` p50) | `1.08×` | `120,700` /s (`8.3 µs` p50) | `0.89×` |
| Rust `serde_json 1.0.158` | `1.75 ms` | `0.85×` | `98,789` /s (`9.5 µs` p50) | `1.16×` | `106,113` /s (`9.2 µs` p50) | `1.01×` |

> **Node `window=64` IPC note (`10,000` frames on macOS):** Under Node's 64-frame sliding-window harness (`15–20 ms` total runtime), `blood-acp` is slowest of the four compiled targets: `C++20` `657,237` /s (`0.78×`), `rust-serde-json` `637,569` /s (`0.80×`), `Rust stdlib` `571,544` /s (`0.89×`), and `blood-acp` `510,226` /s (`1.00×`). We have not isolated why this ordering differs from both 1-by-1 interactive `session/prompt` RTT (`114,630` /s; `1.01×` C++20, `1.08×` Rust stdlib, `1.16×` `serde_json`) and unthrottled 50,000-frame OS pipes (`3.29M` /s; `2.07×` `serde_json`, `0.89×` C++20, `0.86×` Rust stdlib).

---

## 3. Windows x64 (5 Languages)

All five agents were measured in one run of `node bench/compare_sdks.mjs`, streaming both a `session/update` (`agent_message_chunk`) echoing the prompt payload and a `stopReason: "end_turn"` reply on every `session/prompt` turn (`16/16` native Blood tests passing in dev & release).

| Target (Live OS Stdio Subprocess) | Pipelined `10k` (`window=64`) | Blood Ratio | 1-by-1 RTT (`1k` prompt) | Blood Ratio | Cold Start (p50) | Blood Ratio | Artifact / Deps |
|---|---:|---:|---:|---:|---:|---:|---:|
| C++20 (`clang++ 23.1.7`, `-O3 -flto`) | `283,484` /s (`3.53 µs`) | `0.81×` | `25,037` /s (`35.9 µs` p50) | `0.90×` | `5.54 ms` | `0.96×` | `144.5 KiB` (`0` deps) |
| Rust `1.89.0` stdlib (`-O3 LTO`) | `238,475` /s (`4.19 µs`) | `0.96×` | `21,783` /s (`40.8 µs` p50) | `1.04×` | `6.17 ms` | `1.07×` | `138.5 KiB` (`0` deps) |
| **`blood-acp` (`v0.2.2`, Blood `0.0.28`)** | **`229,401` /s (`4.36 µs`)** | **baseline** | **`22,611` /s (`38.1 µs` p50)** | **baseline** | **`5.75 ms`** | **baseline** | **`205.0 KiB` (`0` deps)** |
| TypeScript (`@agentclientprotocol/sdk@2.16.1`) | `29,088` /s (`34.38 µs`) | `7.89×` | `7,134` /s (`126.1 µs` p50) | `3.17×` | `180.93 ms` | `31.5×` | `11.3 MiB` + Node |
| Python (`agent-client-protocol@1.2.0`) | `4,711` /s (`212.27 µs`) | `48.7×` | `1,212` /s (`747.9 µs` p50) | `18.7×` | `960.57 ms` | `167.1×` | `24.7 MiB` + Python |

- Windows `1,000`-turn `session/new` 1-by-1 RTT: `blood-acp` `21,792` /s (`39.3 µs` p50) vs Rust `22,295` /s (`0.98×`), C++20 `25,571` /s (`0.85×`), TypeScript `7,493` /s (`2.91×`), Python `1,359` /s (`16.0×`).
- Windows `10,000`-frame unthrottled pipe (`node bench/bench_pipe.mjs --frames 10000 --trials 5`): `blood-acp` `555,864` /s (`17.99 ms`) vs C++20 `767,460` /s (`13.03 ms`, `0.72×`) and Rust stdlib `794,281` /s (`12.59 ms`, `0.70×`).

---

## 4. In-Process Native (`blood bench`) & WebAssembly (`10,000` frames)

- **`blood bench` (`blood_acp.bench_dispatch_prompt`, `0` steady-state heap allocs/frame):**
  - macOS arm64: **`91.51 ns/iter`** (p95 `97.56 ns`, **`1,540.8 MB/s`**, ~`10.93M` frames/s, `2.0 MiB` peak RSS) — down from `118.7 ns/iter` in `v0.2.1` (`-22.9%`).
  - Windows x64: **`184.1 ns/iter`** (p95 `210.8 ns`, **`765.7 MB/s`**, ~`5.43M` frames/s) — down from `219.3 ns/iter` in `v0.2.1` (`-16.1%`).
- **WASM (`docs/blood_acp.wasm`, `0` host imports):** `23.1 KiB` Brotli (`23,659` B) · `28.5 KiB` gzip (`29,139` B Win / `28,870` B macOS zlib) · `80.6 KiB` raw (`82,496` B). Cold start (compile + instantiate + first `initialize`, no OS spawn): **`0.14 ms`** on macOS arm64 / **`0.32 ms`** on Windows x64.

| ACP v1 Frame (`docs/blood_acp.wasm`, `10,000` frames) | Windows x64 (`Node v24`) | Win p50 | macOS arm64 (`Node v26` standalone) |
|---|---:|---:|---:|
| `malformed` (`-32700` ParseError) | `614,787` /s | `1.4 µs` | `3,602,143` /s |
| `session/cancel` (notification) | `473,308` /s | `1.3 µs` | `3,476,900` /s |
| `session/new` | `537,970` /s | `1.5 µs` | `2,354,603` /s |
| `session/prompt` (2 streamed frames) | `513,144` /s | `1.6 µs` | `2,281,759` /s |
| `initialize` handshake | `466,938` /s | `1.7 µs` | `1,331,706` /s |

---

## 5. Scope & Limitations (`< 1.00×` cells)

1. **Where compiled peers lead (`< 1.00×`):** Hand-tuned C++20 and Rust stdlib edge ahead on OS process cold start on macOS (`0.70×`–`0.79×`; on Windows `blood-acp` beats Rust stdlib at `1.07×` and trails C++20 at `0.96×`), on unthrottled bulk pipe throughput (`0.86×`–`0.89×` on macOS 50k pipes; `0.70×`–`0.72×` on Windows 10k pipes — note that `bench_pipe.mjs` starts its timer before `spawn`, so timings include process startup alongside OS pipe I/O), on Node `window=64` pipelined stdio (macOS `0.78×` vs C++20, `0.80×` vs `serde_json`, `0.89×` vs Rust stdlib; Windows `0.81×` vs C++20, `0.96×` vs Rust stdlib), on Windows 1-by-1 `session/prompt` RTT vs C++20 (`0.90×`, while `blood-acp` leads Rust stdlib at `1.04×`), and on 1-by-1 `session/new` (`0.85×`–`0.98×`). Against `serde_json` (Rust's standard ecosystem JSON crate), `blood-acp` is `2.07×` faster on macOS 50k pipes and `1.16×` faster on 1-by-1 `session/prompt` RTT, while trailing on cold start (`0.85×`) and macOS `window=64` pipelined stdio (`0.80×`).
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
