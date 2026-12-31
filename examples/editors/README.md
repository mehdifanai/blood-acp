# Editor & Client Integration (`blood-acp` over ACP v1 stdio)

`examples/echo_agent.blood` compiles to a standalone native binary (`~208.5 KiB` on Windows x64, `~213 KiB` on macOS arm64) that speaks standard ACP v1 NDJSON over `stdin`/`stdout`.

## 1. Build the Native Binary

```sh
blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood
```

## 2. Verify Live Editor Stdio Lifecycle + Config Files

Run the included end-to-end smoke script (validates both editor config files and executes `initialize` -> `session/new` -> `session/prompt` (`text` + `resource_link`) -> `session/cancel` -> clean EOF over live OS pipes):

```sh
node examples/editors/verify_editor_stdio.mjs --bin ./echo_agent
```

## 3. Ready-to-Use Editor Configs

| Editor / Client | Config File | Notes |
|---|---|---|
| **Zed** | [`zed.settings.json`](zed.settings.json) | Drop under `agent_servers` in Zed `settings.json`; replace `/absolute/path/to/blood-acp/echo_agent` with your binary path |
| **Neovim (`codecompanion.nvim`)** | [`neovim.lua`](neovim.lua) | Custom `type = "acp"` adapter using `adapters.acp.blood_acp`, `commands.default`, `parameters`, and `codecompanion.adapters.acp.helpers` (`form_messages` / `build_messages`) |

> [!NOTE]
> The bundled `echo_agent` advertises `loadSession: false` and `authMethods: []` and echoes incoming `text` and `resource_link` prompt blocks as streaming `session/update` (`agent_message_chunk`) notifications before returning `stopReason: "end_turn"`. Swap in your own Blood handler using `service Transport` and compile-time `FsReadCap` / `FsWriteCap` / `TerminalCap` capability layers to build a production agent.
