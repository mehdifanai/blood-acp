-- CodeCompanion.nvim custom ACP v1 stdio adapter for `blood-acp`
-- Build the binary first:
--   blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood
-- Replace "/path/to/echo_agent" with the absolute path to your built binary.

require("codecompanion").setup({
  adapters = {
    acp = {
      blood_acp = function()
        return {
          name = "blood_acp",
          formatted_name = "Blood ACP",
          type = "acp",
          roles = {
            llm = "assistant",
            user = "user",
          },
          commands = {
            default = { "/path/to/echo_agent" },
          },
          defaults = {
            mcpServers = {},
            timeout = 20000,
          },
          parameters = {
            protocolVersion = 1,
            clientCapabilities = {
              fs = {
                readTextFile = true,
                writeTextFile = false,
              },
            },
            clientInfo = {
              name = "CodeCompanion.nvim",
              version = "1.0.0",
            },
          },
          handlers = {
            setup = function(_self)
              return true
            end,
          },
        }
      end,
    },
  },
  strategies = {
    chat = {
      adapter = "blood_acp",
    },
  },
})
