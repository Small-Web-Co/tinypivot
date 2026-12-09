import { EXTENSION_HEADER } from './agent-bridge.js'

/**
 * Generates TinyPivot's OpenCode plugin (`~/.config/opencode/plugins/tinypivot.js`), installed by
 * `tinypivot-mcp init`. It connects the OpenCode session that uses TinyPivot to TinyPivot Studio:
 * a message the user sends from the Studio becomes a prompt in that session right away, and the
 * agent's answer goes back to the Studio. It does what the pi extension's Studio bridge does,
 * through OpenCode's plugin hooks and SDK client.
 *
 * Plain JavaScript with no imports, so OpenCode can load the file as it is.
 */
export function buildOpenCodePluginSource(): string {
  return `${EXTENSION_HEADER} — do not edit by hand.
// Connects this OpenCode session to TinyPivot Studio: messages sent from the Studio arrive here
// as prompts, and the agent's answer goes back to the Studio.

// The Studio link TinyPivot puts in its replies ("Studio: …" or a card's "Live: …").
const STUDIO_LINK = /(?:Studio|Live): (http:[/][/]127[.]0[.]0[.]1:[0-9]+)(?:[/]s[/]([\\w-]+))?/;
const STUDIO_HEADERS = { "Content-Type": "application/json", "x-tinypivot": "1" };

// OpenCode treats every exported function as a plugin, so only the plugin is exported.

/** The text of the newest non-empty assistant message, from \`client.session.messages\`. */
function lastAssistantText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.info?.role !== "assistant") continue;
    const text = (message.parts ?? [])
      .filter(part => part?.type === "text" && !part.synthetic && !part.ignored)
      .map(part => part.text ?? "")
      .join("\\n")
      .trim();
    if (text) return text;
  }
  return "";
}

/** The newest user message text for terminal-initiated Q&A turns. */
function lastUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.info?.role !== "user") continue;
    const text = (message.parts ?? [])
      .filter(part => part?.type === "text" && !part.synthetic && !part.ignored)
      .map(part => part.text ?? "")
      .join("\\n")
      .trim();
    if (text.startsWith("Message from the user in TinyPivot Studio:")) return "";
    if (text) return text.slice(0, 300);
  }
  return "";
}

/** The newest assistant message's model ID, from \`client.session.messages\`. */
function lastAssistantModel(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const info = messages[i]?.info;
    if (info?.role !== "assistant") continue;
    const model = info.modelID || info.model;
    if (typeof model === "string" && model.trim()) return model.trim();
  }
  return "";
}

/** A tool's reply text: MCP tools hand over \`{ content: [{ type: "text", text }] }\`, built-in tools \`{ output }\`. */
function toolText(output) {
  if (typeof output?.output === "string") return output.output;
  if (!Array.isArray(output?.content)) return "";
  return output.content.map(part => (part?.type === "text" ? part.text ?? "" : "")).join("\\n");
}

/** Upstream tool calls in the latest turn so Studio can display data-source & filtering provenance. */
function extractTurnToolCalls(messages) {
  if (!Array.isArray(messages)) return [];
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.info?.role === "user") {
      start = i;
      break;
    }
  }
  const calls = [];
  for (let i = start; i < messages.length; i++) {
    for (const part of messages[i]?.parts ?? []) {
      if (part?.type !== "tool" || typeof part.tool !== "string") continue;
      if (part.tool.toLowerCase().includes("tinypivot")) continue;
      const state = part.state ?? {};
      calls.push({
        id: part.id,
        name: part.tool,
        input: state.input,
        output: typeof state.output === "string" ? state.output.slice(0, 3000) : undefined,
        isError: state.status === "error",
      });
    }
  }
  return calls.slice(-25);
}

export const TinyPivotStudio = async ({ client }) => {
  /** Isolated Studio bridge state per OpenCode sessionID so concurrent chats never bleed. */
  const bridges = new Map();

  function detach(sessionID) {
    const bridge = bridges.get(sessionID);
    if (!bridge) return;
    bridge.stream?.abort();
    bridges.delete(sessionID);
  }

  async function post(sessionID, bridge, route, body) {
    if (!bridge.studioUrl) return;
    try {
      const payload = bridge.studioSessionId ? { ...body, sessionId: bridge.studioSessionId } : body;
      const res = await fetch(bridge.studioUrl + route, {
        method: "POST",
        headers: STUDIO_HEADERS,
        body: JSON.stringify(payload),
      });
      if (res.status === 409 && bridges.get(sessionID) === bridge) detach(sessionID);
    } catch {}
  }

  async function syncModel(sessionID, bridge, messages) {
    const model = lastAssistantModel(messages);
    if (!model || !bridge.studioUrl) return;
    const key = bridge.studioUrl + "|" + (bridge.studioSessionId ?? "") + "|" + model;
    if (key === bridge.lastSyncedModel) return;
    bridge.lastSyncedModel = key;
    await post(sessionID, bridge, "/api/model", { model, source: "session" });
  }

  async function deliver(sessionID, bridge, text) {
    if (!sessionID) return;
    bridge.fromStudio = true;
    try {
      await client.session.promptAsync({ path: { id: sessionID }, body: { parts: [{ type: "text", text }] } });
    } catch (error) {
      bridge.fromStudio = false;
      console.error("[tinypivot] Could not send the Studio message to OpenCode:", error);
    }
  }

  function handleFrame(sessionID, bridge, frame) {
    if (!frame.startsWith("event: message")) return;
    const data = frame.split("\\n").find(line => line.startsWith("data: "));
    if (!data) return;
    const message = JSON.parse(data.slice(6));
    if (typeof message?.text === "string") void deliver(sessionID, bridge, message.text);
  }

  async function listen(sessionID, bridge, signal) {
    let delay = 1000;
    const qs = bridge.studioSessionId ? "&sessionId=" + encodeURIComponent(bridge.studioSessionId) : "";
    while (!signal.aborted) {
      try {
        const res = await fetch(bridge.studioUrl + "/api/studio/agent-stream?agent=opencode" + qs, { headers: STUDIO_HEADERS, signal });
        if (res.status === 409) {
          if (bridges.get(sessionID) === bridge) detach(sessionID);
          return;
        }
        if (!res.ok || !res.body) throw new Error("Studio stream " + res.status);
        delay = 1000;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let end = buffer.indexOf("\\n\\n");
          while (end >= 0) {
            handleFrame(sessionID, bridge, buffer.slice(0, end));
            buffer = buffer.slice(end + 2);
            end = buffer.indexOf("\\n\\n");
          }
        }
      } catch {
        // The Studio restarted or closed; try again after a pause.
      }
      if (signal.aborted) return;
      await new Promise(resolve => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 30000);
    }
  }

  /** Starts listening to the Studio named in a TinyPivot tool reply for this specific OpenCode session. */
  function noticeToolText(sessionID, text) {
    if (!sessionID) return;
    const match = STUDIO_LINK.exec(text);
    const url = match?.[1];
    const studioSessionId = match?.[2];
    if (!url) return;
    const existing = bridges.get(sessionID);
    if (existing && existing.studioUrl === url && existing.studioSessionId === studioSessionId) return;
    existing?.stream?.abort();
    const stream = new AbortController();
    const bridge = {
      studioUrl: url,
      studioSessionId,
      stream,
      fromStudio: false,
      lastRelayedReply: "",
      lastSyncedModel: "",
    };
    bridges.set(sessionID, bridge);
    void listen(sessionID, bridge, stream.signal);
  }

  async function sendAnswer(sessionID, bridge) {
    const wasFromStudio = bridge.fromStudio;
    bridge.fromStudio = false;
    if (!bridge.studioUrl || !sessionID) return;
    try {
      const res = await client.session.messages({ path: { id: sessionID } });
      await syncModel(sessionID, bridge, res?.data);
      const text = lastAssistantText(res?.data);
      if (!text) return;
      const relayKey = bridge.studioUrl + "|" + (bridge.studioSessionId ?? "") + "|" + text;
      if (!wasFromStudio && relayKey === bridge.lastRelayedReply) return;
      bridge.lastRelayedReply = relayKey;
      const ask = wasFromStudio ? "" : lastUserText(res?.data);
      const toolCalls = extractTurnToolCalls(res?.data);
      const payload = {
        text,
        ...(ask ? { ask } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      };
      await post(sessionID, bridge, "/api/studio/reply", payload);
    } catch (error) {
      console.error("[tinypivot] Could not read OpenCode's answer for the Studio:", error);
    }
  }

  async function syncTurnTrace(sessionID, bridge) {
    if (!bridge?.studioUrl || !sessionID) return;
    try {
      const res = await client.session.messages({ path: { id: sessionID } });
      const toolCalls = extractTurnToolCalls(res?.data);
      if (toolCalls.length > 0) {
        await post(sessionID, bridge, "/api/studio/agent-trace", { toolCalls });
      }
    } catch {}
  }

  return {
    "tool.execute.after": async (input, output) => {
      if (!String(input?.tool ?? "").toLowerCase().includes("tinypivot")) return;
      noticeToolText(input.sessionID, toolText(output));
      const bridge = bridges.get(input.sessionID);
      if (bridge) void syncTurnTrace(input.sessionID, bridge);
    },
    event: async ({ event }) => {
      const eventSessionId = event?.properties?.sessionID ?? event?.properties?.info?.id;
      if (!eventSessionId) return;
      if (event.type === "session.deleted") {
        detach(eventSessionId);
        return;
      }
      const bridge = bridges.get(eventSessionId);
      if (!bridge) return;
      // Tells the Studio whether OpenCode is working, so it can show progress.
      if (event.type === "session.status") await post(eventSessionId, bridge, "/api/studio/agent-status", { busy: event.properties.status?.type === "busy" });
      if (event.type === "session.idle") {
        await post(eventSessionId, bridge, "/api/studio/agent-status", { busy: false });
        await sendAnswer(eventSessionId, bridge);
      }
    },
  };
};
`
}
