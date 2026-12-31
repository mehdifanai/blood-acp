#!/usr/bin/env node
/**
 * Reproducible 5-language ACP v1 stdio echo-agent benchmark:
 *   1. blood-acp (blood 0.0.28 --release --opt 3 --lto full)
 *   2. Rust 1.89 stdlib (-C opt-level=3 -C lto=fat -C strip=symbols) -> bench/peers/echo_agent_rust.rs
 *   3. C++20 clang++ 23.1 (-std=c++20 -O3 -flto -fuse-ld=lld)        -> bench/peers/echo_agent_cpp.cpp
 *   4. Official TypeScript SDK (@agentclientprotocol/sdk, optional via ACP_BENCH_TS_SCRIPT)
 *   5. Official Python SDK (agent-client-protocol, optional via ACP_BENCH_PY_EXE + ACP_BENCH_PY_SCRIPT)
 *
 * Usage:
 *   blood build --release --opt 3 --lto full -o bench/echo_agent_blood examples/echo_agent.blood
 *   rustc -C opt-level=3 -C lto=fat -C codegen-units=1 -C strip=symbols bench/peers/echo_agent_rust.rs -o bench/echo_agent_rust
 *   clang++ -std=c++20 -O3 -flto -fuse-ld=lld bench/peers/echo_agent_cpp.cpp -o bench/echo_agent_cpp
 *   node bench/compare_sdks.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { performance } from "node:perf_hooks";

const ext = process.platform === "win32" ? ".exe" : "";
const root = path.resolve(import.meta.dirname, "..");
const binDir = process.env.ACP_BENCH_BIN_DIR ? path.resolve(process.env.ACP_BENCH_BIN_DIR) : path.join(root, "bench");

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
  JSON.stringify({ jsonrpc: "2.0", id, method: "session/new", params: { cwd: "/workspace/demo", mcpServers: [] } });

const PROMPT_LINE = (id) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "session/prompt",
    params: { sessionId: "sess_01", prompt: [{ type: "text", text: PROMPT_TEXT }] },
  });

function measureColdStartOnce(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderr = "";
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rl.close();
      try { child.stdin.end(); } catch {}
      try { child.kill(); } catch {}
      if (err) reject(err);
      else resolve(val);
    };
    const t0 = performance.now();
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    const rl = readline.createInterface({ input: child.stdout });
    const timer = setTimeout(() => {
      finish(new Error(`Cold-start timeout (${cmd}): ${stderr}`));
    }, 15000);
    rl.once("line", (line) => {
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

async function benchColdStart(label, cmd, args, cwd, runs = 15) {
  await measureColdStartOnce(cmd, args, cwd);
  const times = [];
  for (let i = 0; i < runs; i++) times.push(await measureColdStartOnce(cmd, args, cwd));
  times.sort((a, b) => a - b);
  return {
    target: label,
    runs,
    p50_ms: Number(times[Math.floor(runs * 0.5)].toFixed(2)),
    mean_ms: Number((times.reduce((s, v) => s + v, 0) / runs).toFixed(2)),
    min_ms: Number(times[0].toFixed(2)),
    max_ms: Number(times[runs - 1].toFixed(2)),
  };
}

function benchStdioRtt(label, cmd, args, cwd, iterations = 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    let stderr = "";
    let closed = false;
    let updateChunksSeen = 0;
    let lastChunkText = "";
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    const rl = readline.createInterface({ input: child.stdout });
    const pending = new Map();

    const failAll = (err) => {
      if (closed) return;
      closed = true;
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.rej(err);
      }
      pending.clear();
      rl.close();
      try { child.stdin.end(); } catch {}
      try { child.kill(); } catch {}
      reject(err);
    };

    child.on("error", failAll);
    child.on("exit", (code) => {
      if (!closed && pending.size > 0) {
        failAll(new Error(`Process exited mid-benchmark (code=${code}, ${label}): ${stderr}`));
      }
    });

    rl.on("line", (line) => {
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
      if (obj.id !== undefined && pending.has(obj.id)) {
        const entry = pending.get(obj.id);
        pending.delete(obj.id);
        clearTimeout(entry.timer);
        if (obj.error || !obj.result) {
          entry.rej(new Error(`JSON-RPC error/missing result from ${label}: ${line}`));
        } else {
          entry.res(obj);
        }
      }
    });

    const send = (id, line) =>
      new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`RTT timeout id=${id} (${label}): ${stderr}`)), 10000);
        pending.set(id, { timer, res, rej });
        child.stdin.write(line + "\n");
      });

    (async () => {
      try {
        await send(1, INIT_LINE);
        for (let w = 0; w < 50; w++) await send(10 + w, NEW_LINE(10 + w));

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
            throw new Error(
              `Agent ${label} did not stream prompt payload '${PROMPT_TEXT}' (got '${lastChunkText}')`
            );
          }
        }
        const totalPromptMs = performance.now() - tPrompt0;
        latsPrompt.sort();

        closed = true;
        rl.close();
        child.stdin.end();
        child.kill();
        resolve({
          target: label,
          iterations,
          session_new: {
            frames_per_sec: Math.round(iterations / (totalNewMs / 1000)),
            p50_us: Number(latsNew[Math.floor(iterations * 0.5)].toFixed(1)),
            p95_us: Number(latsNew[Math.floor(iterations * 0.95)].toFixed(1)),
          },
          session_prompt: {
            frames_per_sec: Math.round(iterations / (totalPromptMs / 1000)),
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

const pkgBloodPath = path.join(root, "package.blood");
const pkgBlood = fs.readFileSync(pkgBloodPath, "utf8");
const pkgVerMatch = pkgBlood.match(/^\s*version\s*[:=]\s*"([^"]+)"/m);
if (!pkgVerMatch) {
  throw new Error(`Could not parse package version from ${pkgBloodPath}`);
}
const pkgVersion = pkgVerMatch[1];

const targets = [];
const bloodBin = path.join(binDir, `echo_agent_blood${ext}`);
const rustBin = path.join(binDir, `echo_agent_rust${ext}`);
const cppBin = path.join(binDir, `echo_agent_cpp${ext}`);
if (fs.existsSync(bloodBin)) {
  targets.push({ label: `blood-acp (Native ${pkgVersion}, Blood 0.0.28)`, cmd: bloodBin, args: [], cwd: root });
} else {
  console.error(`[compare_sdks] Skipping blood-acp: binary not found at ${bloodBin}`);
}
if (fs.existsSync(rustBin)) {
  targets.push({ label: "Rust 1.89 stdlib (-O3 LTO)", cmd: rustBin, args: [], cwd: root });
} else {
  console.error(`[compare_sdks] Skipping Rust 1.89: binary not found at ${rustBin}`);
}
if (fs.existsSync(cppBin)) {
  targets.push({ label: "C++20 clang++ 23.1 (-O3 LTO)", cmd: cppBin, args: [], cwd: root });
} else {
  console.error(`[compare_sdks] Skipping C++20: binary not found at ${cppBin}`);
}
if (process.env.ACP_BENCH_TS_SCRIPT) {
  const tsScript = path.resolve(process.env.ACP_BENCH_TS_SCRIPT);
  targets.push({
    label: "TypeScript @agentclientprotocol/sdk 2.16.1",
    cmd: process.execPath,
    args: [tsScript],
    cwd: path.dirname(tsScript),
  });
} else {
  console.error("[compare_sdks] Skipping TypeScript SDK: set ACP_BENCH_TS_SCRIPT to bench/peers/echo_agent_ts.mjs inside an npm install dir");
}
if (process.env.ACP_BENCH_PY_EXE && process.env.ACP_BENCH_PY_SCRIPT) {
  const pyExe = fs.existsSync(process.env.ACP_BENCH_PY_EXE)
    ? path.resolve(process.env.ACP_BENCH_PY_EXE)
    : process.env.ACP_BENCH_PY_EXE;
  const pyScript = path.resolve(process.env.ACP_BENCH_PY_SCRIPT);
  targets.push({
    label: "Python agent-client-protocol 1.2.0",
    cmd: pyExe,
    args: [pyScript],
    cwd: path.dirname(pyScript),
  });
} else {
  console.error("[compare_sdks] Skipping Python SDK: set ACP_BENCH_PY_EXE and ACP_BENCH_PY_SCRIPT to bench/peers/echo_agent_py.py");
}

if (targets.length === 0) {
  console.error("Build binaries first (see header comment in bench/compare_sdks.mjs).");
  process.exit(1);
}

const cold = [];
const rtt = [];
for (const t of targets) {
  cold.push(await benchColdStart(t.label, t.cmd, t.args, t.cwd));
  rtt.push(await benchStdioRtt(t.label, t.cmd, t.args, t.cwd));
}
console.log(JSON.stringify({ cold_start: cold, stdio_rtt_1000_frames: rtt }, null, 2));
