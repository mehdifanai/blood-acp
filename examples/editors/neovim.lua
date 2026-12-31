-- Neovim ACP v1 stdio adapter snippet for blood-acp
-- Build the native binary first:
--   blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood
return {
  name = "blood-acp",
  transport = "stdio",
  command = { "/absolute/path/to/blood-acp/echo_agent" },
  protocol_version = 1,
}
