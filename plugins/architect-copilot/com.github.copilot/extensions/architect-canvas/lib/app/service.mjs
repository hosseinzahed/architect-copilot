// @ts-check
// Design service: the operations behind the architect_* tools and the canvas endpoints. It owns the
// model.json lifecycle (versions, status, user edits, clarifications) and calls the deterministic
// core engine. Every method takes a validated slug and returns plain JSON-serializable data.
import { assessArchitecture, validateArchitecture } from "../core/assess.mjs";
import { CAPABILITIES } from "../core/capabilities.mjs";
import { drawioShareUrl, generateDrawioXml, toMxFile } from "../core/drawio.mjs";
import { fixDiagram } from "../core/fix.mjs";
import { withLayoutMetadata } from "../core/layout.mjs";
import { normalizeDiagram, TIERS } from "../core/model.mjs";
import { applyDiagramPatch, summarizePatchOperations } from "../core/patch.mjs";
import { sequenceMarkdown } from "../core/sequence.mjs";
import { diffEditorCells, mergeSummaries } from "../core/sync.mjs";
import { isObject, slugify, str } from "../core/util.mjs";
import { ARTIFACTS, assertSlug, isValidSlug } from "./store.mjs";

export const SCHEMA_VERSION = 1;
export const STATUSES = /** @type {const} */ (["draft", "clarifying", "designed", "approved", "published"]);
const MAX_XML_BYTES = 12 * 1024 * 1024;
const MAX_QUESTIONS = 6;

export class ServiceError extends Error {
  /**
   * @param {string} message
   * @param {Record<string, unknown>} [data]
   */
  constructor(message, data) {
    super(message);
    this.name = "ServiceError";
    this.data = data;
  }
}

/** @param {unknown} value */
function stringList(value) {
  return Array.isArray(value) ? value.map((v) => str(v)).filter(Boolean).slice(0, 50) : [];
}

/** @param {unknown} raw */
function cleanRequirements(raw) {
  const r = isObject(raw) ? raw : {};
  return {
    functional: stringList(r.functional),
    nonFunctional: stringList(r.nonFunctional),
    constraints: stringList(r.constraints),
    assumptions: stringList(r.assumptions),
  };
}

/** @param {unknown} raw */
function cleanSource(raw) {
  if (!isObject(raw)) return { type: "prompt" };
  if (raw.type === "issue" || raw.number) {
    /** @type {Record<string, any>} */
    const source = { type: "issue" };
    if (str(raw.repo)) source.repo = str(raw.repo);
    if (Number.isInteger(Number(raw.number)) && Number(raw.number) > 0) source.number = Number(raw.number);
    if (str(raw.url)) source.url = str(raw.url);
    if (str(raw.title)) source.title = str(raw.title).slice(0, 300);
    return source;
  }
  return str(raw.text) ? { type: "prompt", text: str(raw.text).slice(0, 4000) } : { type: "prompt" };
}

/** @param {unknown} raw */
function cleanCitations(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isObject)
    .map((c) => ({ title: str(c.title).slice(0, 300), url: str(c.url) }))
    .filter((c) => /^https:\/\//.test(c.url))
    .slice(0, 100);
}

/**
 * @param {unknown} raw
 * @returns {Array<{ id: string, question: string, type: "choice" | "multi" | "text", options?: string[], required: boolean, allowOther?: boolean, placeholder?: string, help?: string }>}
 */
export function cleanQuestions(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw new ServiceError("ask_questions needs 1-6 questions");
  if (raw.length > MAX_QUESTIONS) throw new ServiceError(`Ask at most ${MAX_QUESTIONS} questions at a time (2-5 is best)`);
  const used = new Set();
  return raw.map((q, i) => {
    if (!isObject(q) || !str(q.question)) throw new ServiceError(`Question ${i + 1} needs a question text`);
    let id = slugify(str(q.id)) || `q${i + 1}`;
    if (used.has(id)) id = `${id}-${i + 1}`;
    used.add(id);
    const type = q.type === "multi" || q.type === "text" ? q.type : "choice";
    const options = stringList(q.options).slice(0, 12);
    if (type !== "text" && options.length < 2) throw new ServiceError(`Question "${str(q.question)}" is a ${type} question and needs at least 2 options`);
    /** @type {any} */
    const out = { id, question: str(q.question).slice(0, 500), type, required: q.required !== false };
    if (type !== "text") out.options = options;
    if (type !== "text" && q.allowOther) out.allowOther = true;
    if (str(q.placeholder)) out.placeholder = str(q.placeholder).slice(0, 200);
    if (str(q.help)) out.help = str(q.help).slice(0, 500);
    return out;
  });
}

