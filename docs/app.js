const PRESETS = {
  initialize: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: false },
          terminal: true,
        },
        clientInfo: { name: "zed-browser", version: "0.200" },
      },
    },
    null,
    2
  ),
  session_new: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "session/new",
      params: {
        cwd: "/workspace/demo",
        mcpServers: [],
      },
    },
    null,
    2
  ),
  session_load: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: "load-req-1",
      method: "session/load",
      params: {
        sessionId: "sess_blood_01",
        cwd: "/workspace/demo",
        mcpServers: [],
      },
    },
    null,
    2
  ),
  authenticate: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: "auth-req-1",
      method: "authenticate",
      params: { methodId: "token" },
    },
    null,
    2
  ),
  session_prompt: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: {
        sessionId: "sess_blood_01",
        prompt: [{ type: "text", text: "ping from Blood WASM" }],
      },
    },
    null,
    2
  ),
  resource_link: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: "res-req-1",
      method: "session/prompt",
      params: {
        sessionId: "sess_blood_01",
        prompt: [
          {
            type: "resource_link",
            uri: "file:///workspace/lib.blood",
            name: "lib.blood",
          },
        ],
      },
    },
    null,
    2
  ),
  fs_read: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: "fs-read-1",
      method: "fs/read_text_file",
      params: {
        sessionId: "sess_blood_01",
        path: "/workspace/lib.blood",
      },
    },
    null,
    2
  ),
  fs_jail_escape: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: "fs-jail-1",
      method: "fs/read_text_file",
      params: {
        sessionId: "sess_blood_01",
        path: "/workspace/../../etc/passwd",
      },
    },
    null,
    2
  ),
  fs_write: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: "fs-write-1",
      method: "fs/write_text_file",
      params: {
        sessionId: "sess_blood_01",
        path: "/workspace/out.txt",
        content: "hello from blood-acp v0.4.0",
      },
    },
    null,
    2
  ),
  terminal_create: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: "term-1",
      method: "terminal/create",
      params: {
        sessionId: "sess_blood_01",
        command: "blood",
        args: ["test"],
        cwd: "/workspace",
      },
    },
    null,
    2
  ),
  session_cancel: JSON.stringify(
    {
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: "sess_blood_01" },
    },
    null,
    2
  ),
  unknown_method: JSON.stringify(
    {
      jsonrpc: "2.0",
      id: "unk-9",
      method: "workspace/unknown",
      params: {},
    },
    null,
    2
  ),
  malformed: "{not valid json-rpc",
};

const enc = new TextEncoder();
const dec = new TextDecoder();

let wasmModule = null;
let wasmInstance = null;
let activeLayer = "wasm";
let capsMask = 1; // Default least-privilege: FsReadCap ON (1), FsWriteCap OFF (0), TerminalCap OFF (0)
let traceSeq = 0;

const CAP_LABELS = { 1: "FsReadCap", 2: "FsWriteCap", 4: "TerminalCap" };

const statusEl = document.getElementById("wasm-status");
const inputEl = document.getElementById("frame-input");
const outputEl = document.getElementById("frame-output");
const byteCountEl = document.getElementById("byte-count");
const replyCodeEl = document.getElementById("reply-code");
const replySummaryEl = document.getElementById("reply-summary");
const latencyEl = document.getElementById("latency-label");
const traceBody = document.getElementById("trace-body");
const traceCountEl = document.getElementById("trace-count");
const layerNoteEl = document.getElementById("layer-note");
const capsMaskEl = document.getElementById("caps-mask-label");
const themeBtn = document.getElementById("theme-toggle");

function instantiateWasm() {
  const inst = new WebAssembly.Instance(wasmModule, {});
  if (inst.exports.__wasm_call_ctors) {
    inst.exports.__wasm_call_ctors();
  }
  wasmInstance = inst;
}

async function loadWasm() {
  try {
    const resp = await fetch("blood_acp.wasm");
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const bytes = await resp.arrayBuffer();
    wasmModule = await WebAssembly.compile(bytes);
    instantiateWasm();
    statusEl.textContent = `ready (${(bytes.byteLength / 1024).toFixed(1)} KiB live WASM)`;
  } catch (err) {
    statusEl.textContent = `unavailable (${err.message})`;
    outputEl.textContent = `Failed to load blood_acp.wasm: ${err.message}`;
  }
}

