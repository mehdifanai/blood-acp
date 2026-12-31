-- CodeCompanion.nvim custom ACP v1 stdio adapter for `blood-acp`
-- Build the binary first:
--   blood build --release --opt 3 --lto full -o echo_agent examples/echo_agent.blood
-- Replace "/absolute/path/to/blood-acp/echo_agent" with your built binary path.

local helpers = require("codecompanion.adapters.acp.helpers")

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
            default = { "/absolute/path/to/blood-acp/echo_agent" },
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
            -- Works on both CodeCompanion main (`handlers.request.build_messages`)
            -- and v17.20+/v18.x (`handlers.form_messages`).
            form_messages = helpers.form_messages,
            request = helpers.build_messages and {
              build_messages = helpers.build_messages,
            } or nil,
          },
        }
      end,
    },
  },
  interactions = {
    chat = {
      adapter = "blood_acp",
    },
  },
})
