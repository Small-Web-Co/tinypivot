export type TinyPivotBarItem = {
  label: string;
  group?: string;
  ratio: number;
  value: string;
  pct?: string;
};

export type TinyPivotBlock =
  | {
      kind: "markdown";
      text: string;
    }
  | {
      kind: "pivot";
      title: string;
      badge?: string;
      headers: string[];
      rows: string[][];
      totalRow?: string[];
      trendColIndex?: number;
      clipNote?: string;
      footer?: string;
      studioUrl?: string;
    }
  | {
      kind: "bars";
      title: string;
      badge?: string;
      legend?: string;
      items: TinyPivotBarItem[];
      stats?: string;
      note?: string;
      footer?: string;
      studioUrl?: string;
    }
  | {
      kind: "monospace";
      title: string;
      badge?: string;
      lines: string[];
      stats?: string;
      note?: string;
      footer?: string;
      studioUrl?: string;
    };

const FENCE_RE = /```text\r?\n([\s\S]*?)\r?\n```(?:[ \t]*\r?\nStudio:\s*(https?:\/\/\S+))?/g;
const STUDIO_URL_RE = /(?:↗\s*Live:|Studio:)\s*(https?:\/\/\S+)/;
const BAR_ROW_RE = /^(.+?)\s*│\s*([▆█▓▒░▏▎▍▌▋▊▉]*)\s+([^\s]+(?:\s+[^\s%]+)?)(?:\s+(\d+(?:\.\d+)?%))?$/;

function stripOuterFrame(line: string): string {
  let out = line;
  if (out.startsWith("│")) out = out.slice(1);
  if (out.endsWith("│")) out = out.slice(0, -1);
  return out.trim();
}

function parseTopBorder(line: string): { title: string; badge?: string } {
  const closedWithBadge = /^╭─\s+(.+?)\s+─+\s+(.+?)\s+─╮$/.exec(line);
  if (closedWithBadge) {
    return { title: closedWithBadge[1].trim(), badge: closedWithBadge[2].trim() };
  }
  const closedTitleOnly = /^╭─\s+(.+?)\s+─+╮$/.exec(line);
  if (closedTitleOnly) {
    return { title: closedTitleOnly[1].trim() };
  }
  const openWithBadge = /^╭─\s+(.+?)\s+──\s+(.+)$/.exec(line);
  if (openWithBadge) {
    return { title: openWithBadge[1].trim(), badge: openWithBadge[2].trim() };
  }
  const openTitleOnly = /^╭─\s+(.+?)(?:\s+──)?$/.exec(line);
  if (openTitleOnly) {
    return { title: openTitleOnly[1].trim() };
  }
  return { title: "TinyPivot" };
}

function parseBottomBorder(line: string): string | undefined {
  const cleaned = line
    .replace(/^╰─*\s*/, "")
    .replace(/\s*─*╯$/, "")
    .replace(/─{2,}/g, " · ")
    .trim();
  return cleaned || undefined;
}

function isRuleLine(line: string): boolean {
  return /^[├╰╭][─┬┴┼┤╮╯]+$/.test(line.trim());
}

function parsePivotCard(
  lines: string[],
  title: string,
  badge: string | undefined,
  trailingStudioUrl: string | undefined,
): TinyPivotBlock | null {
  const topColsIdx = lines.findIndex((l) => l.includes("─┬─"));
  if (topColsIdx < 0) return null;

  const botColsIdx = lines.findIndex((l, i) => i > topColsIdx && l.includes("─┴─"));
  const tableEnd = botColsIdx > topColsIdx ? botColsIdx : lines.length - 1;

  const headerLine = lines[topColsIdx + 1];
  if (!headerLine || !headerLine.startsWith("│")) return null;
  const headers = stripOuterFrame(headerLine)
    .split("│")
    .map((cell) => cell.trim());
  if (headers.length < 2) return null;

  const rows: string[][] = [];
  let totalRow: string[] | undefined;
  let seenMidRules = 0;

  for (let i = topColsIdx + 2; i < tableEnd; i++) {
    const line = lines[i];
    if (line.includes("─┼─")) {
      seenMidRules++;
      continue;
    }
    if (!line.startsWith("│")) continue;
    const cells = stripOuterFrame(line)
      .split("│")
      .map((cell) => cell.trim());
    if (cells.length !== headers.length) continue;
    if (seenMidRules >= 2 && cells[0].toLowerCase() === "total") {
      totalRow = cells;
    } else {
      rows.push(cells);
    }
  }

  if (rows.length === 0) return null;

  let studioUrl = trailingStudioUrl;
  let clipNote: string | undefined;
  const footerParts: string[] = [];

  for (let i = tableEnd + 1; i < lines.length - 1; i++) {
    const inner = stripOuterFrame(lines[i]);
    if (!inner || isRuleLine(lines[i])) continue;
    const urlMatch = STUDIO_URL_RE.exec(inner);
    if (urlMatch) {
      studioUrl = urlMatch[1];
      continue;
    }
    if (inner.startsWith("…")) {
      clipNote = inner;
      continue;
    }
    footerParts.push(inner.replace(/\s{2,}/g, " · "));
  }

  const bottomText = parseBottomBorder(lines[lines.length - 1]);
  if (bottomText) footerParts.push(bottomText);

  const trendIdx = headers.findIndex((h) => h.toLowerCase() === "trend");
  return {
    kind: "pivot",
    title,
    badge,
    headers,
    rows,
    totalRow,
    trendColIndex: trendIdx >= 0 ? trendIdx : undefined,
    clipNote,
    footer: footerParts.filter(Boolean).join(" · ") || undefined,
    studioUrl,
  };
}

