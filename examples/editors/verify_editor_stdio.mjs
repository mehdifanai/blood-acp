#!/usr/bin/env node
/**
 * End-to-end editor ACP v1 stdio lifecycle + config smoke test:
 * 1. Validates the committed Zed (`zed.settings.json`) and Neovim (`neovim.lua`) configs.
 * 2. Simulates an ACP v1 editor client talking to `examples/echo_agent.blood` over live OS stdio pipes:
 *    - initialize (string ID, protocolVersion: 1, clientCapabilities.fs & terminal)
 *    - session/new (cwd, mcpServers)
 *    - session/prompt (text ContentBlock -> streaming session/update + end_turn)
 *    - session/prompt (resource_link ContentBlock -> streaming session/update + end_turn)
 *    - session/cancel notification (must emit zero frames)
 *    - Clean stdin EOF -> exit code 0
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ext = process.platform === "win32" ? ".exe" : "";
const root = path.resolve(import.meta.dirname, "..", "..");

let binPath = path.join(root, "bench", `echo_agent_blood${ext}`);
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--bin" && process.argv[i + 1]) {
    binPath = path.resolve(process.argv[++i]);
  }
}

// Validate committed editor config files
const zedCfg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "zed.settings.json"), "utf8"));
const zedOk = Boolean(
  zedCfg?.agent_servers?.["blood-acp"] &&
  typeof zedCfg.agent_servers["blood-acp"].command === "string" &&
  Array.isArray(zedCfg.agent_servers["blood-acp"].args)
);
const nvimSrc = fs.readFileSync(path.join(import.meta.dirname, "neovim.lua"), "utf8");
const nvimOk =
  nvimSrc.includes('require("codecompanion.adapters.acp.helpers")') &&
  nvimSrc.includes('type = "acp"') &&
  nvimSrc.includes("commands = {") &&
  nvimSrc.includes("default = {") &&
  nvimSrc.includes("parameters = {") &&
  nvimSrc.includes("handlers = {") &&
  nvimSrc.includes("form_messages = helpers.form_messages") &&
  nvimSrc.includes("build_messages = helpers.build_messages");

const child = spawn(binPath, [], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
child.stdin.on("error", () => {});

let stdout = "";
let stderr = "";
child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });

const timer = setTimeout(() => {
  child.kill();
  console.error(`Timed out waiting for ${binPath}; stderr=${stderr}`);
  process.exit(1);
}, 10000);

const sessionFrames = [
  {
    jsonrpc: "2.0",
    id: "zed-init-1",
    method: "initialize",
    params: {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: false }, terminal: true },
      clientInfo: { name: "zed-editor-smoke", version: "0.200.0" },
    },
  },
  {
    jsonrpc: "2.0",
    id: "zed-new-2",
    method: "session/new",
    params: { cwd: "/workspace/project", mcpServers: [] },
  },
  {
    jsonrpc: "2.0",
    id: "zed-prompt-3",
    method: "session/prompt",
    params: {
      sessionId: "sess_blood_01",
      prompt: [{ type: "text", text: "summarize lib.blood" }],
    },
  },
  {
    jsonrpc: "2.0",
    id: "zed-res-4",
    method: "session/prompt",
    params: {
      sessionId: "sess_blood_01",
      prompt: [{ type: "resource_link", uri: "file:///workspace/project/lib.blood", name: "lib.blood" }],
    },
  },
  {
    jsonrpc: "2.0",
    method: "session/cancel",
    params: { sessionId: "sess_blood_01" },
  },
];

for (const frame of sessionFrames) {
  child.stdin.write(JSON.stringify(frame) + "\n");
}
child.stdin.end();

const code = await new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("close", resolve);
});
clearTimeout(timer);

if (code !== 0) {
  throw new Error(`Editor smoke exited with code ${code}; stderr=${stderr}`);
}

const replies = stdout
  .split(/\r?\n/)
  .filter((l) => l.trim().length > 0)
  .map((l) => JSON.parse(l));

const byId = (id) => replies.find((r) => r.id === id);
const init = byId("zed-init-1");
const sess = byId("zed-new-2");
const p1 = byId("zed-prompt-3");
const p2 = byId("zed-res-4");
const updates = replies.filter((r) => r.method === "session/update");

const checks = [
  ["zed_config_schema", zedOk],
  ["neovim_codecompanion_adapter", nvimOk],
  ["init_protocol", init?.result?.protocolVersion === 1 && init?.result?.agentCapabilities?.loadSession === false],
  ["session_new", sess?.result?.sessionId === "sess_blood_01"],
  ["prompt_text_turn", p1?.result?.stopReason === "end_turn"],
  ["prompt_res_link_turn", p2?.result?.stopReason === "end_turn"],
  ["streamed_updates_count", updates.length === 2],
  ["text_update_payload", updates[0]?.params?.update?.content?.text === "echo(blood-acp): summarize lib.blood"],
  ["res_link_update_payload", updates[1]?.params?.update?.content?.text === "echo(blood-acp): [resource_link] file:///workspace/project/lib.blood"],
  ["cancel_silent_total_frames", replies.length === 6],
];

const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
if (failed.length > 0) {
  console.error(`[FAIL] editor stdio lifecycle failed: ${failed.join(", ")}`);
  console.error(JSON.stringify(replies, null, 2));
  process.exit(1);
}

console.log(`[PASS] editor stdio lifecycle + configs: ${checks.length}/${checks.length} checks (${replies.length} frames, ${binPath})`);
