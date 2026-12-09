import { CHART_THEME_IDS, TERMINAL_PALETTES } from '@smallwebco/tinypivot-core'
import { EXTENSION_HEADER } from './agent-bridge.js'

/**
 * pi hides MCP tools behind codemode unless told otherwise, so its model only sees a one-line
 * summary of each server. TinyPivot's data tools are declared directly, with a summary that says
 * when to use them, so tables of figures go through TinyPivot without the user asking.
 */
export const PI_ENTRY_EXTRAS = {
  description: 'Show any table of figures, ranking, breakdown, trend, map, chart or pivot to the user. ALWAYS default to 1 self-contained CTE against the live warehouse (query_snowflake / query(warehouse=...)) with db.schema.table names when a warehouse is connected; never drop to local files unless analyzing a local file.',
  toolExposure: {
    open_tinypivot: 'direct',
    load_file: 'direct',
    load_data: 'direct',
    query: 'direct',
    profile: 'direct',
    analyze: 'direct',
    list_datasets: 'direct',
    history: 'direct',
    connect_warehouse: 'direct',
    query_snowflake: 'direct',
    query_bigquery: 'direct',
    query_databricks: 'direct',
    query_postgres: 'direct',
    query_clickhouse: 'direct',
    query_mysql: 'direct',
    configure_chart: 'direct',
    configure_pivot: 'direct',
  },
} as const

export interface PiExtensionOptions {
  /**
   * Built into the npm package as a pi package (`pi install npm:@smallwebco/tinypivot-mcp`), at
   * dist/pi/tinypivot.ts. It then starts the server from the package itself, and does nothing when
   * `init` has installed its own copy in ~/.pi/agent/extensions, which also configures the server.
   */
  packaged?: boolean
}

/** Lines that run first in the packaged extension's entry function. */
function packagedPreamble(): string {
  return `
  // Installed as a pi package. A copy written by \`tinypivot-mcp init\` takes over when present.
  if (fs.existsSync(path.join(os.homedir(), ".pi", "agent", "extensions", "tinypivot.ts"))) return;
  if (typeof pi.registerMcpServer === "function") {
    pi.registerMcpServer("tinypivot", {
      command: "node",
      args: [fileURLToPath(new URL("../cli.js", import.meta.url))],
      ...${JSON.stringify(PI_ENTRY_EXTRAS)},
    });
  }
`
}

/**
 * Generates a self-contained pi coding-agent extension (`~/.pi/agent/extensions/tinypivot.ts`)
 * installed automatically by `tinypivot-mcp init`.
 *
 * Capabilities:
 * - Intercepts TinyPivot MCP tool outputs (including nested codemode calls) on `tool_execution_end`
 *   and renders framed charts & pivot tables directly in pi's TUI in full 24-bit ANSI truecolor
 *   using TinyPivot's unified theme palettes (zero extra LLM context tokens).
 * - Connects pi to TinyPivot Studio: Studio messages start a turn here, and the agent's answer
 *   goes back to the Studio.
 * - Registers `/tinypivot-theme [theme-id]` inside pi for instant interactive theme switching
 *   persisted to `~/.config/tinypivot/preferences.json` and synced to the live Studio.
 */
