#!/usr/bin/env node
/**
 * Reproducible 4-language ACP v1 stdio echo-agent benchmark:
 *   1. blood-acp (blood 0.0.28 --release --opt 3 --lto full)
 *   2. Rust 1.89 stdlib (-C opt-level=3 -C lto=fat -C strip=symbols) -> bench/peers/echo_agent_rust.rs
 *   3. Official TypeScript SDK (@agentclientprotocol/sdk, optional if installed in ACP_BENCH_TS_SCRIPT)
 *   4. Official Python SDK (agent-client-protocol, optional if installed in ACP_BENCH_PY_CMD)
 *
 * Usage:
 *   blood build --release --opt 3 --lto full -o bench/echo_agent_blood examples/echo_agent.blood
 *   rustc -C opt-level=3 -C lto=fat -C codegen-units=1 -C strip=symbols bench/peers/echo_agent_rust.rs -o bench/echo_agent_rust
 *   node bench/compare_sdks.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { performance } from "node:perf_hooks";

const ext = process.platform === "win32" ? ".exe" : "";
const root = path.resolve(import.meta.dirname, "..");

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
  JSON.stringify({ jsonrpc: "2.0", id, method: "session/new", params: { cwd: "/workspace", mcpServers: [] } });

const PROMPT_LINE = (id) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "session/prompt",
    params: { sessionId: "sess_01", prompt: [{ type: "text", text: "ping from ACP bench" }] },
  });

function measureColdStartOnce(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    const rl = readline.createInterface({ input: child.stdout });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Cold-start timeout: ${cmd}`));
    }, 15000);
    rl.once("line", (line) => {
      const elapsed = performance.now() - t0;
      clearTimeout(timer);
      rl.close();
      child.stdin.end();
      child.kill();
      const parsed = JSON.parse(line);
      if (!parsed.result || parsed.id !== 1) reject(new Error(`Unexpected reply: ${line}`));
      else resolve(elapsed);
    });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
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
  };
}

function benchStdioRtt(label, cmd, args, cwd, iterations = 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    const rl = readline.createInterface({ input: child.stdout });
    const pending = new Map();
    rl.on("line", (line) => {
      try {
        const obj = JSON.parse(line);
        if (obj.id !== undefined && pending.has(obj.id)) {
          const fn = pending.get(obj.id);
          pending.delete(obj.id);
          fn(obj);
        }
      } catch {}
    });
    const send = (id, line) =>
      new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error(`RTT timeout id=${id} (${label})`)), 10000);
        pending.set(id, (o) => { clearTimeout(t); res(o); });
        child.stdin.write(line + "\n");
      });

    (async () => {
      try {
        await send(1, INIT_LINE);
        for (let w = 0; w < 50; w++) await send(10 + w, NEW_LINE(10 + w));
        const lats = new Float64Array(iterations);
        const t0 = performance.now();
        for (let i = 0; i < iterations; i++) {
          const a = performance.now();
          await send(1000 + i, PROMPT_LINE(1000 + i));
          lats[i] = (performance.now() - a) * 1000;
        }
        const totalMs = performance.now() - t0;
        lats.sort();
        rl.close();
        child.stdin.end();
        child.kill();
        resolve({
          target: label,
          iterations,
          session_prompt_fps: Math.round(iterations / (totalMs / 1000)),
          p50_us: Number(lats[Math.floor(iterations * 0.5)].toFixed(1)),
          p95_us: Number(lats[Math.floor(iterations * 0.95)].toFixed(1)),
        });
      } catch (e) {
        rl.close();
        child.kill();
        reject(e);
      }
    })();
  });
}

const targets = [];
const bloodBin = path.join(root, "bench", `echo_agent_blood${ext}`);
const rustBin = path.join(root, "bench", `echo_agent_rust${ext}`);
if (fs.existsSync(bloodBin)) targets.push({ label: "blood-acp (Native)", cmd: bloodBin, args: [], cwd: root });
if (fs.existsSync(rustBin)) targets.push({ label: "Rust stdlib (-O3 LTO)", cmd: rustBin, args: [], cwd: root });
if (process.env.ACP_BENCH_TS_SCRIPT) {
  targets.push({ label: "TypeScript @agentclientprotocol/sdk", cmd: process.execPath, args: [process.env.ACP_BENCH_TS_SCRIPT], cwd: path.dirname(process.env.ACP_BENCH_TS_SCRIPT) });
}
if (process.env.ACP_BENCH_PY_EXE && process.env.ACP_BENCH_PY_SCRIPT) {
  targets.push({ label: "Python agent-client-protocol", cmd: process.env.ACP_BENCH_PY_EXE, args: [process.env.ACP_BENCH_PY_SCRIPT], cwd: path.dirname(process.env.ACP_BENCH_PY_SCRIPT) });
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
console.log(JSON.stringify({ cold_start: cold, stdio_session_prompt: rtt }, null, 2));
