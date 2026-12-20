// @ts-check
// Provider pack registry. The core engine never hard-codes platform vocabulary: it asks the
// registry to resolve icons, service metadata, tiers and group semantics. A provider pack is a
// plain descriptor object (see docs/provider-packs.md).
import { isAffirmative, normalizeText, str } from "../core/util.mjs";
import { VALID_TIERS } from "../core/model.mjs";

/**
 * @typedef {Object} IconEntry
 * @property {string} id
 * @property {string} title
 * @property {string} category
 * @property {string[]} [aliases]
 * @property {boolean} [curated]
 * @property {string} [file]
 */

/**
 * @typedef {Object} ServiceEntry
 * @property {string} name
 * @property {string[]} [aliases]
 * @property {string} [iconId]
 * @property {string} tier
 * @property {string} category
 * @property {string[]} [capabilities] Capability ids from core/capabilities.mjs.
 */

/**
 * @typedef {Object} GroupType
 * @property {string} type
 * @property {string} label
 * @property {boolean} [network]
 * @property {string[]} [keywords] Words in a group id/label that imply this type (used by the fixer).
 * @property {string} fill
 * @property {string} stroke
 */

/**
 * @typedef {Object} Framework
 * @property {string} id
 * @property {string} name
 * @property {string} url
 * @property {string} description
 */

/**
 * @typedef {Object} Finding
 * @property {string} id
 * @property {"pass" | "warn" | "fail" | "info"} status
 * @property {string} category
 * @property {string} message
 * @property {string} recommendation
 * @property {string} [source]
 * @property {string} [framework]
 * @property {string} [pillar]
 * @property {string[]} [nodes]
 * @property {string} [reference]
 */

/**
 * @typedef {Object} PillarCheck
 * @property {string} id
 * @property {string} pillar        reliability | security | cost | operations | performance
 * @property {string} title
 * @property {boolean} satisfied
 * @property {string[]} [nodes]
 * @property {string} recommendation
 * @property {string} [reference]
 * @property {string} [source]
 */

/**
 * @typedef {Object} ProviderPack
 * @property {string} id
 * @property {string} displayName
 * @property {string} description
 * @property {IconEntry[]} icons
 * @property {(icon: IconEntry) => string | undefined} loadIconSvg
 * @property {ServiceEntry[]} services
 * @property {GroupType[]} groupTypes
 * @property {Framework[]} frameworks
 * @property {{ mcpServer?: string, tools?: string[], sources: string[], topicHints: string[] }} [research]
 * @property {(service: string) => boolean} [matchesService]
 * @property {Array<[string, string[]]>} [tierKeywords]
 * @property {Array<[string, string[]]>} [capabilityKeywords] Capability id → keywords matched against label/service.
 * @property {Record<string, string[]>} [iconCapabilities] Icon id → capabilities an explicit icon implies.
 * @property {Array<{ keywords: string[], iconId: string }>} [keywordIcons]
 * @property {(diagram: import("../core/model.mjs").Diagram, ctx: RuleContext) => Finding[]} [validate]
 * @property {(diagram: import("../core/model.mjs").Diagram, ctx: RuleContext) => PillarCheck[]} [pillarChecks]
 */

/**
 * @typedef {Object} RuleContext
 * @property {Registry} registry
 * @property {Array<{ rule?: string, enabled?: boolean }>} [policies]
 * @property {string[]} [platforms]
 */

/**
 * @typedef {{ type: "image", uri: string, title?: string }} ShapeResult
 */

const DRAWIO_LIBRARY_URL = /^(?:https:\/\/(?:app|embed)\.diagrams\.net\/)?img\/lib\/[A-Za-z0-9_\-./()%]+\.svg$/;

/**
 * Accepts only draw.io built-in library images (as returned by the draw.io MCP search_shapes tool).
 * @param {string} url
 */
export function isAllowedLibraryUrl(url) {
  return DRAWIO_LIBRARY_URL.test(url) && !url.includes("..");
}

/** @param {string} url */
function libraryTitle(url) {
  const file = url.split("/").at(-1) ?? "";
  return normalizeText(decodeURIComponent(file.replace(/\.svg$/i, "")).replace(/_/g, " "));
}

/** @param {string} service */
function cleanServiceName(service) {
  return normalizeText(service.replace(/\s*\([^)]*\)/g, ""));
}

/**
 * @param {ProviderPack[]} packs  Order matters: earlier packs win ties. Put "generic" last.
 */