export function buildPiExtensionSource({ packaged = false }: PiExtensionOptions = {}): string {
  const palettesJson = JSON.stringify(TERMINAL_PALETTES, null, 2)
  const themeOrderJson = JSON.stringify(CHART_THEME_IDS)

  return `${EXTENSION_HEADER} — do not edit by hand.
// Renders TinyPivot charts & pivot tables in full 24-bit truecolor inside pi
// and adds the /tinypivot-theme slash command.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";${packaged ? '\nimport { fileURLToPath } from "node:url";' : ''}

type RGB = [number, number, number];
interface Palette {
  label: string;
  accent: RGB;
  accent2: RGB;
  series: RGB[];
  muted: RGB;
  border: RGB;
  text: RGB;
}

const THEME_ORDER: string[] = ${themeOrderJson};
const PALETTES: Record<string, Palette> = ${palettesJson};

const RESET = "\\x1b[0m";
const BOLD = "\\x1b[1m";
const fg = (rgb: RGB, s: string) => \`\\x1b[38;2;\${rgb[0]};\${rgb[1]};\${rgb[2]}m\${s}\${RESET}\`;
const fgBold = (rgb: RGB, s: string) => \`\${BOLD}\\x1b[38;2;\${rgb[0]};\${rgb[1]};\${rgb[2]}m\${s}\${RESET}\`;

function getConfigDir(): string {
  return path.join(process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config"), "tinypivot");
}

function getPreferencesPath(): string {
  return path.join(getConfigDir(), "preferences.json");
}

function getCompanionSessionPath(): string {
  return path.join(getConfigDir(), "companion.json");
}

function readActiveThemeId(): string {
  const envTheme = process.env.TINYPIVOT_THEME?.trim().toLowerCase();
  if (envTheme && envTheme in PALETTES) return envTheme;
  try {
    const raw = fs.readFileSync(getPreferencesPath(), "utf8");
    const parsed = JSON.parse(raw) as { visualTheme?: string };
    const saved = parsed.visualTheme?.trim().toLowerCase();
    if (saved && saved in PALETTES) return saved;
  } catch {
    // Default to code
  }
  return "code";
}

function saveThemePreference(themeId: string): void {
  const prefPath = getPreferencesPath();
  fs.mkdirSync(path.dirname(prefPath), { recursive: true });
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(fs.readFileSync(prefPath, "utf8")) as Record<string, unknown>;
  } catch {}
  fs.writeFileSync(prefPath, \`\${JSON.stringify({ ...existing, visualTheme: themeId }, null, 2)}\\n\`, "utf8");
}

async function syncCompanionTheme(themeId: string): Promise<void> {
  try {
    const raw = fs.readFileSync(getCompanionSessionPath(), "utf8");
    const parsed = JSON.parse(raw) as { url?: string };
    if (!parsed.url) return;
    await fetch(\`\${parsed.url}/api/theme\`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-tinypivot": "1" },
      body: JSON.stringify({ theme: themeId }),
    });
  } catch {
    // Companion server may not be running
  }
}

function extractTinyPivotCards(text: string): string[] {
  const cards: string[] = [];
  const fenceRe = /\`\`\`text\\n([\\s\\S]*?)\\n\`\`\`/g;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(text)) !== null) {
    const body = m[1].trim();
    if (body.startsWith("╭─") && body.includes("╰")) {
      cards.push(body);
    }
  }
  return cards;
}

function colorizeSegments(text: string, pal: Palette): string {
  // Colorize stacked bar glyphs █▓▒░ with distinct series colors, or sub-blocks/Braille/sparklines with accent
  return text.replace(/([█▓▒░]+)|([▏▎▍▌▋▊▉]+)|([\\u2800-\\u28ff]+)|([▁▂▃▄▅▆▇█]+)/g, (match, stacked, sub, braille, spark) => {
    if (stacked) {
      let out = "";
      for (const ch of stacked) {
        const idx = ch === "█" ? 0 : ch === "▓" ? 1 : ch === "▒" ? 2 : 3;
        out += fg(pal.series[idx % pal.series.length], ch);
      }
      return out;
    }
    if (sub) return fg(pal.accent, sub);
    if (braille) return fg(pal.accent, braille);
    if (spark) return fg(pal.accent, spark);
    return match;
  });
}

// Makes the Studio address in a card clickable, as an OSC 8 terminal hyperlink.
const CARD_LINK = /http:[/][/]127[.]0[.]0[.]1:[0-9]+/;
function hyperlink(text: string): string {
  return text.replace(CARD_LINK, url => "\\x1b]8;;" + url + "\\x1b\\\\" + url + "\\x1b]8;;\\x1b\\\\");
}

function colorizeCardLine(line: string, pal: Palette): string {
  if (line.startsWith("╭─")) {
    const withBadge = line.replace(/^(╭─ )(.+?)( ─+ )(.+?)( ─╮)$/, (_m, a, b, c, d, e) =>
      \`\${fg(pal.border, a)}\${fgBold(pal.text, b)}\${fg(pal.border, c)}\${fg(pal.accent, d)}\${fg(pal.border, e)}\`,
    );
    if (withBadge !== line) return withBadge;
    return line.replace(/^(╭─ )(.+?)( ─+╮)$/, (_m, a, b, c) =>
      \`\${fg(pal.border, a)}\${fgBold(pal.text, b)}\${fg(pal.border, c)}\`,
    );
  }
  if (line.startsWith("├─") || line.startsWith("╰")) {
    return line.replace(/([╭╮╰╯├┤┬┴┼─]+)|([^╭╮╰╯├┤┬┴┼─]+)/g, (m, border, label) => {
      if (border) return fg(pal.border, border);
      return fg(pal.muted, label);
    });
  }
  if (line.length < 2 || !line.startsWith("│") || !line.endsWith("│")) {
    if (line.startsWith("│")) {
      return \`\${fg(pal.border, "│")}\${colorizeSegments(line.slice(1), pal)}\`;
    }
    return fg(pal.text, line);
  }

  const inner = line.slice(1, -1);
  const edge = fg(pal.border, "│");

  if (inner.includes("↗ Live:")) {
    return \`\${edge}\${fgBold(pal.accent, hyperlink(inner))}\${edge}\`;
  }
  if (inner.includes("▲ ") && (inner.includes("Peak:") || inner.includes("peak:"))) {
    return \`\${edge}\${fg(pal.muted, inner)}\${edge}\`;
  }
  if (inner.includes("━━ ") || inner.includes("┄┄ ")) {
    const coloredLegend = inner
      .replace(/(━━ [^ ]+(?: \\([^)]+\\))?)/g, m => fg(pal.series[0], m))
      .replace(/(┄┄ [^ ]+(?: \\([^)]+\\))?)/g, m => fg(pal.series[1] ?? pal.accent2, m))
      .replace(/(·· [^ ]+(?: \\([^)]+\\))?)/g, m => fg(pal.series[2] ?? pal.muted, m));
    return \`\${edge}\${coloredLegend}\${edge}\`;
  }
  if (inner.includes("└") && inner.includes("─")) {
    return \`\${edge}\${fg(pal.border, inner)}\${edge}\`;
  }

  // Colorize inner vertical rules, chart bars, Braille plots, and sparklines
  const styledInner = inner
    .split("│")
    .map((part) => {
      if (part.includes("┤")) {
        const i = part.indexOf("┤");
        return \`\${fg(pal.muted, part.slice(0, i))}\${fg(pal.border, "┤")}\${colorizeSegments(part.slice(i + 1), pal)}\`;
      }
      return colorizeSegments(part, pal);
    })
    .join(fg(pal.border, "│"));

  return \`\${edge}\${styledInner}\${edge}\`;
}

function rgbLum([r, g, b]: RGB): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function liftRgb([r, g, b]: RGB, minLum: number): RGB {
  const lum = rgbLum([r, g, b]);
  if (lum >= minLum) return [r, g, b];
  const t = Math.min(0.85, (minLum - lum) / Math.max(0.05, 1 - lum));
  return [Math.round(r + (245 - r) * t), Math.round(g + (245 - g) * t), Math.round(b + (245 - b) * t)];
}

function darkenRgb([r, g, b]: RGB, maxLum: number): RGB {
  const lum = rgbLum([r, g, b]);
  if (lum <= maxLum) return [r, g, b];
  const s = maxLum / Math.max(0.05, lum);
  return [Math.round(r * s), Math.round(g * s), Math.round(b * s)];
}

function isLightTerminalBg(): boolean {
  const explicit = process.env.TINYPIVOT_TERMINAL_BG?.trim().toLowerCase();
  if (explicit === "light") return true;
  if (explicit === "dark") return false;
  const fgbg = process.env.COLORFGBG?.trim();
  if (fgbg) {
    const bg = Number(fgbg.split(";").pop());
    if (Number.isFinite(bg) && (bg === 7 || bg === 15)) return true;
  }
  return false;
}

function adaptPalette(pal: Palette): Palette {
  if (isLightTerminalBg()) {
    return {
      ...pal,
      text: darkenRgb(pal.text, 0.16),
      muted: darkenRgb(pal.muted, 0.42),
      border: darkenRgb(pal.border, 0.62),
      accent: darkenRgb(pal.accent, 0.48),
      accent2: darkenRgb(pal.accent2, 0.48),
      series: pal.series.map(c => darkenRgb(c, 0.54)),
    };
  }
  return {
    ...pal,
    text: liftRgb(pal.text, 0.78),
    muted: liftRgb(pal.muted, 0.48),
    border: liftRgb(pal.border, 0.32),
    accent: liftRgb(pal.accent, 0.42),
    accent2: liftRgb(pal.accent2, 0.42),
    series: pal.series.map(c => liftRgb(c, 0.36)),
  };
}

// eslint-disable-next-line no-control-regex
const ANSI_TOKEN_RE = /\\x1b\\[[0-9;]*m|\\x1b\\]8;;[^\\x1b]*\\x1b\\\\/g;

function visibleLength(line: string): number {
  return line.replace(ANSI_TOKEN_RE, "").length;
}

/** Clip an ANSI/OSC-8 coloured line to fit narrow TTYs (mobile SSH, split panes) without soft-wrapping. */
function clipAnsiLine(line: string, maxCols: number): string {
  if (maxCols <= 1 || visibleLength(line) <= maxCols) return line;
  const target = maxCols - 1;
  let out = "";
  let vis = 0;
  let i = 0;
  let inHyperlink = false;
  let hasAnsi = false;
  while (i < line.length && vis < target) {
    if (line[i] === "\\x1b") {
      ANSI_TOKEN_RE.lastIndex = i;
      const m = ANSI_TOKEN_RE.exec(line);
      if (m && m.index === i) {
        const tok = m[0];
        if (tok.startsWith("\\x1b]8;;")) {
          inHyperlink = tok !== "\\x1b]8;;\\x1b\\\\";
        } else {
          hasAnsi = true;
        }
        out += tok;
        i += tok.length;
        continue;
      }
    }
    const cp = line.codePointAt(i);
    const ch = cp !== undefined ? String.fromCodePoint(cp) : line[i];
    out += ch;
    vis += 1;
    i += ch.length;
  }
  if (inHyperlink) out += "\\x1b]8;;\\x1b\\\\";
  out += "…";
  if (hasAnsi) out += RESET;
  return out;
}

function renderColoredCard(rawCard: string, themeId: string): string[] {
  const pal = adaptPalette(PALETTES[themeId] ?? PALETTES.code);
  return rawCard.split("\\n").map(line => colorizeCardLine(line, pal));
}

function extractResultText(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content
    .map(part => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : ""))
    .join("\\n");
}

function isTinyPivotTool(toolName: string): boolean {
  return toolName.toLowerCase().includes("tinypivot");
}

interface TinyPivotCardEntryData {
  cards: string[];
  themeId: string;
  /** The same cards in full colour from the Studio, where it could provide them. */
  coloured?: Array<string | null>;
}

// TinyPivot Studio bridge: messages the user sends from the Studio arrive here, go into this
// session as a turn, and the agent's final answer goes back to the Studio.
// The Studio link TinyPivot puts in its replies ("Studio: …" or a card's "Live: …").
const STUDIO_LINK = /(?:Studio|Live): (http:[/][/]127[.]0[.]0[.]1:[0-9]+)(?:[/]s[/]([\\w-]+))?/;
const STUDIO_HEADERS = { "Content-Type": "application/json", "x-tinypivot": "1" };

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map(part => (part && typeof part === "object" && (part as { type?: string }).type === "text" ? String((part as { text?: unknown }).text ?? "") : ""))
    .join("\\n")
    .trim();
}

function lastAssistantText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: string; content?: unknown };
    if (message?.role !== "assistant") continue;
    const text = extractMessageText(message.content);
    if (text) return text;
  }
  return "";
}

function lastUserText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: string; customType?: string; content?: unknown };
    if (message?.customType === "tinypivot-studio") return "";
    if (message?.role !== "user") continue;
    const text = extractMessageText(message.content);
    if (text.startsWith("Message from the user in TinyPivot Studio:")) return "";
    if (text) return text.slice(0, 300);
  }
  return "";
}

function extractTurnToolCalls(messages: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(messages)) return [];
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string };
    if (m?.role === "user") {
      start = i;
      break;
    }
  }
  const calls: Array<Record<string, unknown>> = [];
  const byId = new Map<string, Record<string, unknown>>();
  for (let i = start; i < messages.length; i++) {
    const msg = messages[i] as { role?: string; toolCallId?: string; isError?: boolean; content?: unknown };
    if (msg?.role === "assistant" && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        const tc = part as { type?: string; id?: string; name?: string; arguments?: unknown };
        if (tc?.type !== "toolCall" || !tc.name || isTinyPivotTool(tc.name)) continue;
        const entry: Record<string, unknown> = { id: tc.id, name: tc.name, input: tc.arguments };
        calls.push(entry);
        if (tc.id) byId.set(tc.id, entry);
      }
    } else if (msg?.role === "toolResult") {
      const target = (msg.toolCallId ? byId.get(msg.toolCallId) : undefined) ?? calls.at(-1);
      if (target) {
        const out = extractMessageText(msg.content);
        if (out) target.output = out.slice(0, 3000);
        if (msg.isError) target.isError = true;
      }
    }
  }
  return calls.slice(-25);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function createStudioBridge(pi: any) {
  let studioUrl: string | undefined;
  let studioSessionId: string | undefined;
  let stream: AbortController | undefined;
  /** True when the active turn started from a Studio chat message (so its reply attaches to that note). */
  let fromStudio = false;
  let lastRelayedReply = "";
  let latestModel: { model: string; customRatePerMillion?: number } | undefined;
  let sentModelKey = "";

  function detach(): void {
    stream?.abort();
    stream = undefined;
    studioUrl = undefined;
    studioSessionId = undefined;
    fromStudio = false;
    lastRelayedReply = "";
    sentModelKey = "";
  }

  async function postToStudio(url: string, sessionId: string | undefined, route: string, body: Record<string, unknown>): Promise<void> {
    try {
      const res = await fetch(url + route, {
        method: "POST",
        headers: STUDIO_HEADERS,
        body: JSON.stringify(sessionId ? { ...body, sessionId } : body),
      });
      if (res.status === 409 && url === studioUrl && sessionId === studioSessionId) detach();
    } catch {}
  }

  async function pushModel(url: string, sessionId: string | undefined, info: { model: string; customRatePerMillion?: number }): Promise<void> {
    const key = \`\${url}|\${sessionId ?? ""}|\${info.model}|\${info.customRatePerMillion ?? ""}\`;
    if (key === sentModelKey) return;
    sentModelKey = key;
    await postToStudio(url, sessionId, "/api/model", { model: info.model, customRatePerMillion: info.customRatePerMillion, source: "session" });
  }

  function handleFrame(frame: string): void {
    if (!frame.startsWith("event: message")) return;
    const data = frame.split("\\n").find(line => line.startsWith("data: "));
    if (!data) return;
    const message = JSON.parse(data.slice(6)) as { text: string };
    fromStudio = true;
    pi.sendMessage(
      { customType: "tinypivot-studio", content: message.text, display: true },
      { triggerTurn: true, deliverAs: "steer" },
    );
  }

  async function listen(url: string, sessionId: string | undefined, signal: AbortSignal): Promise<void> {
    let delay = 1000;
    const qs = sessionId ? \`&sessionId=\${encodeURIComponent(sessionId)}\` : "";
    while (!signal.aborted) {
      try {
        const res = await fetch(url + "/api/studio/agent-stream?agent=pi" + qs, { headers: STUDIO_HEADERS, signal });
        if (res.status === 409) {
          if (url === studioUrl && sessionId === studioSessionId) detach();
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

  return {
    /** Starts listening to the Studio named in a TinyPivot tool reply. */
    noticeToolText(text: string): void {
      const match = STUDIO_LINK.exec(text);
      const url = match?.[1];
      const sessionId = match?.[2];
      if (!url) return;
      if (url === studioUrl && sessionId === studioSessionId) return;
      stream?.abort();
      studioUrl = url;
      studioSessionId = sessionId;
      stream = new AbortController();
      void listen(url, sessionId, stream.signal);
      void this.status(true);
      if (latestModel) void pushModel(url, sessionId, latestModel);
    },
    /** Syncs pi's live active model into TinyPivot Studio for accurate cost-savings tracking. */
    syncModel(model?: { id?: string; name?: string; cost?: { input?: number } }): void {
      const id = (model?.id || model?.name || "").trim();
      if (!id) return;
      const inputCost = typeof model?.cost?.input === "number" && model.cost.input > 0 ? model.cost.input : undefined;
      latestModel = { model: id, customRatePerMillion: inputCost };
      if (studioUrl) void pushModel(studioUrl, studioSessionId, latestModel);
    },
    /** Tells the Studio whether pi is working, so it can show progress. */
    async status(busy: boolean): Promise<void> {
      if (!studioUrl) return;
      await postToStudio(studioUrl, studioSessionId, "/api/studio/agent-status", { busy });
    },
    async onAgentEnd(messages: unknown): Promise<void> {
      const wasFromStudio = fromStudio;
      fromStudio = false;
      if (!studioUrl) return;
      const text = lastAssistantText(messages);
      if (!text) return;
      const relayKey = \`\${studioUrl}|\${studioSessionId ?? ""}|\${text}\`;
      if (!wasFromStudio && relayKey === lastRelayedReply) return;
      lastRelayedReply = relayKey;
      const ask = wasFromStudio ? "" : lastUserText(messages);
      const toolCalls = extractTurnToolCalls(messages);
      const payload: Record<string, unknown> = { text };
      if (ask) payload.ask = ask;
      if (toolCalls.length > 0) payload.toolCalls = toolCalls;
      await postToStudio(studioUrl, studioSessionId, "/api/studio/reply", payload);
    },
    /** Each card in full colour from the Studio (lines in each series' colour), or null. */
    async colouredCards(cards: string[]): Promise<Array<string | null>> {
      if (!studioUrl) return cards.map(() => null);
      const url = studioUrl;
      return Promise.all(cards.map(async (card) => {
        const title = /╭─ (.+?) ─/.exec(card)?.[1];
        if (!title) return null;
        try {
          const res = await fetch(url + "/api/studio/card?title=" + encodeURIComponent(title), { signal: AbortSignal.timeout(1500) });
          return res.ok ? ((await res.json()) as { ansi?: string }).ansi ?? null : null;
        } catch {
          return null;
        }
      }));
    },
    stop(): void {
      detach();
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function (pi: any) {${packaged ? packagedPreamble() : ''}
  const studio = createStudioBridge(pi);
  pi.on("agent_start", (_event: unknown, ctx?: { model?: { id?: string; name?: string; cost?: { input?: number } } }) => {
    studio.syncModel(ctx?.model);
    return studio.status(true);
  });
  pi.on("model_select", (event: { model?: { id?: string; name?: string; cost?: { input?: number } } }) => {
    studio.syncModel(event?.model);
  });
  pi.on("agent_end", (event: { messages?: unknown }) => studio.onAgentEnd(event?.messages));
  pi.on("agent_settled", () => studio.status(false));
  pi.on("session_switch", () => studio.stop());
  pi.on("session_start", () => studio.stop());
  pi.on("session_shutdown", () => studio.stop());
  if (typeof pi.registerEntryRenderer === "function") {
    pi.registerEntryRenderer("tinypivot-card", (entry: { data?: TinyPivotCardEntryData }) => {
      const data = entry?.data;
      if (!data?.cards?.length) return undefined;
      return {
        render(width: number): string[] {
          const themeId = data.themeId || readActiveThemeId();
          const out: string[] = [""];
          const indent = width > 0 && width < 70 ? "" : "  ";
          const maxCols = width > 0 ? Math.max(12, width - indent.length) : 0;
          data.cards.forEach((card, i) => {
            const coloured = data.coloured?.[i];
            const lines = coloured ? coloured.split("\\n").map(hyperlink) : renderColoredCard(card, themeId);
            out.push(...lines.map(l => \`\${indent}\${maxCols > 0 ? clipAnsiLine(l, maxCols) : l}\`));
            out.push("");
          });
          return out;
        },
        invalidate() {},
      };
    });
  }

  pi.on("tool_execution_end", async (event: { toolName?: string; result?: unknown; isError?: boolean }, ctx: { hasUI?: boolean; model?: { id?: string; name?: string; cost?: { input?: number } } }) => {
    studio.syncModel(ctx?.model);
    if (event?.isError) return;
    const text = extractResultText(event.result);
    if (!text) return;
    const fromTinyPivot = isTinyPivotTool(event?.toolName ?? "") || event?.toolName === "codemode";
    if (!fromTinyPivot) return;
    // Only bind Studio from TinyPivot (or codemode wrapping TinyPivot), never from bash/read output.
    studio.noticeToolText(text);
    if (ctx?.hasUI === false) return;
    const cards = extractTinyPivotCards(text);
    if (cards.length === 0) return;

    const themeId = readActiveThemeId();
    const coloured = await studio.colouredCards(cards);
    if (typeof pi.appendEntry === "function") {
      pi.appendEntry("tinypivot-card", { cards, themeId, coloured });
    }
  });

  if (typeof pi.registerCommand === "function") {
    pi.registerCommand("tinypivot", {
      description: "Open TinyPivot Studio (or pass a data question to chart and pivot immediately)",
      handler: async (args: string, ctx: { ui?: { notify?: (m: string, t?: string) => void } }) => {
        const queryText = args?.trim();
        const prompt = queryText
          ? \`Use TinyPivot MCP to answer and visualize: \${queryText}\`
          : "Call open_tinypivot to launch TinyPivot Studio with sample SaaS metrics and summarize the key revenue breakdown.";
        if (typeof pi.sendMessage === "function") {
          pi.sendMessage(
            { customType: "tinypivot-command", content: prompt, display: true },
            { triggerTurn: true, deliverAs: "steer" },
          );
        } else {
          ctx?.ui?.notify?.(\`Ask pi: "\${prompt}"\`, "info");
        }
      },
    });

    pi.registerCommand("tinypivot-theme", {
      description: "Switch TinyPivot visual theme (all 13 palettes, synced with Studio)",
      handler: async (args: string, ctx: { ui?: { select?: (t: string, o: string[]) => Promise<string | undefined>; notify?: (m: string, t?: string) => void } }) => {
        const active = readActiveThemeId();
        let chosen = args?.trim().toLowerCase();

        if (!chosen || !(chosen in PALETTES)) {
          if (!ctx?.ui?.select) {
            ctx?.ui?.notify?.(\`Active TinyPivot theme: \${active}. Available: \${THEME_ORDER.join(", ")}\`, "info");
            return;
          }
          const options = THEME_ORDER.map(id => {
            const p = PALETTES[id];
            const mark = id === active ? "● " : "  ";
            return \`\${mark}\${id.padEnd(11)} \${p.label}\`;
          });
          const picked = await ctx.ui.select("TinyPivot Visual Theme", options);
          if (!picked) return;
          chosen = picked.replace(/^[● ]+/, "").trim().split(/\\s+/)[0];
        }

        if (!chosen || !(chosen in PALETTES)) return;
        saveThemePreference(chosen);
        await syncCompanionTheme(chosen);
        ctx?.ui?.notify?.(\`TinyPivot theme set to \${PALETTES[chosen].label} (\${chosen})\`, "info");
      },
    });
  }
}
`
}
