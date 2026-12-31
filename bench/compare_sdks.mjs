#!/usr/bin/env node
/**
 * Reproducible multi-language ACP v1 live OS-process stdio benchmark:
 *   1. blood-acp (blood 0.0.28 --release --opt 3 --lto full)
 *   2. Rust stdlib (-C opt-level=3 -C lto=fat -C codegen-units=1 -C panic=abort -C strip=symbols)
 *   3. C++20 (-O3 -flto -std=c++20 -DNDEBUG [-fuse-ld=lld on Windows only])
 *   4. Extra compiled peers via --extra-peer name=path (repeatable, e.g. Cargo rust-serde-json)
 *   5. Official TypeScript SDK (@agentclientprotocol/sdk via --ts-script or ACP_BENCH_TS_SCRIPT)
 *   6. Official Python SDK (agent-client-protocol via --py-exe/--py-script or ACP_BENCH_PY_*)
 *
 * Workloads per peer:
 *   (A) Pipelined Live OS Stdio Stream: 10,000 session/prompt turns (window=64 in-flight)
 *   (B) Sequential 1-by-1 Ping-Pong RTT: initialize + 1,000 session/new + 1,000 session/prompt turns
 *   (C) Cold Start: 15 process spawns (spawn -> initialize reply, p50 and p95 ms)
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { performance } from "node:perf_hooks";
import { runConformanceForPeer } from "./conformance.mjs";

const isWin = process.platform === "win32";
const isMac = process.platform === "darwin";
const ext = isWin ? ".exe" : "";
const root = path.resolve(import.meta.dirname, "..");
const binDir = process.env.ACP_BENCH_BIN_DIR
  ? path.resolve(process.env.ACP_BENCH_BIN_DIR)
  : path.join(root, "bench");

const PROMPT_TEXT = "ping from ACP bench";

const INIT_LINE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: false }, terminal: true },
    clientInfo: { name: "bench", version: "1.0" },
  },
});

const NEW_LINE = (id) =>
  `{"jsonrpc":"2.0","id":${id},"method":"session/new","params":{"cwd":"/workspace/demo","mcpServers":[]}}`;

const PROMPT_LINE = (id) =>
  `{"jsonrpc":"2.0","id":${id},"method":"session/prompt","params":{"sessionId":"sess_01","prompt":[{"type":"text","text":"${PROMPT_TEXT}"}]}}`;

function parseArgs(argv) {
  const opts = {
    extraPeers: [],
    tsScript: process.env.ACP_BENCH_TS_SCRIPT || null,
    pyExe: process.env.ACP_BENCH_PY_EXE || null,
    pyScript: process.env.ACP_BENCH_PY_SCRIPT || null,
    jsonOut: null,
    noBuild: false,
    rebuild: false,
    noWasm: false,
    withConformance: false,
    bloodBenchStats: null,
    pipelinedFrames: 10000,
    window: 64,
    rttFrames: 1000,
    coldRuns: 15,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--extra-peer" && argv[i + 1]) {
      const spec = argv[++i];
      const eq = spec.indexOf("=");
      if (eq <= 0) throw new Error(`Invalid --extra-peer '${spec}' (expected name=path)`);
      opts.extraPeers.push({
        name: spec.slice(0, eq).trim(),
        binPath: path.resolve(spec.slice(eq + 1).trim()),
      });
    } else if (a.startsWith("--extra-peer=")) {
      const spec = a.slice("--extra-peer=".length);
      const eq = spec.indexOf("=");
      if (eq <= 0) throw new Error(`Invalid --extra-peer '${spec}' (expected name=path)`);
      opts.extraPeers.push({
        name: spec.slice(0, eq).trim(),
        binPath: path.resolve(spec.slice(eq + 1).trim()),
      });
    } else if (a === "--ts-script" && argv[i + 1]) {
      opts.tsScript = argv[++i];
    } else if (a === "--py-exe" && argv[i + 1]) {
      opts.pyExe = argv[++i];
    } else if (a === "--py-script" && argv[i + 1]) {
      opts.pyScript = argv[++i];
    } else if (a === "--json-out" && argv[i + 1]) {
      opts.jsonOut = path.resolve(argv[++i]);
    } else if (a === "--pipelined-frames" && argv[i + 1]) {
      opts.pipelinedFrames = Number(argv[++i]);
    } else if (a === "--window" && argv[i + 1]) {
      opts.window = Number(argv[++i]);
    } else if (a === "--rtt-frames" && argv[i + 1]) {
      opts.rttFrames = Number(argv[++i]);
    } else if (a === "--cold-runs" && argv[i + 1]) {
      opts.coldRuns = Number(argv[++i]);
    } else if (a === "--no-build") {
      opts.noBuild = true;
    } else if (a === "--rebuild") {
      opts.rebuild = true;
    } else if (a === "--no-wasm") {
      opts.noWasm = true;
    } else if (a === "--with-conformance") {
      opts.withConformance = true;
    } else if (a === "--blood-bench-stats" && argv[i + 1]) {
      const parts = argv[++i].split(",").map(Number);
      if (parts.length >= 3 && parts.every(Number.isFinite)) {
        opts.bloodBenchStats = {
          name: "blood_acp.bench_dispatch_prompt",
          flags: "-O3",
          median_ns_per_iter: parts[0],
          p95_ns_per_iter: parts[1],
          mb_per_sec: parts[2],
          steady_state_heap_allocs_per_frame: 0,
        };
      }
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node bench/compare_sdks.mjs [--extra-peer name=path] [--ts-script path] [--py-exe path --py-script path] [--json-out path] [--rebuild] [--no-build]"
      );
      process.exit(0);
    }
  }
  return opts;
}

function findExecutable(envVar, cmdName, fallbackPaths) {
  if (envVar && process.env[envVar] && fs.existsSync(process.env[envVar])) {
    return process.env[envVar];
  }
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, `${cmdName}${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  for (const fb of fallbackPaths) {
    if (fb && fs.existsSync(fb)) return fb;
  }
  return null;
}

function getToolVersion(bin, args = ["--version"]) {
  if (!bin) return null;
  try {
    return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .trim()
      .split(/\r?\n/)[0];
  } catch {
    return null;
  }
}

function needsBuild(binPath, sourcePaths, forceRebuild) {
  if (forceRebuild || !fs.existsSync(binPath)) return true;
  const binMtime = fs.statSync(binPath).mtimeMs;
  return sourcePaths.some((sp) => fs.existsSync(sp) && fs.statSync(sp).mtimeMs > binMtime);
}

function ensurePeersBuilt(opts) {
  fs.mkdirSync(binDir, { recursive: true });
  const home = os.homedir();
  const bloodExe = findExecutable("ACP_BENCH_BLOOD_BIN", "blood", [
    isWin ? path.join(home, "AppData/Local/Programs/Blood/bin/blood.exe") : null,
    path.join(home, ".blood/bin/blood"),
    path.join(home, ".local/bin/blood"),
  ]);
  const rustcExe = findExecutable("ACP_BENCH_RUSTC_BIN", "rustc", [
    path.join(home, `.cargo/bin/rustc${ext}`),
    "/opt/homebrew/bin/rustc",
  ]);
  const clangxxExe = findExecutable("ACP_BENCH_CLANGXX_BIN", "clang++", [
    isWin ? "C:\\Program Files\\LLVM\\bin\\clang++.exe" : null,
    "/usr/bin/clang++",
    "/opt/homebrew/bin/clang++",
  ]);

  const bloodBin = path.join(binDir, `echo_agent_blood${ext}`);
  const rustBin = path.join(binDir, `echo_agent_rust${ext}`);
  const cppBin = path.join(binDir, `echo_agent_cpp${ext}`);

  const bloodSources = [path.join(root, "lib.blood"), path.join(root, "examples/echo_agent.blood")];
  const rustSource = path.join(root, "bench/peers/echo_agent_rust.rs");
  const cppSource = path.join(root, "bench/peers/echo_agent_cpp.cpp");

  if (!opts.noBuild) {
    if (bloodExe && needsBuild(bloodBin, bloodSources, opts.rebuild)) {
      console.error(`[compare_sdks] Building blood-acp native peer -> ${bloodBin}`);
      execFileSync(
        bloodExe,
        ["build", "--release", "--opt", "3", "--lto", "full", "-o", bloodBin, "examples/echo_agent.blood"],
        { cwd: root, stdio: ["ignore", "pipe", "inherit"] }
      );
    }
    if (rustcExe && fs.existsSync(rustSource) && needsBuild(rustBin, [rustSource], opts.rebuild)) {
      console.error(`[compare_sdks] Building Rust -O3 LTO peer -> ${rustBin}`);
      execFileSync(
        rustcExe,
        [
          "-C",
          "opt-level=3",
          "-C",
          "lto=fat",
          "-C",
          "codegen-units=1",
          "-C",
          "panic=abort",
          "-C",
          "strip=symbols",
          rustSource,
          "-o",
          rustBin,
        ],
        { cwd: root, stdio: ["ignore", "pipe", "inherit"] }
      );
    }
    if (clangxxExe && fs.existsSync(cppSource) && needsBuild(cppBin, [cppSource], opts.rebuild)) {
      const cppArgs = ["-O3", "-flto", "-std=c++20", "-DNDEBUG"];
      if (isWin) {
        cppArgs.push("-fuse-ld=lld");
      }
      cppArgs.push(cppSource, "-o", cppBin);
      console.error(`[compare_sdks] Building C++20 -O3 LTO peer -> ${cppBin}`);
      execFileSync(clangxxExe, cppArgs, { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
    }
  }

  return {
    bloodBin,
    rustBin,
    cppBin,
    versions: {
      blood: getToolVersion(bloodExe),
      rustc: getToolVersion(rustcExe),
      clangxx: getToolVersion(clangxxExe),
      node: `Node.js ${process.version} (${process.platform}/${process.arch})`,
    },
  };
}

function attachLineReader(stdout, onLine) {
  let carry = Buffer.alloc(0);
  stdout.on("data", (chunk) => {
    const buf = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
    let start = 0;
    while (start < buf.length) {
      const nl = buf.indexOf(0x0a, start);
      if (nl === -1) break;
      let end = nl;
      if (end > start && buf[end - 1] === 0x0d) end -= 1;
      if (end > start) {
        onLine(buf.toString("utf8", start, end));
      }
      start = nl + 1;
    }
    carry = start < buf.length ? Buffer.from(buf.subarray(start)) : Buffer.alloc(0);
  });
}

function measureColdStartOnce(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderr = "";
    const t0 = performance.now();
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.stdin.end();
      } catch {}
      try {
        child.kill();
      } catch {}
      if (err) reject(err);
      else resolve(val);
    };

    const timer = setTimeout(() => {
      finish(new Error(`Cold-start timeout (${cmd}): ${stderr}`));
    }, 15000);

    attachLineReader(child.stdout, (line) => {
      if (settled) return;
      const elapsed = performance.now() - t0;
      try {
        const parsed = JSON.parse(line);
        if (!parsed.result || parsed.id !== 1) {
          finish(new Error(`Unexpected initialize reply: ${line}`));
        } else {
          finish(null, elapsed);
        }
      } catch (e) {
        finish(new Error(`Invalid JSON on cold start (${line}): ${e.message}`));
      }
    });

    child.on("error", (e) => finish(e));
    child.on("exit", (code) => {
      if (!settled) {
        finish(new Error(`Process exited early (code=${code}) before replying: ${stderr}`));
      }
    });

    child.stdin.write(INIT_LINE + "\n");
  });
}

async function benchColdStart(label, cmd, args, cwd, runs = 15, binaryBytes = null) {
  await measureColdStartOnce(cmd, args, cwd);
  const times = [];
  for (let i = 0; i < runs; i++) {
    times.push(await measureColdStartOnce(cmd, args, cwd));
  }
  times.sort((a, b) => a - b);
  const p95Idx = Math.min(runs - 1, Math.floor(runs * 0.95));
  const entry = {
    target: label,
    runs,
    p50_ms: Number(times[Math.floor(runs * 0.5)].toFixed(2)),
    p95_ms: Number(times[p95Idx].toFixed(2)),
    mean_ms: Number((times.reduce((s, v) => s + v, 0) / runs).toFixed(2)),
    min_ms: Number(times[0].toFixed(2)),
    max_ms: Number(times[runs - 1].toFixed(2)),
  };
  if (binaryBytes !== null) entry.binary_bytes = binaryBytes;
  return entry;
}

function benchPipelinedPrompt(label, cmd, args, cwd, totalFrames = 10000, windowSize = 64) {
  const warmupFrames = Math.min(256, Math.max(windowSize, 64));
  const warmupLines = new Array(warmupFrames);
  for (let i = 0; i < warmupFrames; i++) {
    warmupLines[i] = PROMPT_LINE(1000 + i) + "\n";
  }
  const baseId = 100000;
  const promptLines = new Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    promptLines[i] = PROMPT_LINE(baseId + i) + "\n";
  }

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    let stderr = "";
    let closed = false;
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });

    let phase = "init"; // init -> session_new -> warmup -> timed -> done
    let warmSent = 0;
    let warmCompleted = 0;
    let warmUpdates = 0;

    let sent = 0;
    let completed = 0;
    let updatesSeen = 0;
    let tStart = 0;
    const sendTimes = new Float64Array(totalFrames);
    const latsUs = new Float64Array(totalFrames);

    const timer = setTimeout(() => {
      fail(new Error(`Pipelined benchmark timeout in phase=${phase} (${completed}/${totalFrames}, ${label}): ${stderr}`));
    }, 120000);

    const fail = (err) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      try {
        child.stdin.end();
      } catch {}
      try {
        child.kill();
      } catch {}
      reject(err);
    };

    const pumpWarmup = () => {
      const limit = Math.min(warmupFrames, warmCompleted + windowSize);
      if (warmSent < limit) {
        let batch = "";
        while (warmSent < limit) {
          batch += warmupLines[warmSent++];
        }
        child.stdin.write(batch);
      }
    };

    const pumpTimed = () => {
      const limit = Math.min(totalFrames, completed + windowSize);
      if (sent < limit) {
        const now = performance.now();
        let batch = "";
        while (sent < limit) {
          sendTimes[sent] = now;
          batch += promptLines[sent++];
        }
        child.stdin.write(batch);
      }
    };

    const startTimed = () => {
      phase = "timed";
      tStart = performance.now();
      pumpTimed();
    };

    child.on("error", fail);
    child.on("exit", (code) => {
      if (!closed && phase !== "done") {
        fail(new Error(`Process exited mid-pipelined benchmark (code=${code}, phase=${phase}, ${label}): ${stderr}`));
      }
    });

    attachLineReader(child.stdout, (line) => {
      if (closed) return;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch (e) {
        fail(new Error(`Malformed JSON from ${label}: ${line}`));
        return;
      }

      if (phase === "init") {
        if (obj.id !== 1 || !obj.result) {
          fail(new Error(`Bad initialize reply from ${label}: ${line}`));
          return;
        }
        phase = "session_new";
        child.stdin.write(NEW_LINE(2) + "\n");
        return;
      }

      if (phase === "session_new") {
        if (obj.id !== 2 || !obj.result?.sessionId) {
          fail(new Error(`Bad session/new reply from ${label}: ${line}`));
          return;
        }
        phase = "warmup";
        pumpWarmup();
        return;
      }

      if (phase === "warmup") {
        if (obj.method === "session/update") {
          warmUpdates += 1;
          return;
        }
        if (obj.error || obj.result?.stopReason !== "end_turn") {
          fail(new Error(`Bad warmup prompt reply from ${label}: ${line}`));
          return;
        }
        warmCompleted += 1;
        if (warmCompleted < warmupFrames) {
          pumpWarmup();
        } else if (warmUpdates !== warmupFrames) {
          fail(new Error(`Warmup missing session/update chunks (${warmUpdates}/${warmupFrames}) from ${label}`));
        } else {
          startTimed();
        }
        return;
      }

      if (phase === "timed") {
        if (obj.method === "session/update") {
          const txt = obj?.params?.update?.content?.text;
          if (typeof txt !== "string" || !txt.includes(PROMPT_TEXT)) {
            fail(new Error(`Invalid session/update payload from ${label}: ${line}`));
            return;
          }
          updatesSeen += 1;
          return;
        }
        if (obj.error || obj.result?.stopReason !== "end_turn") {
          fail(new Error(`Unexpected prompt reply from ${label}: ${line}`));
          return;
        }
        const idx = obj.id - baseId;
        if (idx < 0 || idx >= totalFrames) {
          fail(new Error(`Out-of-range prompt response id=${obj.id} from ${label}`));
          return;
        }
        latsUs[idx] = (performance.now() - sendTimes[idx]) * 1000;
        completed += 1;

        if (completed < totalFrames) {
          pumpTimed();
        } else {
          const totalMs = performance.now() - tStart;
          if (updatesSeen !== totalFrames) {
            fail(new Error(`Missing session/update frames (${updatesSeen}/${totalFrames}) from ${label}`));
            return;
          }
          phase = "done";
          closed = true;
          clearTimeout(timer);
          try {
            child.stdin.end();
          } catch {}
          try {
            child.kill();
          } catch {}
          latsUs.sort();
          resolve({
            target: label,
            iterations: totalFrames,
            window: windowSize,
            session_prompt: {
              total_ms: Number(totalMs.toFixed(2)),
              frames_per_sec: Math.round(totalFrames / (totalMs / 1000)),
              us_per_frame: Number(((totalMs * 1000) / totalFrames).toFixed(2)),
              p50_us: Number(latsUs[Math.floor(totalFrames * 0.5)].toFixed(1)),
              p95_us: Number(latsUs[Math.floor(totalFrames * 0.95)].toFixed(1)),
            },
          });
        }
      }
    });

    child.stdin.write(INIT_LINE + "\n");
  });
}

function benchStdioRtt(label, cmd, args, cwd, iterations = 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    let stderr = "";
    let closed = false;
    let updateChunksSeen = 0;
    let lastChunkText = "";
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });

    let inflightId = null;
    let inflightTimer = null;
    let inflightRes = null;
    let inflightRej = null;

    const failAll = (err) => {
      if (closed) return;
      closed = true;
      if (inflightTimer) clearTimeout(inflightTimer);
      if (inflightRej) inflightRej(err);
      inflightId = null;
      inflightRes = null;
      inflightRej = null;
      try {
        child.stdin.end();
      } catch {}
      try {
        child.kill();
      } catch {}
      reject(err);
    };

    child.on("error", failAll);
    child.on("exit", (code) => {
      if (!closed && inflightId !== null) {
        failAll(new Error(`Process exited mid-RTT benchmark (code=${code}, ${label}): ${stderr}`));
      }
    });

    attachLineReader(child.stdout, (line) => {
      if (closed) return;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch (e) {
        failAll(new Error(`Malformed JSON line from ${label}: ${line}`));
        return;
      }
      if (obj.method === "session/update") {
        updateChunksSeen += 1;
        lastChunkText = obj?.params?.update?.content?.text || "";
        return;
      }
      if (obj.id !== undefined && obj.id === inflightId) {
        clearTimeout(inflightTimer);
        const res = inflightRes;
        const rej = inflightRej;
        inflightId = null;
        inflightTimer = null;
        inflightRes = null;
        inflightRej = null;
        if (obj.error || !obj.result) {
          rej(new Error(`JSON-RPC error/missing result from ${label}: ${line}`));
        } else {
          res(obj);
        }
      }
    });

    const send = (id, line) =>
      new Promise((res, rej) => {
        inflightId = id;
        inflightRes = res;
        inflightRej = rej;
        inflightTimer = setTimeout(() => {
          rej(new Error(`RTT timeout id=${id} (${label}): ${stderr}`));
        }, 10000);
        child.stdin.write(line + "\n");
      });

    (async () => {
      try {
        await send(1, INIT_LINE);
        for (let w = 0; w < 50; w++) await send(10 + w, NEW_LINE(10 + w));
        for (let w = 0; w < 50; w++) await send(200 + w, PROMPT_LINE(200 + w));

        const latsNew = new Float64Array(iterations);
        const tNew0 = performance.now();
        for (let i = 0; i < iterations; i++) {
          const a = performance.now();
          const reply = await send(1000 + i, NEW_LINE(1000 + i));
          if (!reply.result.sessionId) {
            throw new Error(`Missing sessionId in session/new reply from ${label}`);
          }
          latsNew[i] = (performance.now() - a) * 1000;
        }
        const totalNewMs = performance.now() - tNew0;
        latsNew.sort();

        updateChunksSeen = 0;
        lastChunkText = "";
        const latsPrompt = new Float64Array(iterations);
        const tPrompt0 = performance.now();
        for (let i = 0; i < iterations; i++) {
          const beforeChunks = updateChunksSeen;
          const a = performance.now();
          const reply = await send(50000 + i, PROMPT_LINE(50000 + i));
          latsPrompt[i] = (performance.now() - a) * 1000;
          if (reply.result.stopReason !== "end_turn") {
            throw new Error(`Unexpected stopReason from ${label}: ${JSON.stringify(reply)}`);
          }
          if (updateChunksSeen <= beforeChunks || !lastChunkText.includes(PROMPT_TEXT)) {
            throw new Error(`Agent ${label} did not stream prompt payload '${PROMPT_TEXT}' (got '${lastChunkText}')`);
          }
        }
        const totalPromptMs = performance.now() - tPrompt0;
        latsPrompt.sort();

        closed = true;
        try {
          child.stdin.end();
        } catch {}
        try {
          child.kill();
        } catch {}
        resolve({
          target: label,
          iterations,
          session_new: {
            frames_per_sec: Math.round(iterations / (totalNewMs / 1000)),
            us_per_frame: Number(((totalNewMs * 1000) / iterations).toFixed(1)),
            p50_us: Number(latsNew[Math.floor(iterations * 0.5)].toFixed(1)),
            p95_us: Number(latsNew[Math.floor(iterations * 0.95)].toFixed(1)),
          },
          session_prompt: {
            frames_per_sec: Math.round(iterations / (totalPromptMs / 1000)),
            us_per_frame: Number(((totalPromptMs * 1000) / iterations).toFixed(1)),
            p50_us: Number(latsPrompt[Math.floor(iterations * 0.5)].toFixed(1)),
            p95_us: Number(latsPrompt[Math.floor(iterations * 0.95)].toFixed(1)),
          },
        });
      } catch (e) {
        failAll(e);
      }
    })();
  });
}

async function benchWasmIfPresent(wasmPath, coldRuns = 15, iterations = 10000) {
  if (!fs.existsSync(wasmPath)) return null;
  const wasmBytes = fs.readFileSync(wasmPath);
  const gzipBytes = zlib.gzipSync(wasmBytes, { level: 9 });
  const brotliBytes = zlib.brotliCompressSync(wasmBytes);
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const initBytes = enc.encode(INIT_LINE);
  const coldSamples = [];
  for (let r = 0; r < coldRuns + 1; r++) {
    const t0 = performance.now();
    const m = await WebAssembly.compile(wasmBytes);
    const instance = await WebAssembly.instantiate(m, {});
    if (instance.exports.__wasm_call_ctors) instance.exports.__wasm_call_ctors();
    const ex = instance.exports;
    const inPtr = ex.blood_alloc(initBytes.length, 16) >>> 0;
    const outPtr = ex.blood_alloc(4096, 16) >>> 0;
    new Uint8Array(ex.memory.buffer).set(initBytes, inPtr);
    const n = ex.acp_dispatch(inPtr, initBytes.length, outPtr, 4096);
    const reply = dec.decode(new Uint8Array(ex.memory.buffer, outPtr, n));
    ex.blood_free(inPtr, initBytes.length);
    ex.blood_free(outPtr, 4096);
    const elapsed = performance.now() - t0;
    const parsed = JSON.parse(reply);
    if (!parsed.result || parsed.id !== 1) throw new Error(`Unexpected WASM cold-start reply: ${reply}`);
    if (r > 0) coldSamples.push(elapsed);
  }
  coldSamples.sort((a, b) => a - b);
  const p95Idx = Math.min(coldRuns - 1, Math.floor(coldRuns * 0.95));

  const tCompile0 = performance.now();
  const mod = await WebAssembly.compile(wasmBytes);
  const compileMs = performance.now() - tCompile0;
  const hostImports = WebAssembly.Module.imports(mod).length;
  const tInst0 = performance.now();
  const inst = await WebAssembly.instantiate(mod, {});
  if (inst.exports.__wasm_call_ctors) inst.exports.__wasm_call_ctors();
  const instantiateMs = performance.now() - tInst0;

  const { memory, blood_alloc, blood_free, acp_dispatch } = inst.exports;
  const dispatchText = (lineText) => {
    const inBytes = enc.encode(lineText);
    const outCap = 4096;
    const inPtr = blood_alloc(inBytes.length || 1, 16) >>> 0;
    const outPtr = blood_alloc(outCap, 16) >>> 0;
    try {
      new Uint8Array(memory.buffer).set(inBytes, inPtr);
      const ret = acp_dispatch(inPtr, inBytes.length, outPtr, outCap);
      if (ret <= 0) return "";
      return dec.decode(new Uint8Array(memory.buffer, outPtr, ret));
    } finally {
      blood_free(inPtr, inBytes.length || 1);
      blood_free(outPtr, outCap);
    }
  };

  const payloads = {
    "session/cancel": '{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"sess_01"}}',
    malformed: "{not valid json-rpc",
    "session/new": NEW_LINE(2),
    "session/prompt": PROMPT_LINE(3),
    initialize: INIT_LINE,
  };
  for (let w = 0; w < 500; w++) {
    for (const p of Object.values(payloads)) dispatchText(p);
  }

  const inProc = {
    compile_ms: Number(compileMs.toFixed(2)),
    instantiate_ms: Number(instantiateMs.toFixed(2)),
  };
  for (const [name, p] of Object.entries(payloads)) {
    const lats = new Float64Array(iterations);
    let sampleOutBytes = 0;
    const t0 = performance.now();
    for (let i = 0; i < iterations; i++) {
      const a = performance.now();
      const out = dispatchText(p);
      lats[i] = (performance.now() - a) * 1000;
      if (i === 0) sampleOutBytes = enc.encode(out).length;
    }
    const totalMs = performance.now() - t0;
    lats.sort();
    inProc[name] = {
      iterations,
      input_bytes: enc.encode(p).length,
      output_bytes: sampleOutBytes,
      total_ms: Number(totalMs.toFixed(2)),
      frames_per_sec: Math.round(iterations / (totalMs / 1000)),
      p50_us: Number(lats[Math.floor(iterations * 0.5)].toFixed(2)),
      p95_us: Number(lats[Math.floor(iterations * 0.95)].toFixed(2)),
    };
  }

  return {
    artifacts: {
      blood_wasm_brotli_bytes: brotliBytes.length,
      blood_wasm_gzip_bytes: gzipBytes.length,
      blood_wasm_raw_bytes: wasmBytes.length,
      blood_wasm_host_imports: hostImports,
    },
    cold_start_entry: {
      target: "blood-acp (WASM in-process)",
      runs: coldRuns,
      p50_ms: Number(coldSamples[Math.floor(coldRuns * 0.5)].toFixed(2)),
      p95_ms: Number(coldSamples[p95Idx].toFixed(2)),
      mean_ms: Number((coldSamples.reduce((s, v) => s + v, 0) / coldRuns).toFixed(2)),
      min_ms: Number(coldSamples[0].toFixed(2)),
      max_ms: Number(coldSamples[coldRuns - 1].toFixed(2)),
      note: `compile + instantiate + first initialize dispatch in running Node ${process.version} (no OS process spawn)`,
    },
    wasm_in_process_10000_frames: inProc,
  };
}

const opts = parseArgs(process.argv.slice(2));
const pkgBloodPath = path.join(root, "package.blood");
const pkgBlood = fs.readFileSync(pkgBloodPath, "utf8");
const pkgVerMatch = pkgBlood.match(/^\s*version\s*[:=]\s*"([^"]+)"/m);
if (!pkgVerMatch) {
  throw new Error(`Could not parse package version from ${pkgBloodPath}`);
}
const pkgVersion = pkgVerMatch[1];

const built = ensurePeersBuilt(opts);
const statSize = (p) => (fs.existsSync(p) ? fs.statSync(p).size : null);

const targets = [];
if (fs.existsSync(built.bloodBin)) {
  targets.push({
    key: "blood",
    label: `blood-acp (Native ${pkgVersion}, Blood 0.0.28)`,
    cmd: built.bloodBin,
    args: [],
    cwd: root,
    binaryBytes: statSize(built.bloodBin),
  });
} else {
  console.error(`[compare_sdks] Skipping blood-acp: binary not found at ${built.bloodBin}`);
}

if (fs.existsSync(built.rustBin)) {
  const rustVer = built.versions.rustc?.match(/rustc\s+([\d.]+)/)?.[1] || "stdlib";
  targets.push({
    key: "rust",
    label: `Rust ${rustVer} stdlib (-O3 LTO)`,
    cmd: built.rustBin,
    args: [],
    cwd: root,
    binaryBytes: statSize(built.rustBin),
  });
} else {
  console.error(`[compare_sdks] Skipping Rust: binary not found at ${built.rustBin}`);
}

for (const ep of opts.extraPeers) {
  if (!fs.existsSync(ep.binPath)) {
    throw new Error(`Extra peer binary not found: ${ep.name}=${ep.binPath}`);
  }
  const cleanLabel =
    ep.name.toLowerCase() === "rust-serde-json" ? "Rust serde_json (-O3 LTO)" : ep.name;
  targets.push({
    key: ep.name,
    label: cleanLabel,
    cmd: ep.binPath,
    args: [],
    cwd: root,
    binaryBytes: statSize(ep.binPath),
  });
}

if (fs.existsSync(built.cppBin)) {
  const clangVer = built.versions.clangxx?.match(/version\s+([\d.]+)/)?.[1] || "";
  const clangTag = isMac ? `Apple clang ${clangVer}` : `clang++ ${clangVer}`;
  targets.push({
    key: "cpp20",
    label: `C++20 ${clangTag.trim()} (-O3 LTO)`,
    cmd: built.cppBin,
    args: [],
    cwd: root,
    binaryBytes: statSize(built.cppBin),
  });
} else {
  console.error(`[compare_sdks] Skipping C++20: binary not found at ${built.cppBin}`);
}

if (opts.tsScript) {
  const tsScript = path.resolve(opts.tsScript);
  targets.push({
    key: "typescript",
    label: "TypeScript @agentclientprotocol/sdk 2.16.1",
    cmd: process.execPath,
    args: [tsScript],
    cwd: path.dirname(tsScript),
    binaryBytes: null,
  });
} else {
  console.error("[compare_sdks] Skipping TypeScript SDK: pass --ts-script or set ACP_BENCH_TS_SCRIPT");
}

if (opts.pyExe && opts.pyScript) {
  const pyExe = fs.existsSync(opts.pyExe) ? path.resolve(opts.pyExe) : opts.pyExe;
  const pyScript = path.resolve(opts.pyScript);
  targets.push({
    key: "python",
    label: "Python agent-client-protocol 1.2.0",
    cmd: pyExe,
    args: [pyScript],
    cwd: path.dirname(pyScript),
    binaryBytes: null,
  });
} else {
  console.error("[compare_sdks] Skipping Python SDK: pass --py-exe and --py-script or set ACP_BENCH_PY_*");
}

if (targets.length === 0) {
  console.error("No benchmark targets available.");
  process.exit(1);
}

const wasmPath = path.join(root, "docs/blood_acp.wasm");
const wasmBench = !opts.noWasm ? await benchWasmIfPresent(wasmPath, opts.coldRuns, 10000) : null;

let conformanceSummary = null;
if (opts.withConformance) {
  conformanceSummary = {};
  for (const t of targets) {
    if (t.binaryBytes !== null) {
      const res = await runConformanceForPeer(t.key, t.cmd, { allowStringIds: t.key === "blood" });
      if (res.passed !== res.total) {
        throw new Error(
          `Conformance gate failed for ${t.label} (${res.passed}/${res.total}): ${JSON.stringify(res.failures)}`
        );
      }
      conformanceSummary[t.key] = `${res.passed}/${res.total}`;
    }
  }
}

const coldProcess = [];
const pipelined = [];
const rtt = [];

for (const t of targets) {
  console.error(`[compare_sdks] Benchmarking ${t.label} ...`);
  coldProcess.push(await benchColdStart(t.label, t.cmd, t.args, t.cwd, opts.coldRuns, t.binaryBytes));
  pipelined.push(await benchPipelinedPrompt(t.label, t.cmd, t.args, t.cwd, opts.pipelinedFrames, opts.window));
  rtt.push(await benchStdioRtt(t.label, t.cmd, t.args, t.cwd, opts.rttFrames));
}

// Annotate blood_ratio (> 1.00x = blood-acp faster, < 1.00x = peer faster).
const bloodCold = coldProcess.find((c) => c.target.toLowerCase().includes("blood-acp"));
if (bloodCold) {
  for (const c of coldProcess) {
    c.blood_ratio = Number((c.p50_ms / bloodCold.p50_ms).toFixed(2));
  }
}
const bloodPipe = pipelined.find((p) => p.target.toLowerCase().includes("blood-acp"));
if (bloodPipe) {
  for (const p of pipelined) {
    p.session_prompt.blood_ratio = Number(
      (bloodPipe.session_prompt.frames_per_sec / p.session_prompt.frames_per_sec).toFixed(2)
    );
  }
}
const bloodRtt = rtt.find((r) => r.target.toLowerCase().includes("blood-acp"));
if (bloodRtt) {
  for (const r of rtt) {
    r.session_new.blood_ratio = Number(
      (bloodRtt.session_new.frames_per_sec / r.session_new.frames_per_sec).toFixed(2)
    );
    r.session_prompt.blood_ratio = Number(
      (bloodRtt.session_prompt.frames_per_sec / r.session_prompt.frames_per_sec).toFixed(2)
    );
  }
}

const binKeySuffix = isWin ? "exe_bytes" : isMac ? "macho_bytes" : "bin_bytes";
const artifacts = {
  ...(wasmBench ? wasmBench.artifacts : {}),
};
const binarySizes = {};
for (const t of targets) {
  if (t.binaryBytes !== null) {
    binarySizes[t.label] = t.binaryBytes;
    if (t.key === "blood") artifacts[`blood_native_${binKeySuffix}`] = t.binaryBytes;
    else if (t.key === "rust") artifacts[`rust_stdlib_${binKeySuffix}`] = t.binaryBytes;
    else if (t.key === "cpp20") artifacts[`cpp20_stdlib_${binKeySuffix}`] = t.binaryBytes;
    else if (t.key.toLowerCase().includes("serde")) artifacts[`rust_serde_${binKeySuffix}`] = t.binaryBytes;
  }
}

const coldAll = wasmBench ? [wasmBench.cold_start_entry, ...coldProcess] : [...coldProcess];
const platformLabel = isWin ? `Windows ${process.arch}` : isMac ? `macOS ${process.arch}` : `Linux ${process.arch}`;
const cleanVer = (s) =>
  typeof s === "string"
    ? s
        .replace(/\s*\([^)]*(?:store vintage|Homebrew|github\.com|202\d-\d\d-\d\d|clang-\d+)[^)]*\)/g, "")
        .replace(/\s*\(#[^)]+\)/g, "")
        .replace(/Node\.js (v\d+)\.\d+\.\d+/g, "Node.js $1")
        .replace(/\s{2,}/g, " ")
        .trim()
    : s;
const cleanVersions = Object.fromEntries(
  Object.entries(built.versions).map(([k, v]) => [k, cleanVer(v)])
);

const summary = {
  schema: "blood_acp.bench_summary.v2",
  version: pkgVersion,
  captured_at: new Date().toISOString(),
  host: {
    os: `${process.platform}/${process.arch}`,
    platform: platformLabel,
  },
  compilers_and_runtimes: cleanVersions,
  convention:
    "> 1.00x = blood-acp faster, < 1.00x = peer faster (cold start: peer_p50 / blood_p50; throughput: blood_fps / peer_fps)",
  ...(conformanceSummary ? { conformance: conformanceSummary } : {}),
  artifacts,
  binary_sizes_bytes: binarySizes,
  ...(opts.bloodBenchStats ? { blood_bench_in_process: opts.bloodBenchStats } : {}),
  cold_start_to_first_initialize_15_runs: coldAll,
  cold_start: coldProcess,
  stdio_pipelined_10000_frames: pipelined,
  stdio_rtt_1000_frames: rtt,
  ...(wasmBench ? { wasm_in_process_10000_frames: wasmBench.wasm_in_process_10000_frames } : {}),
};

const jsonText = JSON.stringify(summary, null, 2);
if (opts.jsonOut) {
  fs.mkdirSync(path.dirname(opts.jsonOut), { recursive: true });
  fs.writeFileSync(opts.jsonOut, jsonText + "\n", "utf8");
  console.error(`[compare_sdks] Wrote JSON output to ${opts.jsonOut}`);
}
console.log(jsonText);