function splitSections(lines: string[]): { bodyLines: string[]; metaLines: string[] } {
  const inner = lines.slice(1, -1);
  const dividerIdx = inner.findIndex((l) => /^├─+┤?$/.test(l.trim()));
  if (dividerIdx < 0) return { bodyLines: inner, metaLines: [] };
  return {
    bodyLines: inner.slice(0, dividerIdx),
    metaLines: inner.slice(dividerIdx + 1),
  };
}

function extractMeta(
  metaLines: string[],
  bottomLine: string,
  trailingStudioUrl: string | undefined,
): { stats?: string; note?: string; footer?: string; studioUrl?: string } {
  let stats: string | undefined;
  let note: string | undefined;
  let studioUrl = trailingStudioUrl;
  const extras: string[] = [];

  for (const raw of metaLines) {
    const line = stripOuterFrame(raw);
    if (!line) continue;
    const urlMatch = STUDIO_URL_RE.exec(line);
    if (urlMatch) {
      studioUrl = urlMatch[1];
      continue;
    }
    if (line.startsWith("ⓘ")) {
      note = line.replace(/^ⓘ\s*/, "");
      continue;
    }
    if (!stats && (line.startsWith("▲") || line.startsWith("●") || line.includes("points"))) {
      stats = line;
      continue;
    }
    extras.push(line);
  }

  const bottom = parseBottomBorder(bottomLine);
  if (bottom) extras.push(bottom);
  return {
    stats,
    note,
    footer: extras.filter(Boolean).join(" · ") || undefined,
    studioUrl,
  };
}

function parseBarsCard(
  bodyLines: string[],
  title: string,
  badge: string | undefined,
  meta: { stats?: string; note?: string; footer?: string; studioUrl?: string },
): TinyPivotBlock | null {
  const parsed: Array<{ label: string; group?: string; barLen: number; value: string; pct?: string }> = [];
  let legend: string | undefined;
  let currentGroup: string | undefined;

  for (const raw of bodyLines) {
    const line = stripOuterFrame(raw);
    if (!line) continue;
    if (/[\u2800-\u28FF]/.test(line) || line.includes("┤")) return null;
    if (!legend && /[█▓▒░]/.test(line) && !line.includes("│")) {
      legend = line;
      continue;
    }
    if (line.startsWith("…")) continue;

    const match = BAR_ROW_RE.exec(line);
    if (match) {
      const barGlyphs = match[2] ?? "";
      parsed.push({
        label: match[1].trim(),
        group: currentGroup,
        barLen: [...barGlyphs].length,
        value: match[3].trim(),
        pct: match[4]?.trim(),
      });
      continue;
    }

    if (!line.includes("│")) {
      currentGroup = line;
    }
  }

  if (parsed.length < 2) return null;
  const maxBar = Math.max(...parsed.map((item) => item.barLen), 1);
  return {
    kind: "bars",
    title,
    badge,
    legend,
    items: parsed.map((item) => ({
      label: item.label,
      group: item.group,
      ratio: item.barLen > 0 ? Math.min(1, item.barLen / maxBar) : 0,
      value: item.value,
      pct: item.pct,
    })),
    ...meta,
  };
}

function parseTinyPivotCard(rawBody: string, trailingStudioUrl?: string): TinyPivotBlock | null {
  const lines = rawBody
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  if (lines.length < 3) return null;
  if (!lines[0].startsWith("╭─") || !lines[lines.length - 1].startsWith("╰")) return null;

  const { title, badge } = parseTopBorder(lines[0]);
  const pivot = parsePivotCard(lines, title, badge, trailingStudioUrl);
  if (pivot) return pivot;

  const { bodyLines, metaLines } = splitSections(lines);
  const meta = extractMeta(metaLines, lines[lines.length - 1], trailingStudioUrl);
  const bars = parseBarsCard(bodyLines, title, badge, meta);
  if (bars) return bars;

  const cleanPlotLines = bodyLines.map((raw) => {
    let line = raw;
    if (line.startsWith("│ ")) line = line.slice(2);
    else if (line.startsWith("│")) line = line.slice(1);
    if (line.endsWith(" │")) line = line.slice(0, -2);
    else if (line.endsWith("│")) line = line.slice(0, -1);
    return line.trimEnd();
  });

  return {
    kind: "monospace",
    title,
    badge,
    lines: cleanPlotLines,
    ...meta,
  };
}

/**
 * Splits an assistant message containing one or more TinyPivot fenced cards into alternating
 * Markdown prose blocks and structured TinyPivot blocks. Returns null when no TinyPivot card
 * is present so Paseo keeps its native assistant renderer untouched.
 */
export function parseTinyPivotMessage(text: string): TinyPivotBlock[] | null {
  if (!text.includes("```text") || !text.includes("╭─")) return null;

  const blocks: TinyPivotBlock[] = [];
  let lastIndex = 0;
  let foundCard = false;

  FENCE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FENCE_RE.exec(text)) !== null) {
    const parsed = parseTinyPivotCard(match[1], match[2]);
    if (!parsed) continue;

    foundCard = true;
    const before = text.slice(lastIndex, match.index).trim();
    if (before) blocks.push({ kind: "markdown", text: before });
    blocks.push(parsed);
    lastIndex = match.index + match[0].length;
  }

  if (!foundCard) return null;
  const after = text.slice(lastIndex).trim();
  if (after) blocks.push({ kind: "markdown", text: after });
  return blocks;
}
