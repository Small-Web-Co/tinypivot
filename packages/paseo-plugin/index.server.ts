import type { PluginServerContext } from "@getpaseo/plugin/server";
import { fetchStudioSnapshot } from "./server/studio-snapshot";
import { studioSnapshotRpc } from "./shared/tinypivot";

export default function contribute(server: PluginServerContext) {
  server.handle(studioSnapshotRpc, fetchStudioSnapshot);
  return () => {};
}
