import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { studioSnapshotRpc } from "../shared/tinypivot";

type SnapshotOutput = RpcOutput<typeof studioSnapshotRpc>;

const LOOPBACK_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d+)(?:\/s\/([^/?#]+))?(?:[/?#].*)?$/;
const MAX_PREVIEW_ROWS = 12;
const MAX_PREVIEW_COLS = 8;

interface CompanionDatasetPayload {
  name?: string;
  totalRows?: number;
  viewMode?: string;
  sql?: string;
  columns?: Array<{ name?: string; type?: string }>;
  previewRows?: Array<Record<string, unknown>>;
}

function parseLoopbackStudioUrl(raw: string): { origin: string; sessionId?: string } | null {
  const match = LOOPBACK_URL_RE.exec(raw.trim());
  if (!match) return null;
  const host = match[1];
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {
    origin: `http://${host}:${port}`,
    sessionId: match[3],
  };
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? value.toLocaleString("en-US")
      : value.toLocaleString("en-US", { maximumFractionDigits: 4 });
  }
  return String(value);
}

export async function fetchStudioSnapshot({
  studioUrl,
}: RpcInput<typeof studioSnapshotRpc>): Promise<SnapshotOutput> {
  const target = parseLoopbackStudioUrl(studioUrl);
  if (!target) {
    return {
      reachable: false,
      error: "Only local TinyPivot Studio URLs on loopback are supported.",
    };
  }

  const endpoint = target.sessionId
    ? `${target.origin}/api/state?sessionId=${encodeURIComponent(target.sessionId)}`
    : `${target.origin}/api/state`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3_000);
  try {
    const res = await fetch(endpoint, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        reachable: false,
        error: `TinyPivot Studio returned HTTP ${res.status}.`,
      };
    }

    const payload = (await res.json()) as CompanionDatasetPayload;
    const cols = Array.isArray(payload.columns)
      ? payload.columns
          .filter((c): c is { name: string; type?: string } => typeof c?.name === "string")
          .map((c) => ({ name: c.name, type: String(c.type ?? "string") }))
      : [];

    const previewHeaders = cols.slice(0, MAX_PREVIEW_COLS).map((c) => c.name);
    const previewRows = Array.isArray(payload.previewRows)
      ? payload.previewRows
          .slice(0, MAX_PREVIEW_ROWS)
          .map((row) => previewHeaders.map((header) => formatCell(row[header])))
      : [];

    return {
      reachable: true,
      datasetName: typeof payload.name === "string" ? payload.name : undefined,
      rowCount: typeof payload.totalRows === "number" ? payload.totalRows : undefined,
      columnCount: cols.length || undefined,
      viewMode: typeof payload.viewMode === "string" ? payload.viewMode : undefined,
      sql: typeof payload.sql === "string" && payload.sql.trim() ? payload.sql.trim() : undefined,
      columns: cols.slice(0, 24),
      previewHeaders,
      previewRows,
    };
  } catch {
    return {
      reachable: false,
      error: "TinyPivot Studio is paused or not running on this host.",
    };
  } finally {
    clearTimeout(timer);
  }
}
