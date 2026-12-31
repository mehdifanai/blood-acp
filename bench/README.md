# blood-acp `v0.2.3` Benchmarks & Methodology

All compiled peers (`blood-acp`, Rust stdlib, Rust `serde_json`, and C++20) pass the **57-frame strict-profile conformance gate** (`node bench/conformance.mjs`, where `blood-acp v0.3.0` accepts string request IDs on Frame #43 while the compiled peers keep strict `u64` IDs) with matching `-O3` + full LTO compilation (`0 unsafe` in Rust; Blood's POSIX echo agent uses `std.os.Libc.read`/`write` raw fd `0`/`1` on Linux/macOS while Windows uses `std.sys.Stdio`). `blood-acp v0.2.3` uses a `64 KiB` read buffer and `128 KiB` write buffer (`120 KiB` flush watermark), while the C++20 and Rust peers use `64 KiB` read/write buffers (`60 KiB` flush watermark). Following [blood-benchmarks](https://github.com/anomalyco/blood-benchmarks) conventions, ratios `> 1.00×` mean `blood-acp` is faster and `< 1.00×` mean the peer is faster. (The cross-OS tables below document the `v0.2.3` peer baseline; `v0.3.0` adds per-peer string-ID handling in `conformance.mjs` + `bench/conformance_v030.mjs` for string IDs, `session/load`, `authenticate`, `resource_link`, `> 64 KiB` split frames, and EOF-without-newline checks.)

Curated raw JSON outputs:
- Windows x64: [`results/v0.2.3-windows-x64.json`](results/v0.2.3-windows-x64.json)
- macOS arm64: [`results/v0.2.3-macos-arm64.json`](results/v0.2.3-macos-arm64.json)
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

| Target (`57/57` conformant, `-O3 LTO`) | Throughput | Median Total | Blood Ratio | Mach-O Size |
|---|---:|---:|---:|---:|
| C++20 (`Apple clang 21.0`, `-O3 -flto`) | `4,142,502` /s | `12.07 ms` | `0.80×` | `53.9 KiB` (dyn) |
| Rust `1.101.0` stdlib (`-O3 LTO`, `0 unsafe`) | `4,038,772` /s | `12.38 ms` | `0.82×` | `311.6 KiB` |
| **`blood-acp` (`v0.2.3`, pure Blood)** | **`3,324,468` /s** | **`15.04 ms`** | **baseline** | **`213.0 KiB`** |
| Rust `serde_json 1.0.158` (`-O3 LTO`, `0 unsafe`) | `1,646,362` /s | `30.37 ms` | `2.02×` | `344.2 KiB` |

### B. Interactive 1-by-1 Ping-Pong RTT (`1,000` turns) & Cold Start (`15`-run p50)

| Target (`macOS arm64`) | Cold Start (p50) | Blood Ratio | 1-by-1 `session/prompt` | Blood Ratio | 1-by-1 `session/new` | Blood Ratio |
|---|---:|---:|---:|---:|---:|---:|
| **`blood-acp` (`v0.2.3`)** | **`1.65 ms`** | **baseline** | **`125,951` /s (`6.3 µs` p50)** | **baseline** | **`111,762` /s (`8.6 µs` p50)** | **baseline** |
| C++20 (`Apple clang 21.0`) | `0.99 ms` | `0.60×` | `139,205` /s (`6.2 µs` p50) | `0.90×` | `140,305` /s (`5.8 µs` p50) | `0.80×` |
| Rust `1.101.0` stdlib | `1.21 ms` | `0.73×` | `113,064` /s (`8.0 µs` p50) | `1.11×` | `141,440` /s (`5.8 µs` p50) | `0.79×` |
| Rust `serde_json 1.0.158` | `1.28 ms` | `0.78×` | `105,264` /s (`9.5 µs` p50) | `1.20×` | `102,092` /s (`9.0 µs` p50) | `1.09×` |

> **Node `window=64` IPC note (`10,000` frames on macOS):** Under Node's 64-frame sliding-window harness (`14–21 ms` total runtime), `blood-acp` is slowest of the four compiled targets: `rust-serde-json` `692,585` /s (`0.68×`), `C++20` `673,072` /s (`0.70×`), `Rust stdlib` `570,306` /s (`0.82×`), and `blood-acp` `469,641` /s (`1.00×`). We have not isolated why this ordering differs from both 1-by-1 interactive `session/prompt` RTT (`125,951` /s; `1.11×` Rust stdlib, `1.20×` `serde_json`, `0.90×` C++20) and unthrottled 50,000-frame OS pipes (`3.32M` /s; `2.02×` `serde_json`, `0.82×` Rust stdlib, `0.80×` C++20).

---

## 3. Windows x64 (5 Languages)

All five agents were measured in one run of `node bench/compare_sdks.mjs`, streaming both a `session/update` (`agent_message_chunk`) echoing the prompt payload and a `stopReason: "end_turn"` reply on every `session/prompt` turn (`16/16` native Blood tests passing in dev & release).

| Target (Live OS Stdio Subprocess) | Pipelined `10k` (`window=64`) | Blood Ratio | 1-by-1 RTT (`1k` prompt) | Blood Ratio | Cold Start (p50) | Blood Ratio | Artifact / Deps |
|---|---:|---:|---:|---:|---:|---:|---:|
| C++20 (`clang++ 23.1.7`, `-O3 -flto`) | `544,520` /s (`1.84 µs`) | `0.89×` | `51,896` /s (`18.8 µs` p50) | `0.96×` | `3.38 ms` | `0.96×` | `144.5 KiB` (`0` deps) |
| **`blood-acp` (`v0.2.3`, Blood `0.0.28`)** | **`484,872` /s (`2.06 µs`)** | **baseline** | **`49,610` /s (`18.9 µs` p50)** | **baseline** | **`3.53 ms`** | **baseline** | **`203.0 KiB` (`0` deps)** |
| Rust `1.89.0` stdlib (`-O3 LTO`) | `482,833` /s (`2.07 µs`) | `1.00×` | `49,958` /s (`18.3 µs` p50) | `0.99×` | `3.85 ms` | `1.09×` | `138.5 KiB` (`0` deps) |
| TypeScript (`@agentclientprotocol/sdk@2.16.1`) | `71,473` /s (`13.99 µs`) | `6.78×` | `19,360` /s (`46.9 µs` p50) | `2.56×` | `99.99 ms` | `28.3×` | `11.3 MiB` + Node |
| Python (`agent-client-protocol@1.2.0`) | `11,291` /s (`88.57 µs`) | `42.9×` | `1,455` /s (`545.5 µs` p50) | `34.1×` | `566.75 ms` | `160.6×` | `24.7 MiB` + Python |

- **Windows `10,000`-frame unthrottled pipe (`node bench/bench_pipe.mjs --frames 10000 --trials 5`):** `blood-acp` **`1,288,660` /s** (`7.76 ms` median, `128 KiB` out / `120 KiB` flush watermark) vs Rust stdlib `1,261,034` /s (`7.93 ms`, `64 KiB` / `60 KiB`, **`1.02×`**) and C++20 `1,340,483` /s (`7.46 ms`, `64 KiB` / `60 KiB`, `0.96×`).
- Windows `1,000`-turn `session/new` 1-by-1 RTT: `blood-acp` `49,362` /s (`18.4 µs` p50) vs Rust `53,394` /s (`0.92×`), C++20 `58,299` /s (`0.85×`), TypeScript `17,790` /s (`2.77×`), Python `1,762` /s (`28.0×`).

---

## 4. In-Process Native (`blood bench`) & WebAssembly (`10,000` frames)

- **`blood bench` (`blood_acp.bench_dispatch_prompt`, reused-state `dispatch_ndjson_bytes_with_state` path, `0` steady-state heap allocs/frame):**
  - Windows x64: **`82.27 ns/iter`** (p95 `85.85 ns`, **`1,713.9 MB/s`**, ~`12.16M` frames/s, `4.3 MiB` peak RSS).
  - macOS arm64: **`88.13 ns/iter`** (p95 `89.13 ns`, **`1,599.9 MB/s`**, ~`11.35M` frames/s, `2.0 MiB` peak RSS).
  - Note: `v0.2.3` benchmarks the reused-state path used by the stdio loops (`dispatch_ndjson_bytes_with_state`); one-shot `dispatch_ndjson_bytes` and the WASM entry point still initialize a fresh `KeyStack` per call, so `82.27 ns` is not directly comparable to `v0.2.2`'s one-shot `184.1 ns` figure.
- **WASM (`docs/blood_acp.wasm`, `0` host imports):** `23.4 KiB` Brotli (`23,975` B) · `28.8 KiB` gzip (`29,511` B Win / `29,253` B macOS zlib) · `81.1 KiB` raw (`83,021` B). Cold start (compile + instantiate + first `initialize`, no OS spawn): **`0.13 ms`** on macOS arm64 / **`0.15 ms`** on Windows x64.

| ACP v1 Frame (`docs/blood_acp.wasm`, `10,000` frames) | Windows x64 (`Node v24`) | Win p50 | macOS arm64 (`Node v26` standalone) |
|---|---:|---:|---:|
| `malformed` (`-32700` ParseError) | `1,589,977` /s | `0.5 µs` | `3,425,147` /s |
| `session/new` | `1,467,761` /s | `0.6 µs` | `2,415,021` /s |
| `session/prompt` (2 streamed frames) | `1,183,460` /s | `0.7 µs` | `2,242,823` /s |
| `session/cancel` (notification) | `1,128,019` /s | `0.5 µs` | `3,481,743` /s |
| `initialize` handshake | `1,012,023` /s | `0.8 µs` | `1,332,933` /s |

---

## 5. Scope & Limitations (`< 1.00×` cells)

1. **Where compiled peers lead (`< 1.00×`) & buffer disclosure:** Hand-tuned C++20 and Rust stdlib edge ahead on macOS OS process cold start (`0.60×`–`0.73×`; on Windows `blood-acp` beats Rust stdlib at `1.09×` and trails C++20 at `0.96×`), on macOS unthrottled 50k pipes (`0.80×` vs C++20, `0.82×` vs Rust stdlib; note that `bench_pipe.mjs` starts its timer before `spawn`, so timings include process startup alongside OS pipe I/O, and Blood uses a `128 KiB` output buffer / `120 KiB` flush watermark vs `64 KiB` / `60 KiB` in the compiled peers — on Windows 10k pipes `blood-acp` leads Rust stdlib at `1.02×` and trails C++20 at `0.96×`), on macOS `window=64` pipelined stdio (`0.68×`–`0.82×`), on Windows `window=64` vs C++20 (`0.89×`, effectively tied with Rust stdlib at `484,872` vs `482,833` /s, `1.00×`), on 1-by-1 `session/prompt` RTT vs C++20 (`0.90×` macOS, `0.96×` Win) and Windows Rust stdlib (`0.99×`, while `blood-acp` leads Rust stdlib `1.11×` and `serde_json` `1.20×` on macOS), and on 1-by-1 `session/new` vs C++20/Rust stdlib (`0.79×`–`0.92×`, while beating `serde_json` `1.09×` on macOS). Absolute cross-version numbers between `v0.2.2` and `v0.2.3` JSONs reflect different host load conditions (untouched peers also shifted between sessions), so only same-session peer ratios should be compared across releases.
2. **Protocol surface & DoS bounds:** Official TypeScript and Python SDKs implement the full ACP v1/v2 surface. `blood-acp v0.2.3` covers core ACP v1 methods (`initialize`, `session/new`, `session/prompt`, `session/update`, `session/cancel`) with strict `u64` request IDs, a 64-container nesting limit, a 256 unknown-keys/object cap (plus 1,024 active overflow key spans across nested scopes to prevent quadratic re-walk DoS), duplicate-key & lone-surrogate rejection, and a 1 MiB NDJSON frame cap.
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

# 3. Run unified live stdio benchmarks (window=64 + 1-by-1 RTT + cold start) and unthrottled pipe stream
node bench/compare_sdks.mjs --with-conformance
node bench/bench_pipe.mjs --frames 50000 --trials 5

# 4. Run in-process native and WASM benchmarks
blood bench
node bench/bench_wasm.mjs docs/blood_acp.wasm 10000
```
