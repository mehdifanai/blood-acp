# Editor Stdio Integration Examples (`blood-acp v0.4.0`)

Drop-in ACP v1 stdio configurations for connecting `blood-acp`'s compiled native agent binary (`examples/echo_agent.blood`) to editors and terminal clients.

## 1. Build the Native Binary

```sh
blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood
```

Verify the full editor stdio handshake locally before wiring your editor:

```sh
node examples/editors/verify_editor_stdio.mjs --bin ./echo_agent
```

## 2. Editor Configurations

| Editor / Client | Example File | Notes |
|---|---|---|
| **Zed** | [`zed.settings.json`](zed.settings.json) | Paste into Zed `settings.json` (`zed: open settings file`) under `agent_servers`; replace `/absolute/path/to/blood-acp/echo_agent` with your built binary path. |
| **Neovim** | [`neovim.lua`](neovim.lua) | Generic ACP v1 stdio adapter descriptor (`transport = "stdio"`, `protocol_version = 1`) for Neovim ACP plugins. |
| **OpenCode** | [`opencode.json`](opencode.json) | Custom ACP v1 stdio agent entry pointing directly at the compiled native binary. |

> **Scope note:** `examples/echo_agent.blood` is a stateless reference echo agent (`agentCapabilities.loadSession: false`, `authMethods: []`) designed for protocol testing, editor wiring verification, and benchmarking. Replace the echo handler with your LLM/tool runtime while keeping `blood-acp`'s compile-time `FsReadCap`, `FsWriteCap`, and `TerminalCap` effect boundaries.
