import asyncio
import acp
from acp.schema import AgentMessageChunk, Implementation, TextContentBlock


class EchoAgent(acp.Agent):
    def __init__(self) -> None:
        self._conn = None

    def on_connect(self, conn: acp.Client) -> None:
        self._conn = conn

    async def initialize(self, protocol_version, client_capabilities=None, client_info=None, **kwargs):
        return acp.InitializeResponse(
            protocol_version=1,
            agent_info=Implementation(name="py-acp-echo", version="1.2.0"),
        )

    async def new_session(self, cwd, mcp_servers=None, **kwargs):
        return acp.NewSessionResponse(session_id="sess_py_01")

    async def prompt(self, prompt, session_id, **kwargs):
        first_text = ""
        for blk in prompt or []:
            text_val = getattr(blk, "text", None)
            if text_val is not None:
                first_text = text_val
                break
        if self._conn is not None:
            await self._conn.session_update(
                session_id=session_id,
                update=AgentMessageChunk(
                    session_update="agent_message_chunk",
                    content=TextContentBlock(type="text", text=f"echo(py-sdk): {first_text}"),
                ),
            )
        return acp.PromptResponse(stop_reason="end_turn")

    async def cancel(self, session_id, **kwargs):
        return None


if __name__ == "__main__":
    asyncio.run(acp.run_agent(EchoAgent()))