/**
 * @param {import("./store.mjs").DesignStore} store
 * @param {import("../providers/registry.mjs").Registry} registry
 */
export function createDesignService(store, registry) {
  const now = () => new Date().toISOString();

  /** @param {string} slug */
  async function load(slug) {
    assertSlug(slug);
    const model = await store.readModel(slug);
    if (!model) throw new ServiceError(`Design "${slug}" does not exist. Call architect_create_design first or architect_list_designs to find it.`);
    return model;
  }

  /** @param {any} model */
  function platformsOf(model) {
    return Array.isArray(model.platforms) ? model.platforms : [];
  }

  /**
   * @param {any} diagram
   * @param {{ highlight?: Iterable<string> }} [options]
   */
  function renderXml(diagram, options = {}) {
    const d = diagram ?? { title: "", nodes: [], connections: [] };
    return toMxFile(generateDrawioXml(d, { registry, highlight: options.highlight }), d.title || "Architecture");
  }

  /**
   * Persist a new diagram version.
   * @param {any} model
   * @param {any} diagram
   * @param {{ by: "agent" | "user", summary: string[], xml?: string, origin?: string, bump?: boolean }} meta
   */
  async function commitDiagram(model, diagram, meta) {
    const bump = meta.bump !== false;
    if (bump) model.version = (model.version ?? 0) + 1;
    model.diagram = diagram;
    model.updatedAt = now();
    if (meta.by === "agent") {
      model.agentVersion = model.version;
      model.userEdits = null;
      model.sync = { cellIds: {} };
      model.status = "designed";
    } else if (bump) {
      model.userEdits = {
        sinceVersion: model.agentVersion ?? 0,
        summary: mergeSummaries(model.userEdits?.summary ?? [], meta.summary).slice(-40),
        updatedAt: model.updatedAt,
      };
      if (model.status === "approved" || model.status === "published") model.status = "designed";
    }
    const xml = meta.xml ?? renderXml(diagram);
    await store.writeArtifact(model.slug, ARTIFACTS.drawio, xml, { emit: false });
    if (bump) {
      // cellIds map user-created editor cells to model ids; restoring the XML needs them too.
      const cellIds = model.sync?.cellIds && Object.keys(model.sync.cellIds).length ? model.sync.cellIds : undefined;
      await store.saveVersion(model.slug, { version: model.version, by: meta.by, summary: meta.summary, createdAt: model.updatedAt, diagram, xml, ...(cellIds ? { cellIds } : {}) });
    }
    await store.writeModel(model, { kinds: ["model", ARTIFACTS.drawio], origin: meta.origin });
    return model;
  }

  /**
   * @param {any} diagram
   * @param {any} model
   * @param {any[]} policies
   */
  function quickValidation(diagram, model, policies) {
    const result = validateArchitecture(diagram, { registry, policies, platforms: platformsOf(model) });
    const issues = result.findings
      .filter((f) => f.status === "fail" || f.status === "warn")
      .sort((a, b) => (a.status === b.status ? 0 : a.status === "fail" ? -1 : 1))
      .slice(0, 12)
      .map((f) => `${f.status.toUpperCase()} [${f.category}] ${f.message}`);
    return { status: result.status, counts: result.counts, issues };
  }

  /**
   * Policies for validation feedback: an invalid policies.json is reported, not fatal.
   * @returns {Promise<{ policies: any[], error: string | null }>}
   */
  function readPoliciesSafe() {
    return store.readPoliciesResult();
  }

  /** Policies for assessments and saving: an invalid policies.json stops the operation. */
  async function readPoliciesStrict() {
    const { policies, error } = await store.readPoliciesResult();
    if (error) throw new ServiceError(`Governance policies could not be read: ${error}`);
    return policies;
  }

  /**
   * @param {any} diagram
   * @param {any} model
   * @param {{ policies: any[], error: string | null }} read
   */
  function validationWithPolicies(diagram, model, read) {
    const result = quickValidation(diagram, model, read.policies);
    if (read.error) result.issues.unshift(`FAIL [Policies] ${read.error} Team policies were not checked.`);
    return result;
  }

  /** @param {any} model */
  function diagramStats(model) {
    const d = model.diagram;
    return d ? { nodes: d.nodes.length, connections: d.connections.length, groups: d.groups?.length ?? 0 } : null;
  }

  const service = {
    store,
    registry,
    renderXml,

    /**
     * @param {Record<string, any>} args
     */
    async createDesign(args) {
      const title = str(args.title);
      if (!title) throw new ServiceError("title is required");
      const source = cleanSource(args.source);
      if (source.type === "issue" && source.repo && source.number) {
        const existing = await store.findByIssue(source.repo, source.number);
        if (existing) {
          return { slug: existing.slug, created: false, resumed: true, status: existing.status, version: existing.version, path: store.relative(store.designDir(existing.slug)) };
        }
      }
      let slug = str(args.slug) ? str(args.slug) : slugify(source.type === "issue" && source.number ? `${title}-${source.number}` : title);
      if (!isValidSlug(slug)) slug = slugify(slug) || "design";
      if (await store.exists(slug)) {
        if (str(args.slug)) {
          const existing = await store.readModel(slug);
          return { slug, created: false, resumed: true, status: existing?.status, version: existing?.version, path: store.relative(store.designDir(slug)) };
        }
        let n = 2;
        while (await store.exists(`${slug}-${n}`)) n++;
        slug = `${slug}-${n}`;
      }
      const platforms = stringList(args.platforms).map((p) => p.toLowerCase());
      const model = {
        schemaVersion: SCHEMA_VERSION,
        slug,
        title,
        summary: str(args.summary).slice(0, 2000) || undefined,
        status: "draft",
        version: 0,
        agentVersion: 0,
        source,
        platforms,
        requirements: cleanRequirements(args.requirements),
        clarifications: [],
        diagram: null,
        citations: [],
        assessment: null,
        userEdits: null,
        sync: { cellIds: {} },
        approval: null,
        publish: null,
        createdAt: now(),
        updatedAt: now(),
      };
      await store.writeModel(model, { kinds: ["model"] });
      const known = new Set(registry.packs.map((p) => p.id));
      const unsupported = platforms.filter((p) => !known.has(p));
      return {
        slug,
        created: true,
        status: model.status,
        version: 0,
        path: store.relative(store.designDir(slug)),
        ...(unsupported.length > 0
          ? { notice: `No provider pack for ${unsupported.join(", ")} yet: use generic shapes and checks, and tell the user deep support is Azure-only in this version.` }
          : {}),
      };
    },

    /**
     * @param {Record<string, any>} args
     */
    async updateDesign(args) {
      const model = await load(args.slug);
      /** @type {string[]} */
      const changed = [];
      if (str(args.title)) {
        model.title = str(args.title);
        changed.push("title");
      }
      if (args.summary !== undefined) {
        model.summary = str(args.summary).slice(0, 2000) || undefined;
        changed.push("summary");
      }
      if (args.status !== undefined) {
        if (!STATUSES.includes(args.status)) throw new ServiceError(`status must be one of ${STATUSES.join(", ")}`);
        model.status = args.status;
        changed.push("status");
      }
      if (args.platforms !== undefined) {
        model.platforms = stringList(args.platforms).map((p) => p.toLowerCase());
        changed.push("platforms");
      }
      if (args.requirements !== undefined) {
        model.requirements = cleanRequirements(args.requirements);
        changed.push("requirements");
      }
      if (args.citations !== undefined) {
        const merged = [...(model.citations ?? []), ...cleanCitations(args.citations)];
        model.citations = [...new Map(merged.map((c) => [c.url, c])).values()];
        changed.push("citations");
      }
      if (args.source !== undefined) {
        model.source = cleanSource(args.source);
        changed.push("source");
      }
      if (isObject(args.publish)) {
        model.publish = { ...(model.publish ?? {}), ...Object.fromEntries(["branch", "prUrl", "commentUrl"].filter((k) => str(args.publish[k])).map((k) => [k, str(args.publish[k])])), publishedAt: now() };
        changed.push("publish");
      }
      if (changed.length === 0) throw new ServiceError("Nothing to update");
      model.updatedAt = now();
      await store.writeModel(model, { kinds: ["model"] });
      return { slug: model.slug, updated: changed, status: model.status, version: model.version };
    },

    /**
     * @param {string} slug
     * @param {{ includeDiagram?: boolean }} [options]
     */
    async getState(slug, options = {}) {
      const model = await load(slug);
      const read = await readPoliciesSafe();
      const policies = read.policies.filter((p) => p && p.enabled !== false);
      const files = await store.artifactStatus(slug);
      return {
        slug: model.slug,
        title: model.title,
        summary: model.summary,
        status: model.status,
        version: model.version,
        agentVersion: model.agentVersion,
        source: model.source,
        platforms: model.platforms,
        requirements: model.requirements,
        clarifications: (model.clarifications ?? []).map((/** @type {any} */ c) => ({
          status: c.status,
          questions: c.questions.map((/** @type {any} */ q) => ({ id: q.id, question: q.question, answer: c.answers?.[q.id] ?? null })),
        })),
        userEdits: model.userEdits,
        diagramStats: diagramStats(model),
        ...(options.includeDiagram !== false && model.diagram ? { diagram: stripLayout(model.diagram) } : {}),
        assessment: model.assessment ? { status: model.assessment.status, counts: model.assessment.counts, version: model.assessment.version } : null,
        citations: model.citations?.length ?? 0,
        approval: model.approval,
        publish: model.publish,
        policies,
        ...(read.error ? { policiesError: read.error } : {}),
        files,
      };
    },

    async listDesigns() {
      const models = await store.list();
      return models.map((m) => ({
        slug: m.slug,
        title: m.title,
        status: m.status,
        version: m.version,
        source: m.source?.type === "issue" ? `${m.source.repo ?? ""}#${m.source.number ?? ""}` : "prompt",
        platforms: m.platforms,
        updatedAt: m.updatedAt,
      }));
    },

    /**
     * @param {{ provider?: string, query?: string, limit?: number, curatedOnly?: boolean }} args
     */
    listProviders(args = {}) {
      if (str(args.query) || str(args.provider)) {
        const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 100);
        return {
          icons: registry.searchIcons(str(args.query), { provider: str(args.provider) || undefined, limit, curatedOnly: Boolean(args.curatedOnly) }),
          hint: "Use provider + iconId exactly as listed. Not found? Use the draw.io MCP search_shapes tool and set iconUrl to the returned img/lib/... path.",
        };
      }
      return {
        packs: registry.describe().map((p) => ({
          ...p,
          curatedIcons: Object.fromEntries(
            Object.entries(
              (registry.get(p.id)?.icons ?? [])
                .filter((i) => i.curated)
                .reduce((/** @type {Record<string, string[]>} */ acc, i) => {
                  (acc[i.category] ??= []).push(i.id);
                  return acc;
                }, {}),
            ),
          ),
        })),
        tiers: TIERS,
        capabilities: CAPABILITIES,
        nodeProperties: ["name", "sku", "region", "zones", "redundancy", "identity", "publicNetworkAccess", "waf", "autoscale", "backup", "notes"],
      };
    },

    /**
     * @param {string} slug
     * @param {unknown} rawDiagram
     * @param {{ keepLayout?: boolean }} [options]
     */
    async renderDiagram(slug, rawDiagram, options = {}) {
      const model = await load(slug);
      const normalized = normalizeDiagram(rawDiagram, registry);
      if (normalized.nodes.length === 0) throw new ServiceError("The diagram has no valid nodes (each node needs id, label and tier).");
      if (!normalized.title) normalized.title = model.title;
      const fixed = fixDiagram(normalized, { registry, resetLayout: true });
      const laidOut = withLayoutMetadata(/** @type {any} */ (fixed.data), options.keepLayout ? model.diagram : null, registry);
      const policies = await readPoliciesSafe();
      await commitDiagram(model, laidOut, { by: "agent", summary: [`Rendered ${laidOut.nodes.length} nodes`] });
      return {
        slug,
        version: model.version,
        status: model.status,
        stats: diagramStats(model),
        fixes: fixed.issues.length > 0 ? fixed.fixes.filter((f) => !/layout/i.test(f)) : [],
        validation: validationWithPolicies(laidOut, model, policies),
        file: store.relative(store.artifactPath(slug, ARTIFACTS.drawio)),
      };
    },

    /**
     * @param {string} slug
     * @param {number | undefined} baseVersion
     * @param {unknown[]} operations
     */
    async patchDiagram(slug, baseVersion, operations) {
      const model = await load(slug);
      if (!model.diagram) throw new ServiceError("This design has no diagram yet. Call architect_render_diagram first.");
      if (baseVersion != null && Number(baseVersion) !== model.version) {
        throw new ServiceError(
          `Version conflict: you patched version ${baseVersion} but the design is at version ${model.version}${model.userEdits ? " (the user edited it in the canvas)" : ""}. Call architect_get_state, then patch the latest version.`,
          { version: model.version, userEdits: model.userEdits },
        );
      }
      const result = applyDiagramPatch(model.diagram, operations, { currentVersion: model.version, baseVersion: baseVersion ?? model.version });
      if (!result.ok) throw new ServiceError(/** @type {{ error: string }} */ (result).error);
      const fixed = fixDiagram(result.data, { registry, resetLayout: false });
      const laidOut = withLayoutMetadata(/** @type {any} */ (fixed.data), model.diagram, registry);
      const summary = summarizePatchOperations(operations, { currentData: model.diagram, updatedData: laidOut, maxLines: 12 });
      const policies = await readPoliciesSafe();
      await commitDiagram(model, laidOut, { by: "agent", summary });
      return {
        slug,
        version: model.version,
        status: model.status,
        changes: summary,
        fixes: fixed.fixes,
        stats: diagramStats(model),
        validation: validationWithPolicies(laidOut, model, policies),
      };
    },

    /**
     * @param {string} slug
     * @param {{ focus?: string, by?: "agent" | "user" }} [options]
     */
    async fixDiagram(slug, options = {}) {
      const model = await load(slug);
      if (!model.diagram) throw new ServiceError("This design has no diagram yet. Call architect_render_diagram first.");
      const fixed = fixDiagram(model.diagram, { registry, focus: options.focus, resetLayout: true });
      const laidOut = withLayoutMetadata(/** @type {any} */ (fixed.data), null, registry);
      await commitDiagram(model, laidOut, { by: options.by ?? "agent", summary: ["Fixed layout", ...fixed.fixes.slice(0, 8)] });
      return { slug, version: model.version, status: fixed.status, summary: fixed.summary, issues: fixed.issues, fixes: fixed.fixes };
    },

    /**
     * @param {string} slug
     * @param {{ focus?: string }} [options]
     */
    async assess(slug, options = {}) {
      const model = await load(slug);
      if (!model.diagram) throw new ServiceError("This design has no diagram yet. Call architect_render_diagram first.");
      const policies = await readPoliciesStrict();
      const result = assessArchitecture(model.diagram, {
        registry,
        policies,
        platforms: platformsOf(model),
        title: model.title,
        version: model.version,
        focus: options.focus,
      });
      const file = await store.writeArtifact(slug, ARTIFACTS.assessment, result.markdown, { emit: false });
      model.assessment = {
        status: result.status,
        counts: result.counts,
        version: model.version,
        generatedAt: now(),
        packs: result.packs,
        pillars: result.pillars.map((fw) => ({
          framework: fw.framework,
          name: fw.name,
          url: fw.url,
          pillars: fw.pillars.map((p) => ({ id: p.id, name: p.name, score: p.score, satisfied: p.satisfied, total: p.total })),
        })),
        findings: result.findings,
      };
      model.updatedAt = now();
      await store.writeModel(model, { kinds: ["model", ARTIFACTS.assessment] });
      return {
        slug,
        version: model.version,
        status: result.status,
        counts: result.counts,
        frameworks: model.assessment.pillars.map((/** @type {any} */ fw) => ({
          name: fw.name,
          scores: Object.fromEntries(fw.pillars.map((/** @type {any} */ p) => [p.id, p.score])),
        })),
        failures: result.findings.filter((f) => f.status === "fail").map(compactFinding),
        warnings: result.findings.filter((f) => f.status === "warn").map(compactFinding),
        review: result.findings.filter((f) => f.status === "info").map(compactFinding),
        file: store.relative(file),
      };
    },

    /**
     * @param {string} slug
     * @param {{ title?: string }} [options]
     */
    async sequence(slug, options = {}) {
      const model = await load(slug);
      const markdown = sequenceMarkdown(model.diagram, { title: options.title, version: model.version });
      if (!markdown) throw new ServiceError("This design has no diagram yet. Call architect_render_diagram first.");
      const file = await store.writeArtifact(slug, ARTIFACTS.sequence, markdown);
      return { slug, version: model.version, file: store.relative(file), markdown };
    },

    /**
     * Apply edits the user made in the draw.io editor.
     * @param {string} slug
     * @param {{ baseVersion: number, cells: any[], xml?: string, origin?: string }} edit The page skips
     *   autosaves that only re-serialize the diagram it just loaded, so an unchanged model with
     *   different XML is a formatting edit.
     */
    async applyUserEdit(slug, edit) {
      const model = await load(slug);
      if (!model.diagram) throw new ServiceError("No diagram to edit yet");
      if (Number(edit.baseVersion) !== model.version) {
        return { conflict: true, changed: false, version: model.version };
      }
      if (!Array.isArray(edit.cells)) throw new ServiceError("cells must be an array");
      const xml = typeof edit.xml === "string" && edit.xml.length < MAX_XML_BYTES && /^\s*<(mxfile|mxGraphModel)\b/.test(edit.xml) ? edit.xml : undefined;
      const result = diffEditorCells(model.diagram, edit.cells, { registry, cellIds: model.sync?.cellIds });
      if (!result.changed) {
        // Formatting-only edits (colors, waypoints, styles) don't change the model but must persist.
        if (xml && xml !== (await store.readArtifact(slug, ARTIFACTS.drawio))) {
          await store.writeArtifact(slug, ARTIFACTS.drawio, xml, { emit: false });
          return { changed: false, formatted: true, version: model.version };
        }
        return { changed: false, version: model.version };
      }
      model.sync = { cellIds: result.cellIds };
      if (!result.structural) {
        await commitDiagram(model, result.diagram, { by: "user", summary: result.summary, xml, origin: edit.origin, bump: false });
        return { changed: true, structural: false, version: model.version, summary: result.summary };
      }
      await commitDiagram(model, result.diagram, { by: "user", summary: result.summary, xml, origin: edit.origin });
      return { changed: true, structural: true, version: model.version, summary: result.summary };
    },

    /**
     * @param {string} slug
     * @param {number} version
     */
    async restoreVersion(slug, version) {
      const model = await load(slug);
      const snapshot = await store.readVersion(slug, version);
      if (!snapshot?.diagram) throw new ServiceError(`Version ${version} is not available in this session`);
      // The snapshot XML may contain user-created cells; restore their id mapping with it.
      model.sync = { cellIds: snapshot.xml && isObject(snapshot.cellIds) ? snapshot.cellIds : {} };
      await commitDiagram(model, snapshot.diagram, { by: "user", summary: [`Restored version ${version}`], xml: snapshot.xml });
      return { slug, version: model.version, restored: version };
    },

    /**
     * @param {string} slug
     * @param {{ intro?: string, questions: unknown }} args
     */
    async askQuestions(slug, args) {
      const model = await load(slug);
      const questions = cleanQuestions(args.questions);
      // Round numbers are never reused (a replaced pending round keeps its number retired), so a
      // round number identifies one round.
      const previous = model.clarifications ?? [];
      const round = Math.max(0, previous.length, ...previous.map((/** @type {any} */ c) => Number(c.round) || 0)) + 1;
      model.clarifications = [
        ...previous.filter((/** @type {any} */ c) => c.status === "answered"),
        { round, intro: str(args.intro).slice(0, 1000) || undefined, questions, status: "pending", askedAt: now(), answers: null },
      ];
      if (model.status === "draft") model.status = "clarifying";
      model.updatedAt = now();
      await store.writeModel(model, { kinds: ["model", "questions"] });
      return { slug, questions: questions.length, status: model.status };
    },

    /**
     * @param {string} slug
     * @param {Record<string, unknown>} answers
     */
    async answerQuestions(slug, answers) {
      const model = await load(slug);
      const round = (model.clarifications ?? []).find((/** @type {any} */ c) => c.status === "pending");
      if (!round) throw new ServiceError("There are no pending questions");
      /** @type {Record<string, string | string[]>} */
      const clean = {};
      /** @type {string[]} */
      const missing = [];
      for (const q of round.questions) {
        const raw = isObject(answers) ? answers[q.id] : undefined;
        if (q.type === "multi") {
          const list = stringList(raw).map((v) => v.slice(0, 500));
          if (list.length > 0) clean[q.id] = list;
        } else if (str(raw)) {
          clean[q.id] = str(raw).slice(0, 2000);
        }
        if (q.required && clean[q.id] === undefined) missing.push(q.question);
      }
      if (missing.length > 0) throw new ServiceError(`Please answer: ${missing.join("; ")}`);
      round.answers = clean;
      round.status = "answered";
      round.answeredAt = now();
      model.updatedAt = now();
      await store.writeModel(model, { kinds: ["model", "questions"] });
      return { round, title: model.title };
    },

    /**
     * Return an answered round to pending (its answers could not be delivered to the agent).
     * @param {string} slug
     * @param {number} roundNumber
     */
    async reopenQuestions(slug, roundNumber) {
      const model = await load(slug);
      const round = (model.clarifications ?? []).findLast((/** @type {any} */ c) => c.round === roundNumber && c.status === "answered");
      if (!round) return { reopened: false };
      round.status = "pending";
      delete round.answeredAt;
      model.updatedAt = now();
      await store.writeModel(model, { kinds: ["model", "questions"] });
      return { reopened: true };
    },

    /**
     * @param {string} slug
     * @param {{ version?: number }} [options] The version the user reviewed; approval fails if the
     *   design has moved on since.
     */
    async approve(slug, options = {}) {
      const status = "approved";
      const model = await load(slug);
      if (!model.diagram) throw new ServiceError("There is no diagram to approve yet");
      if (options.version != null && Number(options.version) !== model.version) {
        throw new ServiceError(`The design is now at v${model.version}, not the v${options.version} you reviewed. Review the current version, then approve it.`);
      }
      model.status = status;
      model.approval = { version: model.version, approvedAt: now() };
      model.updatedAt = now();
      await store.writeModel(model, { kinds: ["model"] });
      return { slug, version: model.version, status: model.status };
    },

    /**
     * @param {string} slug
     * @param {"png" | "svg" | "xmlsvg"} format
     * @param {string} data data URI or raw SVG text from the draw.io export
     * @param {{ version?: number }} [options] The diagram version that was exported; the export is
     *   rejected if the design has changed since, so artifacts never mix versions.
     */
    async writeExport(slug, format, data, options = {}) {
      const model = await load(slug);
      if (options.version != null && Number(options.version) !== model.version) {
        throw new ServiceError(`The design changed to v${model.version} while v${options.version} was being exported. Export again.`);
      }
      const name = format === "png" ? ARTIFACTS.png : format === "svg" ? ARTIFACTS.svg : ARTIFACTS.drawioSvg;
      const content = decodeExport(format, data);
      const file = await store.writeArtifact(slug, name, content);
      return { format, file: store.relative(file), bytes: content.length };
    },

    /**
     * The diagram the canvas shows: one version's XML with that version number. Serialized with
     * the mutations, so the model and architecture.drawio are read as a coherent pair.
     * @param {string} slug
     * @param {{ version?: number, highlight?: string[] }} [options]
     * @returns {Promise<{ version: number | null, current?: boolean, highlighted?: boolean, xml: string | null }>}
     */
    async diagramView(slug, options = {}) {
      assertSlug(slug);
      const model = await store.readModel(slug);
      if (!model) return { version: null, xml: null };
      const requested = options.version ?? model.version;
      if (requested !== model.version) {
        const snapshot = await store.readVersion(slug, requested);
        if (!snapshot) throw new ServiceError(`Version ${requested} is not available`);
        return { version: requested, current: false, xml: snapshot.xml ?? renderXml(snapshot.diagram) };
      }
      if (!model.diagram) return { version: model.version, current: true, xml: null };
      if (options.highlight?.length) {
        return { version: model.version, current: true, highlighted: true, xml: renderXml(model.diagram, { highlight: options.highlight }) };
      }
      const xml = (await store.readArtifact(slug, ARTIFACTS.drawio)) ?? renderXml(model.diagram);
      return { version: model.version, current: true, xml };
    },

    /** @param {string} slug */
    async shareUrl(slug) {
      const model = await load(slug);
      const xml = (await store.readArtifact(slug, ARTIFACTS.drawio)) ?? renderXml(model.diagram);
      return drawioShareUrl(xml);
    },

    /** @param {unknown} raw */
    async savePolicies(raw) {
      if (!Array.isArray(raw)) throw new ServiceError("policies must be an array");
      await readPoliciesStrict();
      const policies = raw.filter(isObject).slice(0, 200).map((p, i) => {
        /** @type {Record<string, any>} */
        const out = { id: slugify(str(p.id)) || `policy-${i + 1}`, category: str(p.category).slice(0, 60) || "governance", rule: str(p.rule).slice(0, 1000), enabled: p.enabled !== false };
        const forbid = stringList(p.check?.forbid);
        const require = stringList(p.check?.require);
        if (forbid.length || require.length) out.check = { ...(forbid.length ? { forbid } : {}), ...(require.length ? { require } : {}) };
        return out;
      });
      const file = await store.writePolicies(policies.filter((p) => p.rule));
      return { count: policies.length, file: store.relative(file) };
    },
  };

  // Every operation reads model.json, awaits other I/O and writes it back. Agent tool calls and
  // canvas requests run concurrently in this process, so operations on the same design are
  // serialized to avoid lost updates.
  /** @type {Map<string, Promise<unknown>>} */
  const queues = new Map();
  /**
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  function serialized(key, fn) {
    const previous = queues.get(key) ?? Promise.resolve();
    const run = previous.then(fn);
    const tail = run.catch(() => undefined);
    queues.set(key, tail);
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return run;
  }
  const mutable = /** @type {Record<string, (...args: any[]) => Promise<unknown>>} */ (/** @type {unknown} */ (service));
  for (const name of ["renderDiagram", "patchDiagram", "fixDiagram", "assess", "sequence", "applyUserEdit", "restoreVersion", "askQuestions", "answerQuestions", "reopenQuestions", "approve", "writeExport", "diagramView"]) {
    const operation = mutable[name];
    mutable[name] = (slug, ...rest) => serialized(`design:${slug}`, () => operation(slug, ...rest));
  }
  const updateDesign = mutable.updateDesign;
  mutable.updateDesign = (args, ...rest) => serialized(`design:${args?.slug}`, () => updateDesign(args, ...rest));
  const createDesign = mutable.createDesign;
  mutable.createDesign = (...args) => serialized("create", () => createDesign(...args));
  return service;
}

/** @param {any} diagram */
function stripLayout(diagram) {
  const { layout: _layout, ...rest } = diagram;
  return rest;
}

/** @param {import("../providers/registry.mjs").Finding} f */
function compactFinding(f) {
  return { id: f.id, category: f.category, message: f.message, recommendation: f.recommendation, ...(f.nodes?.length ? { nodes: f.nodes } : {}), ...(f.reference ? { reference: f.reference } : {}) };
}

/**
 * @param {string} format
 * @param {string} data
 */
export function decodeExport(format, data) {
  if (typeof data !== "string" || data.length === 0) throw new ServiceError("Export returned no data");
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(data);
  if (match) {
    const body = match[3];
    return match[2] ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body), "utf8");
  }
  if (format === "png") return Buffer.from(data, "base64");
  if (!/^\s*<(\?xml|svg)\b/.test(data)) throw new ServiceError("Unexpected export data");
  return Buffer.from(data, "utf8");
}

/** @typedef {ReturnType<typeof createDesignService>} DesignService */
