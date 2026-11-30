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
const STUDIO_LINK = /(?:Studio|Live): (http:[/][/]127[.]0[.]0[.]1:[0-9]+)/;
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

export const TinyPivotStudio = async ({ client }) => {
  let studioUrl;
  let stream;
  /** The OpenCode session that called TinyPivot last: Studio messages go there. */
  let sessionID;
  /** True when the current turn started from a Studio chat message. */
  let fromStudio = false;
  let lastRelayedReply = "";
  let lastSyncedModel = "";

  function post(route, body) {
    if (!studioUrl) return Promise.resolve();
    return fetch(studioUrl + route, { method: "POST", headers: STUDIO_HEADERS, body: JSON.stringify(body) }).catch(() => {});
  }

  async function syncModel(messages) {
    const model = lastAssistantModel(messages);
    if (!model || !studioUrl) return;
    const key = studioUrl + "|" + model;
    if (key === lastSyncedModel) return;
    lastSyncedModel = key;
    await post("/api/model", { model, source: "session" });
  }

  async function deliver(text) {
    if (!sessionID) return;
    fromStudio = true;
    try {
      await client.session.promptAsync({ path: { id: sessionID }, body: { parts: [{ type: "text", text }] } });
    } catch (error) {
      fromStudio = false;
      console.error("[tinypivot] Could not send the Studio message to OpenCode:", error);
    }
  }

  function handleFrame(frame) {
    if (!frame.startsWith("event: message")) return;
    const data = frame.split("\\n").find(line => line.startsWith("data: "));
    if (!data) return;
    const message = JSON.parse(data.slice(6));
    if (typeof message?.text === "string") void deliver(message.text);
  }

  async function listen(url, signal) {
    let delay = 1000;
    while (!signal.aborted) {
      try {
        const res = await fetch(url + "/api/studio/agent-stream?agent=opencode", { headers: STUDIO_HEADERS, signal });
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
            handleFrame(buffer.slice(0, end));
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

  /** Starts listening to the Studio named in a TinyPivot tool reply. */
  function noticeToolText(text) {
    const url = STUDIO_LINK.exec(text)?.[1];
    if (!url || url === studioUrl) return;
    stream?.abort();
    studioUrl = url;
    stream = new AbortController();
    void listen(url, stream.signal);
  }

  async function sendAnswer() {
    const wasFromStudio = fromStudio;
    fromStudio = false;
    if (!studioUrl || !sessionID) return;
    try {
      const res = await client.session.messages({ path: { id: sessionID } });
      await syncModel(res?.data);
      const text = lastAssistantText(res?.data);
      if (!text) return;
      const relayKey = studioUrl + "|" + text;
      if (!wasFromStudio && relayKey === lastRelayedReply) return;
      lastRelayedReply = relayKey;
      const ask = wasFromStudio ? "" : lastUserText(res?.data);
      await post("/api/studio/reply", ask ? { text, ask } : { text });
    } catch (error) {
      console.error("[tinypivot] Could not read OpenCode's answer for the Studio:", error);
    }
  }

  return {
    "tool.execute.after": async (input, output) => {
      if (!String(input?.tool ?? "").toLowerCase().includes("tinypivot")) return;
      sessionID = input.sessionID;
      noticeToolText(toolText(output));
    },
    event: async ({ event }) => {
      if (!sessionID || event?.properties?.sessionID !== sessionID) return;
      // Tells the Studio whether OpenCode is working, so it can show progress.
      if (event.type === "session.status") await post("/api/studio/agent-status", { busy: event.properties.status?.type === "busy" });
      if (event.type === "session.idle") {
        await post("/api/studio/agent-status", { busy: false });
        await sendAnswer();
      }
    },
  };
};
`
}
