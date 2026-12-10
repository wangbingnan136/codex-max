import path from "node:path";
import { syncRelayFastCatalog } from "../lib/catalog-sync.mjs";

export default function beforeLaunch(context = {}) {
  const dataDir = context.stateDir
    ? path.join(context.stateDir, "extension-data", "relay-fast")
    : "";
  return syncRelayFastCatalog({
    codexHome: context.codexHome,
    dataDir,
    config: context.config || {},
  });
}
