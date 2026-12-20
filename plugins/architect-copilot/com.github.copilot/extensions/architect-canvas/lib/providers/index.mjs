// @ts-check
// Default provider registry for the extension. Platform packs come first, "generic" last, so
// platform-specific icons and group types win ties. To add a platform, create a pack folder that
// exports a ProviderPack descriptor and list it here (see docs/provider-packs.md).
import { createRegistry } from "./registry.mjs";
import { azurePack } from "./azure/index.mjs";
import { genericPack } from "./generic/index.mjs";

export const DEFAULT_PACKS = [azurePack, genericPack];

/** @type {import("./registry.mjs").Registry | null} */
let defaultRegistry = null;

export function getDefaultRegistry() {
  defaultRegistry ??= createRegistry(DEFAULT_PACKS);
  return defaultRegistry;
}

export { createRegistry, azurePack, genericPack };