function dispatchViaWasm(lineText, sandboxMask = null) {
  if (!wasmModule || !wasmInstance) {
    throw new Error("WASM module not loaded yet");
  }
  const e = wasmInstance.exports;
  const useSandbox = sandboxMask !== null && typeof e.acp_dispatch_sandbox === "function";
  const invoke = (inPtr, inLen, outPtr, outCap) =>
    useSandbox
      ? e.acp_dispatch_sandbox(inPtr, inLen, sandboxMask, outPtr, outCap)
      : e.acp_dispatch(inPtr, inLen, outPtr, outCap);
  const inBytes = enc.encode(lineText);
  let outCap = 4096;
  let inPtr = 0;
  let outPtr = 0;

  try {
    inPtr = e.blood_alloc(inBytes.length || 1, 16) >>> 0;
    outPtr = e.blood_alloc(outCap, 16) >>> 0;
    if (!inPtr || !outPtr) throw new Error("blood_alloc returned 0");
    new Uint8Array(e.memory.buffer).set(inBytes, inPtr);
    let ret = invoke(inPtr, inBytes.length, outPtr, outCap);
    if (ret < 0) {
      e.blood_free(outPtr, outCap);
      outPtr = 0;
      outCap = (-ret) + 64;
      outPtr = e.blood_alloc(outCap, 16) >>> 0;
      if (!outPtr) throw new Error("blood_alloc retry returned 0");
      ret = invoke(inPtr, inBytes.length, outPtr, outCap);
    }
    if (ret === 0) {
      return { ret: 0, text: "" };
    }
    if (ret < 0) {
      return { ret, text: "" };
    }
    const view = new Uint8Array(e.memory.buffer, outPtr, ret);
    return { ret, text: dec.decode(view) };
  } catch (trapErr) {
    // Per Blood v0.0.28 guide ffi: discard instance on any escaping trap.
    instantiateWasm();
    throw trapErr;
  } finally {
    if (e === wasmInstance.exports) {
      if (inPtr) e.blood_free(inPtr, inBytes.length || 1);
      if (outPtr) e.blood_free(outPtr, outCap);
    }
  }
}

function formatNdjson(raw) {
  if (!raw.trim()) return "(no reply frame — notification accepted)";
  return raw
    .trim()
    .split("\n")
    .map((line) => {
      try {
        return JSON.stringify(JSON.parse(line), null, 2);
      } catch {
        return line;
      }
    })
    .join("\n\n");
}

function normalizeNdjsonInput(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    JSON.parse(trimmed);
    return trimmed.replace(/\r?\n/g, " ");
  } catch {}
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2) {
    let anyCompleteJsonLine = false;
    for (const line of lines) {
      if (line.startsWith("{") && line.endsWith("}")) {
        try {
          JSON.parse(line);
          anyCompleteJsonLine = true;
          break;
        } catch {}
      }
    }
    if (anyCompleteJsonLine) {
      return lines.join("\n");
    }
  }
  return trimmed.replace(/\r?\n/g, " ");
}

function detectMethod(raw) {
  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2) {
    try {
      const last = JSON.parse(lines[lines.length - 1]);
      if (typeof last.method === "string") {
        return `${last.method} (${lines.length}-line batch)`;
      }
    } catch {}
  }
  try {
    const obj = JSON.parse(raw);
    return typeof obj.method === "string" ? obj.method : "(no method)";
  } catch {
    return "(parse error)";
  }
}

function updateByteCount() {
  const n = enc.encode(inputEl.value).length;
  byteCountEl.textContent = `${n} bytes UTF-8`;
}