export function createRegistry(packs) {
  /** @type {Map<string, ProviderPack>} */
  const byId = new Map(packs.map((p) => [p.id, p]));
  /** @type {Map<string, Map<string, IconEntry>>} */
  const iconIndex = new Map();
  /** @type {Map<string, Map<string, IconEntry>>} */
  const iconTitleIndex = new Map();
  /** @type {Map<string, { pack: ProviderPack, service: ServiceEntry }>} */
  const serviceIndex = new Map();
  /** @type {Map<string, string>} */
  const uriCache = new Map();
  /** @type {Map<string, { provider: string, iconId: string }>} */
  const reverseUri = new Map();
  /** @type {Map<string, GroupType>} */
  const groupTypes = new Map();
  /** @type {Map<string, string[]>} "pack:iconId" → capabilities of services drawn with that icon */
  const iconCapabilities = new Map();

  for (const pack of packs) {
    const ids = new Map();
    const titles = new Map();
    for (const icon of pack.icons) {
      ids.set(icon.id, icon);
      for (const alias of icon.aliases ?? []) if (!ids.has(alias)) ids.set(alias, icon);
      const title = normalizeText(icon.title);
      if (title && !titles.has(title)) titles.set(title, icon);
    }
    iconIndex.set(pack.id, ids);
    iconTitleIndex.set(pack.id, titles);
    for (const service of pack.services) {
      for (const name of [service.name, ...(service.aliases ?? [])]) {
        const key = cleanServiceName(name);
        if (key && !serviceIndex.has(key)) serviceIndex.set(key, { pack, service });
      }
      if (service.iconId && service.capabilities?.length) {
        const key = `${pack.id}:${service.iconId}`;
        iconCapabilities.set(key, [...new Set([...(iconCapabilities.get(key) ?? []), ...service.capabilities])]);
      }
    }
    for (const [iconId, capabilities] of Object.entries(pack.iconCapabilities ?? {})) {
      const key = `${pack.id}:${iconId}`;
      iconCapabilities.set(key, [...new Set([...(iconCapabilities.get(key) ?? []), ...capabilities])]);
    }
    for (const groupType of pack.groupTypes) {
      if (!groupTypes.has(groupType.type)) groupTypes.set(groupType.type, groupType);
    }
  }

  /**
   * @param {string | undefined} provider
   * @param {string | undefined} iconId
   * @returns {{ pack: ProviderPack, icon: IconEntry } | undefined}
   */
  function findIcon(provider, iconId) {
    const id = str(iconId);
    if (!id) return undefined;
    const order = provider && byId.has(provider) ? [byId.get(provider), ...packs.filter((p) => p.id !== provider)] : packs;
    for (const pack of order) {
      const icon = iconIndex.get(pack.id)?.get(id);
      if (icon) return { pack, icon };
    }
    return undefined;
  }

  /**
   * @param {ProviderPack} pack
   * @param {IconEntry} icon
   */
  function iconUri(pack, icon) {
    const key = `${pack.id}:${icon.id}`;
    const cached = uriCache.get(key);
    if (cached) return cached;
    const svg = pack.loadIconSvg(icon);
    if (!svg) return undefined;
    // URL-encoded, not base64: draw.io splits styles on ";" and base64 data URIs contain one.
    const uri = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    uriCache.set(key, uri);
    if (!reverseUri.has(uri)) reverseUri.set(uri, { provider: pack.id, iconId: icon.id });
    return uri;
  }

  /**
   * @param {string | undefined} name
   * @returns {{ pack: ProviderPack, service: ServiceEntry } | undefined}
   */
  function findService(name) {
    const key = cleanServiceName(str(name));
    if (!key) return undefined;
    return serviceIndex.get(key);
  }

  /** @param {import("../core/model.mjs").DiagramNode} node */
  function inferProvider(node) {
    if (node.provider && byId.has(node.provider)) return node.provider;
    if (node.iconId) {
      const owners = packs.filter((p) => iconIndex.get(p.id)?.has(/** @type {string} */ (node.iconId)));
      if (owners.length === 1) return owners[0].id;
    }
    const svc = findService(node.service);
    if (svc) return svc.pack.id;
    if (node.service) {
      const owner = packs.find((p) => p.matchesService?.(/** @type {string} */ (node.service)));
      if (owner) return owner.id;
    }
    return undefined;
  }

  /**
   * Resolve the icon for a node: pack icon → service icon → allow-listed library URL → generic keywords.
   * @param {import("../core/model.mjs").DiagramNode} node
   * @returns {ShapeResult | undefined}
   */
  function resolveShape(node) {
    const direct = findIcon(node.provider, node.iconId);
    if (direct) {
      const uri = iconUri(direct.pack, direct.icon);
      if (uri) return { type: "image", uri, title: direct.icon.title };
    }
    const svc = findService(node.service);
    if (svc?.service.iconId) {
      const found = findIcon(svc.pack.id, svc.service.iconId);
      if (found) {
        const uri = iconUri(found.pack, found.icon);
        if (uri) return { type: "image", uri, title: found.icon.title };
      }
    }
    if (node.iconUrl && isAllowedLibraryUrl(node.iconUrl)) {
      return { type: "image", uri: node.iconUrl };
    }
    if (!node.service || !(packs.some((p) => p.matchesService?.(/** @type {string} */ (node.service))))) {
      const text = normalizeText(`${node.label ?? ""} ${node.service ?? ""}`);
      for (const pack of packs) {
        for (const entry of pack.keywordIcons ?? []) {
          if (entry.keywords.some((kw) => ` ${text} `.includes(` ${kw} `))) {
            const found = findIcon(pack.id, entry.iconId);
            if (found) {
              const uri = iconUri(found.pack, found.icon);
              if (uri) return { type: "image", uri, title: found.icon.title };
            }
          }
        }
      }
    }
    return undefined;
  }

  /**
   * Map an image reference found in an edited draw.io diagram back to a pack icon.
   * @param {string} image
   * @returns {{ provider: string, iconId: string } | undefined}
   */
  function reverseIcon(image) {
    if (!image) return undefined;
    if (image.startsWith("data:")) {
      if (reverseUri.size === 0) for (const pack of packs) for (const icon of pack.icons) iconUri(pack, icon);
      return reverseUri.get(image);
    }
    if (isAllowedLibraryUrl(image)) {
      const title = libraryTitle(image);
      for (const pack of packs) {
        const icon = iconTitleIndex.get(pack.id)?.get(title);
        if (icon) return { provider: pack.id, iconId: icon.id };
      }
    }
    return undefined;
  }

  /** @param {import("../core/model.mjs").DiagramNode} node */
  function serviceOf(node) {
    return findService(node.service) ?? findService(node.label);
  }

  /**
   * Category used for colors and semantic ordering when a node has no tier.
   * @param {import("../core/model.mjs").DiagramNode} node
   */
  function categoryOf(node) {
    const svc = serviceOf(node);
    if (svc) return svc.service.category;
    const found = findIcon(node.provider, node.iconId);
    return found ? normalizeText(found.icon.category) : undefined;
  }

  /**
   * Infer a tier from service metadata or pack keywords. Returns undefined when unknown.
   * @param {import("../core/model.mjs").DiagramNode} node
   */
  function inferTier(node) {
    const svc = serviceOf(node);
    if (svc && VALID_TIERS.has(svc.service.tier)) return svc.service.tier;
    const text = ` ${normalizeText(`${node.service ?? ""} ${node.label ?? ""}`)} `;
    for (const pack of packs) {
      for (const [tier, keywords] of pack.tierKeywords ?? []) {
        if (keywords.some((kw) => text.includes(` ${kw} `))) return tier;
      }
    }
    return undefined;
  }

  /**
   * Capabilities a node provides: from its service entry, from its explicit icon, and (only when
   * neither identifies a known component) from pack capability keywords matched against its label
   * and service. Entry points that declare a WAF policy or WAF SKU also protect ingress.
   * @param {import("../core/model.mjs").DiagramNode} node
   * @returns {Set<string>}
   */
  function capabilitiesOf(node) {
    /** @type {Set<string>} */
    const caps = new Set();
    const svc = serviceOf(node);
    for (const cap of svc?.service.capabilities ?? []) caps.add(cap);
    const icon = findIcon(node.provider, node.iconId);
    const iconCaps = icon ? iconCapabilities.get(`${icon.pack.id}:${icon.icon.id}`) : undefined;
    for (const cap of iconCaps ?? []) caps.add(cap);
    if (!svc && !iconCaps) {
      const text = ` ${normalizeText(`${node.label ?? ""} ${node.service ?? ""}`)} `;
      for (const pack of packs) {
        for (const [cap, keywords] of pack.capabilityKeywords ?? []) {
          if (!caps.has(cap) && keywords.some((kw) => text.includes(` ${kw} `))) caps.add(cap);
        }
      }
    }
    const props = node.properties ?? {};
    // An explicit waf/wafPolicy setting decides (negative values such as "none" or "disabled" mean no
    // WAF); the SKU only counts when neither is set.
    const declared = [props.waf, props.wafPolicy].filter((value) => str(value) !== "");
    const wafEnabled = declared.length > 0 ? declared.some((value) => isAffirmative(value)) : /waf/i.test(str(props.sku));
    if (caps.has("entry-point") && wafEnabled) {
      caps.add("ingress-protection");
      caps.add("web-application-firewall");
    }
    return caps;
  }

  /**
   * Platforms a node belongs to: its provider, the only pack owning its icon id, and the pack owning
   * its service (so an Azure service drawn with a generic icon still activates the Azure pack).
   * @param {import("../core/model.mjs").DiagramNode} node
   * @returns {Set<string>}
   */
  function platformsOf(node) {
    /** @type {Set<string>} */
    const ids = new Set();
    const provider = inferProvider(node);
    if (provider) ids.add(provider);
    // An icon identifies a platform only when exactly one pack owns its id: shared ids such as
    // "users" or "browser" exist in several packs and say nothing about the platform.
    if (node.iconId) {
      const owners = packs.filter((p) => iconIndex.get(p.id)?.has(/** @type {string} */ (node.iconId)));
      if (owners.length === 1) ids.add(owners[0].id);
    }
    const svc = findService(node.service);
    if (svc) ids.add(svc.pack.id);
    else if (node.service) for (const pack of packs) if (pack.matchesService?.(/** @type {string} */ (node.service))) ids.add(pack.id);
    return ids;
  }

  /** @param {string | undefined} type */
  function groupType(type) {
    return type ? groupTypes.get(type) : undefined;
  }

  /**
   * Infer a group type from the words in a group's id and label (e.g. "prod-vnet" → "vnet").
   * Earlier packs win, so a platform pack's specific type beats the generic "network".
   * @param {{ id: string, label: string }} group
   * @returns {string | undefined}
   */
  function inferGroupType(group) {
    const text = ` ${normalizeText(`${group.id} ${group.label}`)} `;
    for (const pack of packs) {
      for (const gt of pack.groupTypes) {
        if ((gt.keywords ?? []).some((kw) => text.includes(` ${kw} `))) return gt.type;
      }
    }
    return undefined;
  }

  /** @param {{ id: string, label: string, type?: string }} group */
  function isNetworkGroup(group) {
    const gt = groupType(group.type) ?? groupType(inferGroupType(group));
    if (gt) return Boolean(gt.network);
    return /\b(vnet|vpc|virtual network|network|subnet)\b/.test(`${group.type ?? ""} ${group.id} ${group.label}`.toLowerCase());
  }

  /**
   * Packs that apply to a design: referenced by any node or listed in the target platforms.
   * The generic pack is never "active" for framework purposes.
   * @param {import("../core/model.mjs").Diagram | null | undefined} diagram
   * @param {string[]} [platforms]
   * @returns {ProviderPack[]}
   */
  function activePacks(diagram, platforms = []) {
    const ids = new Set(platforms.map((p) => String(p).toLowerCase()));
    for (const node of diagram?.nodes ?? []) {
      if (node && typeof node === "object") for (const id of platformsOf(node)) ids.add(id);
    }
    return packs.filter((p) => p.id !== "generic" && ids.has(p.id));
  }

  /**
   * @param {string} query
   * @param {{ provider?: string, limit?: number, curatedOnly?: boolean }} [options]
   */
  function searchIcons(query, options = {}) {
    const terms = normalizeText(query).split(" ").filter(Boolean);
    const limit = options.limit ?? 25;
    /** @type {Array<{ provider: string, iconId: string, title: string, category: string, curated: boolean, score: number }>} */
    const results = [];
    for (const pack of packs) {
      if (options.provider && pack.id !== options.provider) continue;
      for (const icon of pack.icons) {
        if (options.curatedOnly && !icon.curated) continue;
        const haystack = normalizeText(`${icon.id} ${icon.title} ${icon.category} ${(icon.aliases ?? []).join(" ")}`);
        const hits = terms.filter((t) => haystack.includes(t)).length;
        if (terms.length > 0 && hits === 0) continue;
        results.push({
          provider: pack.id,
          iconId: icon.id,
          title: icon.title,
          category: icon.category,
          curated: Boolean(icon.curated),
          score: hits * 10 + (icon.curated ? 5 : 0) + (terms.length > 0 && normalizeText(icon.title) === terms.join(" ") ? 20 : 0),
        });
      }
    }
    results.sort((a, b) => b.score - a.score || a.iconId.localeCompare(b.iconId));
    return results.slice(0, limit).map(({ score: _score, ...rest }) => rest);
  }

  function describe() {
    return packs.map((pack) => ({
      id: pack.id,
      displayName: pack.displayName,
      description: pack.description,
      frameworks: pack.frameworks,
      groupTypes: pack.groupTypes.map((g) => ({ type: g.type, label: g.label, network: Boolean(g.network) })),
      serviceCount: pack.services.length,
      iconCount: pack.icons.length,
      curatedIconCount: pack.icons.filter((i) => i.curated).length,
      research: pack.research ?? null,
    }));
  }

  return {
    packs,
    /** @param {string} id */
    get: (id) => byId.get(id),
    findIcon,
    iconUri,
    findService,
    inferProvider,
    resolveShape,
    reverseIcon,
    categoryOf,
    inferTier,
    groupType,
    inferGroupType,
    isNetworkGroup,
    capabilitiesOf,
    platformsOf,
    activePacks,
    serviceOf,
    searchIcons,
    describe,
    isAllowedLibraryUrl,
  };
}

/** @typedef {ReturnType<typeof createRegistry>} Registry */
