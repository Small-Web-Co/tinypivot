import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export { parseTinyPivotMessage } from "./parser";
export type { TinyPivotBarItem, TinyPivotBlock } from "./parser";

export const studioSnapshotRpc = defineRpc({
  name: "studio.snapshot",
  input: z.object({
    studioUrl: z.string(),
  }),
  output: z.object({
    reachable: z.boolean(),
    datasetName: z.string().optional(),
    rowCount: z.number().optional(),
    columnCount: z.number().optional(),
    viewMode: z.string().optional(),
    sql: z.string().optional(),
    columns: z
      .array(
        z.object({
          name: z.string(),
          type: z.string(),
        }),
      )
      .optional(),
    previewHeaders: z.array(z.string()).optional(),
    previewRows: z.array(z.array(z.string())).optional(),
    error: z.string().optional(),
  }),
});

export const tinyPivotBarItemSchema = z.object({
  label: z.string(),
  group: z.string().optional(),
  ratio: z.number(),
  value: z.string(),
  pct: z.string().optional(),
});

export const tinyPivotBlockSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("markdown"),
    text: z.string(),
  }),
  z.object({
    kind: z.literal("pivot"),
    title: z.string(),
    badge: z.string().optional(),
    headers: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    totalRow: z.array(z.string()).optional(),
    trendColIndex: z.number().optional(),
    clipNote: z.string().optional(),
    footer: z.string().optional(),
    studioUrl: z.string().optional(),
  }),
  z.object({
    kind: z.literal("bars"),
    title: z.string(),
    badge: z.string().optional(),
    legend: z.string().optional(),
    items: z.array(tinyPivotBarItemSchema),
    stats: z.string().optional(),
    note: z.string().optional(),
    footer: z.string().optional(),
    studioUrl: z.string().optional(),
  }),
  z.object({
    kind: z.literal("monospace"),
    title: z.string(),
    badge: z.string().optional(),
    lines: z.array(z.string()),
    stats: z.string().optional(),
    note: z.string().optional(),
    footer: z.string().optional(),
    studioUrl: z.string().optional(),
  }),
]);

export const tinyPivotMessageSchema = z.object({
  blocks: z.array(tinyPivotBlockSchema),
});

export type TinyPivotMessageData = z.output<typeof tinyPivotMessageSchema>;
