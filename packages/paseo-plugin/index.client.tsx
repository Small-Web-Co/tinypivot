import type { PluginTimelineData } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { TinyPivotMessage } from "./client/tinypivot-card";
import { parseTinyPivotMessage, tinyPivotMessageSchema } from "./shared/tinypivot";

export default function contribute(client: PluginClientContext) {
  const removeTransformer = client.addTimelineTransformer({
    id: "tinypivot-assistant-cards",
    query: { itemType: "assistant_message" },
    transform({ item }) {
      const blocks = parseTinyPivotMessage(item.text);
      if (!blocks) return undefined;
      return {
        items: [
          {
            type: "plugin",
            id: "tinypivot-message",
            kind: "tinypivot-message",
            version: 1,
            data: JSON.parse(JSON.stringify({ blocks })) as PluginTimelineData,
          },
        ],
      };
    },
  });

  const removeRenderer = client.addTimelineRenderer({
    kind: "tinypivot-message",
    version: 1,
    schema: tinyPivotMessageSchema,
    Component: TinyPivotMessage,
  });

  return () => {
    removeTransformer();
    removeRenderer();
  };
}
