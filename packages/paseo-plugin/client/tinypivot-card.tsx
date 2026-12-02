import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ExternalLink, Icon, Markdown, Modal } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import {
  type TinyPivotBlock,
  type TinyPivotMessageData,
  studioSnapshotRpc,
} from "../shared/tinypivot";

type PivotBlock = Extract<TinyPivotBlock, { kind: "pivot" }>;
type BarsBlock = Extract<TinyPivotBlock, { kind: "bars" }>;
type MonospaceBlock = Extract<TinyPivotBlock, { kind: "monospace" }>;

const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
});

const SPARK_LEVELS = "▁▂▃▄▅▆▇█";

function CardHeader({
  title,
  badge,
  theme,
  compact,
  trailing,
}: {
  title: string;
  badge?: string;
  theme: PluginTheme;
  compact: boolean;
  trailing?: React.ReactNode;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingHorizontal: compact ? 12 : 14,
        paddingVertical: compact ? 10 : 11,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: compact ? 13 : 14,
            fontWeight: "600",
          }}
        >
          {title}
        </Text>
        {badge ? (
          <Text
            style={{
              color: theme.colors.accent,
              fontSize: 12,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
            }}
          >
            {badge}
          </Text>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

function StudioFooter({
  footer,
  studioUrl,
  theme,
  compact,
  platform,
}: {
  footer?: string;
  studioUrl?: string;
  theme: PluginTheme;
  compact: boolean;
  platform: "ios" | "android" | "web";
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const fetchSnapshot = useRpc(studioSnapshotRpc);
  const snapshot = useMutation({ mutationFn: fetchSnapshot });

  if (!footer && !studioUrl) return null;
  const isMobile = platform === "ios" || platform === "android";

  const openSnapshot = () => {
    if (!studioUrl) return;
    setModalOpen(true);
    snapshot.mutate({ studioUrl });
  };

  return (
    <>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: compact ? 12 : 14,
          paddingVertical: 8,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
        }}
      >
        {footer ? (
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 11,
              flexShrink: 1,
            }}
          >
            {footer}
          </Text>
        ) : (
          <View />
        )}
        {studioUrl ? (
          isMobile ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Inspect TinyPivot Studio snapshot"
              onPress={openSnapshot}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 6,
                backgroundColor: theme.colors.accent,
              }}
            >
              <Icon name="Table2" size={12} color={theme.colors.accentForeground} />
              <Text
                style={{
                  color: theme.colors.accentForeground,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                Inspect Studio
              </Text>
            </Pressable>
          ) : (
            <ExternalLink href={studioUrl}>
              <Text
                style={{
                  color: theme.colors.accent,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                Open Studio ↗
              </Text>
            </ExternalLink>
          )
        ) : null}
      </View>

      <Modal title="TinyPivot Studio snapshot" open={modalOpen} onOpenChange={setModalOpen}>
        <Modal.Content>
          {snapshot.isPending ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              Loading live dataset from host Studio…
            </Text>
          ) : snapshot.data?.reachable ? (
            <View style={{ gap: 14 }}>
              <View style={{ gap: 4 }}>
                <Text
                  style={{
                    color: theme.colors.foreground,
                    fontSize: 16,
                    fontWeight: "600",
                  }}
                >
                  {snapshot.data.datasetName ?? "Active dataset"}
                </Text>
                <Text
                  style={{
                    color: theme.colors.foregroundMuted,
                    fontSize: 12,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {[
                    snapshot.data.rowCount !== undefined
                      ? `${snapshot.data.rowCount.toLocaleString("en-US")} rows`
                      : null,
                    snapshot.data.columnCount !== undefined
                      ? `${snapshot.data.columnCount} columns`
                      : null,
                    snapshot.data.viewMode ? `view: ${snapshot.data.viewMode}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>

              {snapshot.data.sql ? (
                <View style={{ gap: 6 }}>
                  <Text
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: 11,
                      fontWeight: "600",
                    }}
                  >
                    SQL
                  </Text>
                  <ScrollView
                    horizontal
                    style={{
                      backgroundColor: theme.colors.surface1,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      padding: 10,
                    }}
                  >
                    <Text
                      selectable
                      style={{
                        color: theme.colors.foreground,
                        fontFamily: MONO_FONT,
                        fontSize: 11,
                        lineHeight: 16,
                      }}
                    >
                      {snapshot.data.sql}
                    </Text>
                  </ScrollView>
                </View>
              ) : null}

              {snapshot.data.previewHeaders &&
              snapshot.data.previewHeaders.length > 0 &&
              snapshot.data.previewRows &&
              snapshot.data.previewRows.length > 0 ? (
                <View style={{ gap: 6 }}>
                  <Text
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: 11,
                      fontWeight: "600",
                    }}
                  >
                    Sample rows
                  </Text>
                  <PivotTableGrid
                    headers={snapshot.data.previewHeaders}
                    rows={snapshot.data.previewRows}
                    theme={theme}
                    compact
                  />
                </View>
              ) : null}
            </View>
          ) : (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              {snapshot.data?.error ?? "Unable to reach local TinyPivot Studio on this host."}
            </Text>
          )}
        </Modal.Content>
      </Modal>
    </>
  );
}

function MiniSparkline({ value, theme }: { value: string; theme: PluginTheme }) {
  const chars = [...value];
  const levels = chars.map((ch) => SPARK_LEVELS.indexOf(ch));
  if (levels.length === 0 || levels.every((idx) => idx < 0)) {
    return (
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        {value}
      </Text>
    );
  }
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-end",
        gap: 2,
        height: 16,
      }}
    >
      {levels.map((level, idx) => (
        <View
          key={idx}
          style={{
            width: 4,
            height: Math.max(3, Math.round(((Math.max(0, level) + 1) / SPARK_LEVELS.length) * 16)),
            borderRadius: 1.5,
            backgroundColor: theme.colors.accent,
          }}
        />
      ))}
    </View>
  );
}

function PivotTableGrid({
  headers,
  rows,
  totalRow,
  trendColIndex,
  theme,
  compact,
}: {
  headers: string[];
  rows: string[][];
  totalRow?: string[];
  trendColIndex?: number;
  theme: PluginTheme;
  compact: boolean;
}) {
  const colWidths = useMemo(() => {
    const charW = compact ? 7.4 : 8.0;
    return headers.map((header, idx) => {
      const maxLen = Math.max(
        header.length,
        ...rows.map((r) => (r[idx] ?? "").length),
        totalRow ? (totalRow[idx] ?? "").length : 0,
      );
      const minW = idx === 0 ? 108 : idx === trendColIndex ? 64 : 76;
      const maxW = idx === 0 ? 180 : 150;
      return Math.min(maxW, Math.max(minW, Math.ceil(maxLen * charW + 22)));
    });
  }, [headers, rows, totalRow, trendColIndex, compact]);

  const renderCells = (cells: string[], isTotal: boolean, rowIdx: number) => (
    <View
      key={isTotal ? "total" : `row-${rowIdx}`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderTopWidth: isTotal ? 1.5 : 1,
        borderTopColor: theme.colors.border,
        backgroundColor: isTotal
          ? theme.colors.surface2
          : rowIdx % 2 === 1
            ? theme.colors.surface0
            : theme.colors.surface1,
      }}
    >
      {cells.map((cell, colIdx) => {
        const isFirst = colIdx === 0;
        const isTrend = colIdx === trendColIndex;
        return (
          <View
            key={colIdx}
            style={{
              width: colWidths[colIdx],
              paddingHorizontal: 10,
              paddingVertical: compact ? 8 : 9,
              alignItems: isFirst ? "flex-start" : isTrend ? "center" : "flex-end",
            }}
          >
            {isTrend ? (
              <MiniSparkline value={cell} theme={theme} />
            ) : (
              <Text
                numberOfLines={1}
                style={{
                  color: theme.colors.foreground,
                  fontSize: compact ? 12 : 13,
                  fontWeight: isTotal || isFirst ? "600" : "400",
                  fontVariant: isFirst ? undefined : ["tabular-nums"],
                }}
              >
                {cell}
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator>
      <View>
        <View
          style={{
            flexDirection: "row",
            backgroundColor: theme.colors.surface2,
          }}
        >
          {headers.map((header, colIdx) => {
            const isFirst = colIdx === 0;
            const isTrend = colIdx === trendColIndex;
            return (
              <View
                key={colIdx}
                style={{
                  width: colWidths[colIdx],
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  alignItems: isFirst ? "flex-start" : isTrend ? "center" : "flex-end",
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: theme.colors.foregroundMuted,
                    fontSize: 11,
                    fontWeight: "600",
                  }}
                >
                  {header}
                </Text>
              </View>
            );
          })}
        </View>
        {rows.map((row, idx) => renderCells(row, false, idx))}
        {totalRow ? renderCells(totalRow, true, rows.length) : null}
      </View>
    </ScrollView>
  );
}

function PivotStackedCards({
  headers,
  rows,
  totalRow,
  trendColIndex,
  theme,
}: {
  headers: string[];
  rows: string[][];
  totalRow?: string[];
  trendColIndex?: number;
  theme: PluginTheme;
}) {
  const renderEntry = (cells: string[], isTotal: boolean, key: string) => {
    const title = cells[0] ?? "";
    const trendVal = trendColIndex !== undefined ? cells[trendColIndex] : undefined;
    return (
      <View
        key={key}
        style={{
          paddingHorizontal: 12,
          paddingVertical: 10,
          gap: 6,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: isTotal ? theme.colors.accent : theme.colors.border,
          backgroundColor: isTotal ? theme.colors.surface2 : theme.colors.surface0,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingBottom: 4,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
          }}
        >
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: 13,
              fontWeight: "600",
              flexShrink: 1,
            }}
          >
            {title}
          </Text>
          {trendVal ? <MiniSparkline value={trendVal} theme={theme} /> : null}
        </View>
        {headers.slice(1).map((header, offset) => {
          const colIdx = offset + 1;
          if (colIdx === trendColIndex) return null;
          const isRowTotal = header.toLowerCase() === "total";
          return (
            <View
              key={colIdx}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <Text
                numberOfLines={1}
                style={{
                  color: isRowTotal ? theme.colors.foreground : theme.colors.foregroundMuted,
                  fontSize: 12,
                  fontWeight: isRowTotal ? "600" : "400",
                  flexShrink: 1,
                }}
              >
                {header}
              </Text>
              <Text
                style={{
                  color: theme.colors.foreground,
                  fontSize: 13,
                  fontWeight: isTotal || isRowTotal ? "600" : "400",
                  fontVariant: ["tabular-nums"],
                }}
              >
                {cells[colIdx] ?? "—"}
              </Text>
            </View>
          );
        })}
      </View>
    );
  };

  return (
    <View style={{ padding: 10, gap: 8 }}>
      {rows.map((row, idx) => renderEntry(row, false, `card-${idx}`))}
      {totalRow ? renderEntry(totalRow, true, "card-total") : null}
    </View>
  );
}

function PivotCard({
  block,
  theme,
  compact,
  platform,
}: {
  block: PivotBlock;
  theme: PluginTheme;
  compact: boolean;
  platform: "ios" | "android" | "web";
}) {
  const defaultStacked = compact && block.headers.length > 3;
  const [viewMode, setViewMode] = useState<"cards" | "table">(defaultStacked ? "cards" : "table");

  const modeToggle =
    block.headers.length > 2 ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={viewMode === "cards" ? "Switch to table view" : "Switch to stacked cards"}
        onPress={() => setViewMode((current) => (current === "cards" ? "table" : "cards"))}
        style={{
          paddingHorizontal: 9,
          paddingVertical: 4,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        }}
      >
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: 11,
            fontWeight: "600",
          }}
        >
          {viewMode === "cards" ? "Table" : "Cards"}
        </Text>
      </Pressable>
    ) : null;

  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        overflow: "hidden",
      }}
    >
      <CardHeader
        title={block.title}
        badge={block.badge}
        theme={theme}
        compact={compact}
        trailing={modeToggle}
      />

      {viewMode === "cards" ? (
        <PivotStackedCards
          headers={block.headers}
          rows={block.rows}
          totalRow={block.totalRow}
          trendColIndex={block.trendColIndex}
          theme={theme}
        />
      ) : (
        <PivotTableGrid
          headers={block.headers}
          rows={block.rows}
          totalRow={block.totalRow}
          trendColIndex={block.trendColIndex}
          theme={theme}
          compact={compact}
        />
      )}

      {block.clipNote ? (
        <View style={{ paddingHorizontal: 12, paddingVertical: 6 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {block.clipNote}
          </Text>
        </View>
      ) : null}

      <StudioFooter
        footer={block.footer}
        studioUrl={block.studioUrl}
        theme={theme}
        compact={compact}
        platform={platform}
      />
    </View>
  );
}

function BarsCard({
  block,
  theme,
  compact,
  platform,
}: {
  block: BarsBlock;
  theme: PluginTheme;
  compact: boolean;
  platform: "ios" | "android" | "web";
}) {
  let lastGroup: string | undefined;

  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        overflow: "hidden",
      }}
    >
      <CardHeader title={block.title} badge={block.badge} theme={theme} compact={compact} />

      <View style={{ padding: compact ? 12 : 14, gap: compact ? 10 : 8 }}>
        {block.legend ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, marginBottom: 2 }}>
            {block.legend}
          </Text>
        ) : null}

        {block.items.map((item, idx) => {
          const showGroup = item.group && item.group !== lastGroup;
          lastGroup = item.group;
          const widthPct = `${Math.max(item.ratio > 0 ? 3 : 0, Math.round(item.ratio * 100))}%` as const;

          return (
            <View key={idx} style={{ gap: 4 }}>
              {showGroup ? (
                <Text
                  style={{
                    color: theme.colors.foregroundMuted,
                    fontSize: 11,
                    fontWeight: "600",
                    marginTop: idx > 0 ? 4 : 0,
                  }}
                >
                  {item.group}
                </Text>
              ) : null}

              {compact ? (
                <View style={{ gap: 4 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "baseline",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        color: theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: "500",
                        flexShrink: 1,
                      }}
                    >
                      {item.label}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
                      <Text
                        style={{
                          color: theme.colors.foreground,
                          fontSize: 12,
                          fontWeight: "600",
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {item.value}
                      </Text>
                      {item.pct ? (
                        <Text
                          style={{
                            color: theme.colors.foregroundMuted,
                            fontSize: 11,
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {item.pct}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                  <View
                    style={{
                      height: 8,
                      borderRadius: 4,
                      backgroundColor: theme.colors.surface2,
                      overflow: "hidden",
                    }}
                  >
                    <View
                      style={{
                        width: widthPct,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: theme.colors.accent,
                      }}
                    />
                  </View>
                </View>
              ) : (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      width: 132,
                      color: theme.colors.foreground,
                      fontSize: 12,
                    }}
                  >
                    {item.label}
                  </Text>
                  <View
                    style={{
                      flex: 1,
                      height: 10,
                      borderRadius: 4,
                      backgroundColor: theme.colors.surface2,
                      overflow: "hidden",
                    }}
                  >
                    <View
                      style={{
                        width: widthPct,
                        height: 10,
                        borderRadius: 4,
                        backgroundColor: theme.colors.accent,
                      }}
                    />
                  </View>
                  <Text
                    style={{
                      minWidth: 62,
                      textAlign: "right",
                      color: theme.colors.foreground,
                      fontSize: 12,
                      fontWeight: "600",
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {item.value}
                  </Text>
                  {item.pct ? (
                    <Text
                      style={{
                        width: 44,
                        textAlign: "right",
                        color: theme.colors.foregroundMuted,
                        fontSize: 11,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {item.pct}
                    </Text>
                  ) : null}
                </View>
              )}
            </View>
          );
        })}

        {block.stats ? (
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 11,
              marginTop: 4,
              paddingTop: 8,
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
            }}
          >
            {block.stats}
          </Text>
        ) : null}

        {block.note ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {block.note}
          </Text>
        ) : null}
      </View>

      <StudioFooter
        footer={block.footer}
        studioUrl={block.studioUrl}
        theme={theme}
        compact={compact}
        platform={platform}
      />
    </View>
  );
}

function MonospacePlotCard({
  block,
  theme,
  compact,
  platform,
}: {
  block: MonospaceBlock;
  theme: PluginTheme;
  compact: boolean;
  platform: "ios" | "android" | "web";
}) {
  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        overflow: "hidden",
      }}
    >
      <CardHeader title={block.title} badge={block.badge} theme={theme} compact={compact} />

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator
        contentContainerStyle={{ padding: compact ? 10 : 12 }}
      >
        <Text
          selectable
          style={{
            color: theme.colors.foreground,
            fontFamily: MONO_FONT,
            fontSize: compact ? 11 : 12,
            lineHeight: compact ? 15 : 17,
            fontVariant: ["tabular-nums"],
          }}
        >
          {block.lines.join("\n")}
        </Text>
      </ScrollView>

      {block.stats || block.note ? (
        <View
          style={{
            paddingHorizontal: compact ? 12 : 14,
            paddingBottom: 10,
            gap: 4,
          }}
        >
          {block.stats ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              {block.stats}
            </Text>
          ) : null}
          {block.note ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              {block.note}
            </Text>
          ) : null}
        </View>
      ) : null}

      <StudioFooter
        footer={block.footer}
        studioUrl={block.studioUrl}
        theme={theme}
        compact={compact}
        platform={platform}
      />
    </View>
  );
}

export function TinyPivotMessage({
  item,
  theme,
  layout,
}: PluginTimelineItemProps<TinyPivotMessageData>) {
  return (
    <View style={{ gap: 10 }}>
      {item.data.blocks.map((block, idx) => {
        if (block.kind === "markdown") {
          return <Markdown key={`md-${idx}`}>{block.text}</Markdown>;
        }
        if (block.kind === "pivot") {
          return (
            <PivotCard
              key={`pivot-${idx}`}
              block={block}
              theme={theme}
              compact={layout.compact}
              platform={layout.platform}
            />
          );
        }
        if (block.kind === "bars") {
          return (
            <BarsCard
              key={`bars-${idx}`}
              block={block}
              theme={theme}
              compact={layout.compact}
              platform={layout.platform}
            />
          );
        }
        return (
          <MonospacePlotCard
            key={`mono-${idx}`}
            block={block}
            theme={theme}
            compact={layout.compact}
            platform={layout.platform}
          />
        );
      })}
    </View>
  );
}
