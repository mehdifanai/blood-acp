#!/usr/bin/env node
/**
 * Reproducible unthrottled OS pipe streaming benchmark (50,000 session/prompt -> 100,000 verified lines, 5-trial median).
 * Eliminates Node sliding-window IPC coalescing by feeding the prebuilt NDJSON payload straight into stdin
 * and verifying exact output line count and EOF exit status.
 *
 * Usage:
 *   node bench/bench_pipe.mjs [--frames 50000] [--trials 5] [--peer name=path]...
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = path.resolve(import.meta.dirname, "..");
const ext = process.platform === "win32" ? ".exe" : "";

let frames = 50000;
let trials = 5;
const customPeers = [];

for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === "--frames") frames = Number(process.argv[++i]);
  else if (arg === "--trials") trials = Number(process.argv[++i]);
  else if (arg === "--peer") {
    const [name, binPath] = String(process.argv[++i]).split("=");
    customPeers.push({ name, binPath: path.resolve(binPath) });
  }
}

const defaultPeers = [
  { name: "blood", binPath: path.join(ROOT, "bench", `echo_agent_blood${ext}`) },
  { name: "cpp20", binPath: path.join(ROOT, "bench", `echo_agent_cpp${ext}`) },
  { name: "rust_stdlib", binPath: path.join(ROOT, "bench", `echo_agent_rust${ext}`) },
  { name: "rust_serde_json", binPath: path.join(ROOT, "bench/peers/rust_serde/target/release", `echo_agent_rust_serde${ext}`) },
];

const peers = (customPeers.length ? customPeers : defaultPeers).filter((p) => fs.existsSync(p.binPath));
if (!peers.length) {
  console.error("No compiled peer binaries found. Build peers first (see bench/README.md).");
  process.exit(1);
}

const lines = [];
for (let i = 1; i <= frames; i++) {
  lines.push(
    `{"jsonrpc":"2.0","id":${i},"method":"session/prompt","params":{"sessionId":"sess_bench","prompt":[{"type":"text","text":"benchmark payload ${i}"}]}}\n`
  );
}
const payload = Buffer.from(lines.join(""), "utf8");
const expectedOutLines = frames * 2;

function runTrial(binPath) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const child = spawn(binPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    let outLines = 0;
    let outBytes = 0;
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.stdout.on("data", (chunk) => {
      outBytes += chunk.length;
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] === 10) outLines++;
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const ms = performance.now() - t0;
      if (code !== 0) return reject(new Error(`${binPath} exited ${code}: ${stderr}`));
      if (outLines !== expectedOutLines) {
        return reject(new Error(`${binPath}: expected ${expectedOutLines} output lines, got ${outLines}`));
      }
      resolve({ ms: Number(ms.toFixed(2)), outLines, outBytes });
    });
    child.stdin.end(payload);
  });
}

const results = {};
for (const p of peers) {
  // 1 warm-up trial
  await runTrial(p.binPath);
  const runsMs = [];
  let last = null;
  for (let t = 0; t < trials; t++) {
    last = await runTrial(p.binPath);
    runsMs.push(last.ms);
  }
  const sorted = [...runsMs].sort((a, b) => a - b);
  const medianMs = sorted[Math.floor(sorted.length / 2)];
  results[p.name] = {
    frames,
    output_lines: last.outLines,
    output_bytes: last.outBytes,
    runs_ms: runsMs,
    median_ms: medianMs,
    frames_per_sec: Math.round((frames / medianMs) * 1000),
  };
}

const bloodFps = results.blood?.frames_per_sec;
if (bloodFps) {
  for (const r of Object.values(results)) {
    r.blood_ratio = Number((bloodFps / r.frames_per_sec).toFixed(2));
  }
}

console.log(JSON.stringify(results, null, 2));
