// Kino Desktop's loopback MCP endpoint speaks Streamable HTTP. Avoid inheriting
// browser credentials or sending project paths to a configurable remote host.
const endpoint = "http://127.0.0.1:45680/mcp";
type Json = Record<string, unknown>;
type Reply = { id: number; result?: unknown; error?: { message: string } };

async function responseFor(response: Response, id: number): Promise<Reply> {
  if (!response.headers.get("content-type")?.includes("text/event-stream"))
    return (await response.json()) as Reply;
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const msg = JSON.parse(line.slice(5)) as Reply;
        if (msg.id === id) return msg;
      }
    }
  } finally {
    await reader.cancel();
  }
  throw Error("Kino closed the connection before returning a result.");
}
export type KinoCall = (name: string, args: Json) => Promise<unknown>;
export async function connectKino(): Promise<KinoCall> {
  const headers = new Headers({
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  });
  let seq = 0;
  async function rpc(method: string, params: Json, notify = false) {
    const id = notify ? undefined : ++seq;
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(method === "initialize" ? 5000 : 120000),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }).catch(() => {
      throw Error(
        "Could not reach Kino Desktop. Open Kino and enable its MCP connection, then retry.",
      );
    });
    if (!response.ok) throw Error("Kino returned HTTP " + response.status + ".");
    const session = response.headers.get("mcp-session-id");
    if (session) headers.set("mcp-session-id", session);
    if (!id) {
      await response.body?.cancel();
      return;
    }
    const reply = await responseFor(response, id);
    if (reply.id !== id || reply.error)
      throw Error(reply.error?.message ?? "Unexpected Kino reply.");
    return reply.result;
  }
  const init = (await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "aivis-studio", version: "1" },
  })) as { serverInfo: { name: string }; protocolVersion: string };
  if (init?.serverInfo?.name !== "kino")
    throw Error("Kino Desktop did not answer the local connection.");
  headers.set("mcp-protocol-version", init.protocolVersion);
  await rpc("notifications/initialized", {}, true);
  const call: KinoCall = async (name, args) => {
    const data = (await rpc("tools/call", { name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ type: string; text?: string }>;
    };
    const text = data.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    if (data.isError) throw Error(`Kino ${name} failed. ${text.slice(0, 450)}`);
    return JSON.parse(text);
  };
  await call("getKinoInstructions", {});
  return call;
}