function appendTraceRow(method, layer, ret, ms, summary) {
  if (traceSeq === 0) traceBody.innerHTML = "";
  traceSeq += 1;
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td class="mono-dim">${traceSeq}</td>
    <td><code>${escapeHtml(method)}</code></td>
    <td><code>${escapeHtml(layer)}</code></td>
    <td><code>${escapeHtml(String(ret))}</code></td>
    <td class="mono-dim">${ms.toFixed(2)} ms</td>
    <td>${escapeHtml(summary)}</td>
  `;
  traceBody.prepend(tr);
  traceCountEl.textContent = `${traceSeq} ${traceSeq === 1 ? "frame" : "frames"}`;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function summarizeReply(raw) {
  const lines = raw.trim() ? raw.trim().split("\n") : [];
  if (lines.length === 0) return "notification: no response frame";
  if (lines.length === 2) return "streamed session/update + end_turn";
  if (lines.length > 2) return `${lines.length} NDJSON frames dispatched`;
  try {
    const obj = JSON.parse(lines[0]);
    if (obj && obj.error && typeof obj.error.code === "number") {
      if (typeof obj.error.message === "string" && obj.error.message.includes("capability denied")) {
        return `sandbox denied (${obj.error.code})`;
      }
      return `JSON-RPC error (${obj.error.code})`;
    }
    return "valid ACP v1 JSON-RPC response";
  } catch {
    return "non-JSON output";
  }
}

function describeCapsMask(mask) {
  const active = [];
  if (mask & 1) active.push("FsRead");
  if (mask & 2) active.push("FsWrite");
  if (mask & 4) active.push("Terminal");
  return active.length ? active.join("+") : "none";
}

function runDispatch() {
  const compact = normalizeNdjsonInput(inputEl.value);
  const method = detectMethod(compact);
  if (!wasmModule || !wasmInstance) {
    outputEl.textContent = "WASM module is not loaded yet. Wait for status 'ready'.";
    replyCodeEl.textContent = "unavailable";
    latencyEl.textContent = "—";
    replySummaryEl.textContent = "WASM not ready";
    return;
  }
  const t0 = performance.now();
  try {
    const { ret, text } = dispatchViaWasm(compact, capsMask);
    const ms = performance.now() - t0;
    const formatted = formatNdjson(text);
    outputEl.textContent = formatted;
    replyCodeEl.textContent = `${ret} bytes`;
    latencyEl.textContent = `${ms.toFixed(2)} ms`;
    const summary = summarizeReply(text);
    replySummaryEl.textContent = summary;
    const layerLabel =
      activeLayer === "wasm"
        ? `sandbox (${describeCapsMask(capsMask)})`
        : `StdioTransport (${describeCapsMask(capsMask)})`;
    appendTraceRow(method, layerLabel, ret, ms, summary);
  } catch (err) {
    const ms = performance.now() - t0;
    outputEl.textContent = `WASM trap/error (instance cleanly reset): ${err.message}`;
    replyCodeEl.textContent = "reset";
    latencyEl.textContent = `${ms.toFixed(2)} ms`;
    replySummaryEl.textContent = "Re-instantiated fresh WASM module";
    appendTraceRow(method, "trap-reset", "err", ms, err.message);
  }
}

document.querySelectorAll(".preset").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".preset").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    inputEl.value = PRESETS[btn.dataset.preset] ?? "";
    updateByteCount();
  });
});

document.querySelectorAll(".cap-toggle").forEach((btn) => {
  btn.addEventListener("click", () => {
    const bit = Number(btn.dataset.cap) || 0;
    capsMask ^= bit;
    const enabled = (capsMask & bit) !== 0;
    btn.classList.toggle("active", enabled);
    btn.setAttribute("aria-pressed", enabled ? "true" : "false");
    btn.textContent = `${CAP_LABELS[bit]}: ${enabled ? "ON" : "OFF"}`;
    if (capsMaskEl) capsMaskEl.textContent = String(capsMask);
    const method = detectMethod(normalizeNdjsonInput(inputEl.value));
    if (wasmModule && wasmInstance && (method.startsWith("fs/") || method.startsWith("terminal/"))) {
      runDispatch();
    }
  });
});

document.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeLayer = btn.dataset.layer;
    layerNoteEl.innerHTML =
      activeLayer === "wasm"
        ? "Every click invokes <code>acp_dispatch_sandbox(inPtr, inLen, capsMask, outPtr, outCap)</code> inside <code>blood_acp.wasm</code> directly in your browser. Toggle host capability layers below to watch Blood deny or grant <code>fs/*</code> and <code>terminal/*</code> reverse callbacks at runtime."
        : "Browser mode executes the exact same Blood router inside <code>blood_acp.wasm</code>. Locally in Zed or Neovim (<code>codecompanion.nvim</code>), <code>StdioTransport</code> handles NDJSON lines over OS pipes.";
  });
});

document.getElementById("send-btn").addEventListener("click", runDispatch);
document.getElementById("clear-btn").addEventListener("click", () => {
  traceSeq = 0;
  traceBody.innerHTML = '<tr class="empty-row"><td colspan="6">No frames dispatched yet.</td></tr>';
  traceCountEl.textContent = "0 frames";
});
document.getElementById("copy-btn").addEventListener("click", async (e) => {
  try {
    await navigator.clipboard.writeText(outputEl.textContent);
    e.target.textContent = "Copied";
    setTimeout(() => { e.target.textContent = "Copy output"; }, 1200);
  } catch {
    e.target.textContent = "Copy failed";
  }
});

const copyCliBtn = document.getElementById("copy-cli-btn");
if (copyCliBtn) {
  copyCliBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(document.getElementById("cli-snippet").textContent.trim());
      copyCliBtn.textContent = "Copied";
    } catch {
      copyCliBtn.textContent = "Copy failed";
    }
    setTimeout(() => { copyCliBtn.textContent = "Copy build"; }, 1400);
  });
}

const copyEmbedBtn = document.getElementById("copy-embed-btn");
if (copyEmbedBtn) {
  copyEmbedBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(document.getElementById("embed-snippet").textContent.trim());
      copyEmbedBtn.textContent = "Copied";
    } catch {
      copyEmbedBtn.textContent = "Copy failed";
    }
    setTimeout(() => { copyEmbedBtn.textContent = "Copy JS embed"; }, 1400);
  });
}

themeBtn.addEventListener("click", () => {
  const root = document.documentElement;
  const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
  root.setAttribute("data-theme", next);
  themeBtn.textContent = next === "dark" ? "Light" : "Dark";
});

const benchBtn = document.getElementById("bench-btn");
const benchNote = document.getElementById("bench-note");
if (benchBtn) {
  benchBtn.addEventListener("click", () => {
    if (!wasmModule || !wasmInstance) return;
    benchBtn.disabled = true;
    benchBtn.textContent = "Running…";
    setTimeout(() => {
      try {
        const order = ["session_cancel", "malformed", "session_new", "session_prompt", "initialize"];
        const N = 1000;
        const measured = {};
        for (const k of order) {
          const compact = PRESETS[k].replace(/\r?\n/g, " ").trim();
          for (let w = 0; w < 50; w++) dispatchViaWasm(compact);
          const lats = new Float64Array(N);
          const t0 = performance.now();
          for (let i = 0; i < N; i++) {
            const a = performance.now();
            dispatchViaWasm(compact);
            lats[i] = (performance.now() - a) * 1000;
          }
          const totalMs = Math.max(0.01, performance.now() - t0);
          lats.sort();
          const inLen = enc.encode(compact).length;
          const fps = Math.round(N / (totalMs / 1000));
          measured[k] = {
            fps,
            meanUs: (totalMs * 1000) / N,
            mbPerSec: (fps * inLen) / 1e6,
          };
        }
        const maxFps = Math.max(...Object.values(measured).map((m) => m.fps), 1);
        for (const k of order) {
          const row = document.querySelector(`.bench-row[data-bench="${k}"]`);
          if (!row) continue;
          const m = measured[k];
          const pct = Math.max(8, Math.round((m.fps / maxFps) * 100));
          row.querySelector(".bench-fill").style.width = `${pct}%`;
          row.querySelector(".bench-num").innerHTML = `<strong>${m.fps.toLocaleString()}</strong>/s · ${m.meanUs.toFixed(1)} µs · ${m.mbPerSec.toFixed(0)} MB/s`;
        }
        benchNote.textContent = `Live browser result (${N.toLocaleString()} frames × 5 methods executed inside blood_acp.wasm on this tab). Reproducible CLI suite: node bench/bench_wasm.mjs.`;
      } catch (err) {
        benchNote.textContent = `Benchmark interrupted: ${err.message}`;
      } finally {
        benchBtn.disabled = false;
        benchBtn.textContent = "Run Live Browser Benchmark";
      }
    }, 20);
  });
}

const jailInputEl = document.getElementById("jail-path-input");
const jailBtn = document.getElementById("jail-check-btn");
const jailResultEl = document.getElementById("jail-result");
if (jailBtn && jailInputEl && jailResultEl) {
  jailBtn.addEventListener("click", () => {
    if (!wasmModule || !wasmInstance || typeof wasmInstance.exports.acp_check_jail !== "function") {
      jailResultEl.textContent = "WASM not ready";
      return;
    }
    const e = wasmInstance.exports;
    const payload = enc.encode(JSON.stringify({ root: "/workspace", path: jailInputEl.value }));
    let inPtr = 0;
    let outPtr = 0;
    let outCap = 2048;
    try {
      inPtr = e.blood_alloc(payload.length || 1, 16) >>> 0;
      outPtr = e.blood_alloc(outCap, 16) >>> 0;
      if (!inPtr || !outPtr) throw new Error("blood_alloc returned 0");
      new Uint8Array(e.memory.buffer).set(payload, inPtr);
      let n = e.acp_check_jail(inPtr, payload.length, outPtr, outCap);
      if (n < 0) {
        e.blood_free(outPtr, outCap);
        outPtr = 0;
        outCap = (-n) + 64;
        outPtr = e.blood_alloc(outCap, 16) >>> 0;
        if (!outPtr) throw new Error("blood_alloc retry returned 0");
        n = e.acp_check_jail(inPtr, payload.length, outPtr, outCap);
      }
      const raw = n > 0 ? dec.decode(new Uint8Array(e.memory.buffer, outPtr, n)).trim() : "";
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed?.allowed) {
        jailResultEl.textContent = `ALLOWED -> ${parsed.resolved}`;
        jailResultEl.style.color = "var(--ok)";
      } else {
        jailResultEl.textContent = `BLOCKED (${parsed?.code ?? "err"}): ${parsed?.reason ?? "rejected"}`;
        jailResultEl.style.color = "var(--accent)";
      }
    } catch (err) {
      instantiateWasm();
      jailResultEl.textContent = `Error: ${err.message}`;
    } finally {
      if (e === wasmInstance.exports) {
        if (inPtr) e.blood_free(inPtr, payload.length || 1);
        if (outPtr) e.blood_free(outPtr, outCap);
      }
    }
  });
}

inputEl.addEventListener("input", updateByteCount);
inputEl.value = PRESETS.initialize;
updateByteCount();
loadWasm();
