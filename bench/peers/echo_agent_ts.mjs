import { Readable, Writable } from "node:stream";
import { agent, methods, ndJsonStream } from "@agentclientprotocol/sdk";

const app = agent({ name: "ts-acp-echo" })
  .onRequest(methods.agent.initialize, async () => ({
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: false,
      promptCapabilities: { image: false, embeddedContext: false },
    },
    agentInfo: { name: "ts-acp-echo", version: "2.16.1" },
  }))
  .onRequest(methods.agent.session.new, async () => ({
    sessionId: "sess_ts_01",
  }))
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const first = params.prompt?.find((b) => b.type === "text");
    const text = first ? first.text : "";
    await client.notify(methods.client.session.update, {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `echo(ts-sdk): ${text}` },
      },
    });
    return { stopReason: "end_turn" };
  })
  .onNotification(methods.agent.session.cancel, async () => {});

const stream = ndJsonStream(
  Writable.toWeb(process.stdout),
  Readable.toWeb(process.stdin)
);

await app.connect(stream);
