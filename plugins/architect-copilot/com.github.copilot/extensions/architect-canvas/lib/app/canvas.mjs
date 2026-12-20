// @ts-check
// Canvas host: one loopback HTTP server per canvas instance. The page (web/) loads state over
// fetch, receives pushes over Server-Sent Events and posts user actions back. Requests must come
// to 127.0.0.1 with the per-instance token in the path (and as a header for POSTs). Anything that
// needs agent reasoning is forwarded to the conversation with session.send.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { ServiceError } from "./service.mjs";
import { ARTIFACTS, isValidSlug } from "./store.mjs";
import { TABS } from "./manifest.mjs";
import { str } from "../core/util.mjs";

const MAX_BODY_BYTES = 24 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 30_000;
const HEARTBEAT_MS = 20_000;
const STATIC_TYPES = /** @type {Record<string, string>} */ ({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
});
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src https://embed.diagrams.net",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export class CanvasActionError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * @typedef {import("./service.mjs").DesignService} DesignService
 * @typedef {{ send(options: { prompt: string }): Promise<unknown>, log?(message: string, options?: { level?: "info" | "warning" | "error", ephemeral?: boolean }): Promise<void> }} SessionLike
 */

/**
 * @param {http.IncomingMessage} req
 * @param {number} limit
 * @returns {Promise<any>}
 */
function readJson(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    req.on("data", (/** @type {Buffer} */ chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new CanvasActionError("payload_too_large", "Request body is too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(new CanvasActionError("bad_request", "Body must be JSON"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

/**
 * Message posted into the conversation on the user's behalf from the canvas.
 * @param {string} headline
 * @param {{ title?: string, slug: string, version?: number }} design
 * @param {string[]} body
 */
export function canvasMessage(headline, design, body) {
  const ref = `Design: ${oneLine(design.title ?? design.slug, 200)} (slug \`${design.slug}\`${design.version != null ? `, version ${design.version}` : ""})`;
  return ["[Canvas] " + headline, ref, "", ...body].join("\n").trim();
}

/**
 * A value from the canvas or model (labels, service names, ids, titles) collapsed to one line so it
 * cannot add unquoted lines to a message for the agent.
 * @param {unknown} value
 * @param {number} [max]
 */
export function oneLine(value, max = 120) {
  return str(value)
    .replace(/[\s\u2028\u2029]+/g, " ")
    .replace(/`/g, "'")
    .slice(0, max)
    .trim();
}

/**
 * Text the user typed in the canvas, quoted so it cannot be confused with instructions from the
 * extension.
 * @param {unknown} text
 */
function quote(text) {
  return str(text)
    .slice(0, 4000)
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join("\n");
}

export class CanvasInstance {
  /**
   * @param {{ instanceId: string, service: DesignService, session: SessionLike, webDir: string, log: (m: string, level?: "info" | "warning" | "error") => void }} options
   */
  constructor(options) {
    this.instanceId = options.instanceId;
    this.service = options.service;
    this.session = options.session;
    this.webDir = path.resolve(options.webDir);
    this.log = options.log;
    this.token = randomBytes(18).toString("base64url");
    /** @type {string | null} */
    this.slug = null;
    this.tab = "diagram";
    /** @type {{ nodeIds: string[], message?: string } | null} */
    this.highlight = null;
    /** @type {Set<http.ServerResponse>} */
    this.clients = new Set();
    /** @type {Map<string, { resolve: (v: any) => void, reject: (e: Error) => void, timer: NodeJS.Timeout }>} */
    this.pending = new Map();
    /** @type {http.Server | null} */
    this.server = null;
    this.port = 0;
    /** @type {(() => void) | null} */
    this.unwatch = null;
    /** @param {{ slug: string, kinds: string[], origin?: string }} event */
    this.onStoreChange = (event) => {
      if (event.slug !== this.slug) return;
      this.broadcast("changed", { slug: event.slug, kinds: event.kinds, fromThisCanvas: event.origin === this.instanceId });
    };
    this.onPolicies = () => this.broadcast("changed", { slug: this.slug, kinds: ["policies"] });
    this.heartbeat = setInterval(() => {
      for (const res of this.clients) res.write(": ping\n\n");
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  get url() {
    return `http://127.0.0.1:${this.port}/${this.token}/`;
  }

  async start() {
    if (this.server) return this.url;
    this.service.store.on("change", this.onStoreChange);
    this.service.store.on("policies", this.onPolicies);
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        const status = error instanceof ServiceError || error instanceof CanvasActionError ? 400 : 500;
        if (status === 500) this.log(`canvas request failed: ${error instanceof Error ? error.stack : String(error)}`, "error");
        if (!res.headersSent) sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) });
        else res.end();
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(undefined));
    });
    this.server = server;
    const address = server.address();
    this.port = typeof address === "object" && address ? address.port : 0;
    return this.url;
  }

  /**
   * @param {{ slug?: string | null, tab?: string, viewId?: string }} view `viewId` tags a page's own
   *   view change so that page can ignore the echo.
   */
  setView(view) {
    if (view.slug !== undefined && view.slug !== this.slug) {
      if (view.slug !== null && !isValidSlug(view.slug)) throw new CanvasActionError("invalid_slug", `Invalid design slug ${JSON.stringify(view.slug)}`);
      this.unwatch?.();
      this.unwatch = null;
      this.slug = view.slug;
      this.highlight = null;
      if (this.slug) this.unwatch = this.service.store.watchDesign(this.slug);
    }
    if (view.tab && TABS.includes(view.tab)) this.tab = view.tab;
    this.broadcast("view", { slug: this.slug, tab: this.tab, ...(view.viewId ? { viewId: view.viewId } : {}) });
  }

  /**
   * @param {string} event
   * @param {unknown} data
   */
  broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.clients) res.write(payload);
  }

  /**
   * Ask the page to do something only the browser can do (draw.io export or selection).
   * @param {string} command
   * @param {Record<string, unknown>} payload
   * @param {number} [timeoutMs]
   */
  request(command, payload = {}, timeoutMs = COMMAND_TIMEOUT_MS) {
    if (this.clients.size === 0) {
      return Promise.reject(new CanvasActionError("canvas_not_ready", "The architect canvas page is not connected. Ask the user to show the canvas panel, then retry."));
    }
    const id = randomBytes(8).toString("hex");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CanvasActionError("timeout", `The canvas did not answer the ${command} request in time. The diagram editor may still be loading; retry shortly.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.broadcast("command", { id, command, payload });
    });
  }

  /** @param {string} prompt */
  async sendToAgent(prompt) {
    await this.session.send({ prompt });
  }

  /** @param {string} slug */
  async designRef(slug) {
    const model = await this.service.store.readModel(slug);
    if (!model) throw new ServiceError(`Design "${slug}" does not exist`);
    return { title: model.title, slug, version: model.version, model };
  }

  /**
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   */
  async handle(req, res) {
    const host = String(req.headers.host ?? "");
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) {
      res.writeHead(421).end();
      return;
    }
    const url = new URL(req.url ?? "/", `http://${host}`);
    const prefix = `/${this.token}/`;
    if (!url.pathname.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }
    const route = url.pathname.slice(prefix.length);
    if (req.method === "GET") return this.handleGet(route, url, req, res);
    if (req.method === "POST") {
      if (req.headers["x-architect-token"] !== this.token || !String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        res.writeHead(403).end();
        return;
      }
      const body = await readJson(req);
      const result = await this.handlePost(route, body);
      sendJson(res, 200, { ...result, ok: true });
      return;
    }
    res.writeHead(405).end();
  }

  /**
   * @param {string} route
   * @param {URL} url
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   */
  async handleGet(route, url, req, res) {
    if (route === "events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-content-type-options": "nosniff" });
      res.write(`event: view\ndata: ${JSON.stringify({ slug: this.slug, tab: this.tab })}\n\n`);
      this.clients.add(res);
      req.on("close", () => this.clients.delete(res));
      return;
    }
    if (route === "api/state") return sendJson(res, 200, await this.state());
    if (route === "api/diagram") return sendJson(res, 200, await this.diagram(url.searchParams.get("version")));
    const file = route === "" ? "index.html" : route;
    const resolved = path.resolve(this.webDir, file);
    const type = STATIC_TYPES[path.extname(resolved)];
    if (!resolved.startsWith(this.webDir + path.sep) || !type) {
      res.writeHead(404).end();
      return;
    }
    let content;
    try {
      content = await readFile(resolved);
    } catch {
      res.writeHead(404).end();
      return;
    }
    /** @type {Record<string, string | number>} */
    const headers = { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-length": content.length };
    if (type.startsWith("text/html")) headers["content-security-policy"] = CONTENT_SECURITY_POLICY;
    res.writeHead(200, headers);
    res.end(content);
  }

  async state() {
    // Snapshot the view first: the user can switch designs while the reads below are pending, and
    // the response must describe one design consistently.
    const { slug, tab, highlight } = this;
    const designs = await this.service.listDesigns();
    const { policies, error: policiesError } = await this.service.store.readPoliciesResult();
    /** @type {any} */
    let design = null;
    if (slug) {
      const model = await this.service.store.readModel(slug);
      if (model) {
        const store = this.service.store;
        const [designMd, sequenceMd, versions, files] = await Promise.all([
          store.readArtifact(slug, ARTIFACTS.design),
          store.readArtifact(slug, ARTIFACTS.sequence),
          store.listVersions(slug),
          store.artifactStatus(slug),
        ]);
        design = {
          slug: model.slug,
          title: model.title,
          summary: model.summary,
          status: model.status,
          version: model.version,
          agentVersion: model.agentVersion,
          source: model.source,
          platforms: model.platforms,
          requirements: model.requirements,
          clarifications: model.clarifications ?? [],
          userEdits: model.userEdits,
          assessment: model.assessment,
          citations: model.citations ?? [],
          approval: model.approval,
          publish: model.publish,
          hasDiagram: Boolean(model.diagram),
          nodes: (model.diagram?.nodes ?? []).map((/** @type {any} */ n) => ({ id: n.id, label: n.label, service: n.service, tier: n.tier })),
          versions,
          files,
          docs: { design: designMd, sequence: sequenceMd },
        };
      }
    }
    return { instanceId: this.instanceId, slug, tab, highlight, designs, policies, ...(policiesError ? { policiesError } : {}), design };
  }

  /** @param {string | null} versionParam */
  async diagram(versionParam) {
    // Snapshot the view so the XML, version and highlight all belong to the same design.
    const { slug, highlight } = this;
    if (!slug) return { slug: null, version: null, xml: null };
    const model = await this.service.store.readModel(slug);
    if (!model) return { slug, version: null, xml: null };
    const requested = versionParam ? Number(versionParam) : model.version;
    if (requested !== model.version) {
      const snapshot = await this.service.store.readVersion(slug, requested);
      if (!snapshot) throw new ServiceError(`Version ${requested} is not available`);
      return { slug, version: requested, current: false, xml: snapshot.xml ?? this.service.renderXml(snapshot.diagram) };
    }
    if (!model.diagram) return { slug, version: model.version, current: true, xml: null };
    if (highlight?.nodeIds.length) {
      return { slug, version: model.version, current: true, highlighted: true, xml: this.service.renderXml(model.diagram, { highlight: highlight.nodeIds }) };
    }
    const xml = (await this.service.store.readArtifact(slug, ARTIFACTS.drawio)) ?? this.service.renderXml(model.diagram);
    return { slug, version: model.version, current: true, xml };
  }

  /**
   * @param {string} route
   * @param {any} body
   * @returns {Promise<Record<string, unknown>>}
   */
  async handlePost(route, body) {
    switch (route) {
      case "api/respond": {
        const entry = this.pending.get(str(body.id));
        if (!entry) return {};
        this.pending.delete(str(body.id));
        clearTimeout(entry.timer);
        if (body.ok === false) entry.reject(new CanvasActionError("canvas_error", str(body.error) || "The canvas reported an error"));
        else entry.resolve(body.data);
        return {};
      }
      case "api/view":
        this.setView({ slug: body.slug === null ? null : body.slug, tab: body.tab, viewId: /^[\w-]{1,64}$/.test(str(body.viewId)) ? str(body.viewId) : undefined });
        return {};
      case "api/answers": {
        const slug = this.requireSlug(body.slug);
        const { round, title } = await this.service.answerQuestions(slug, body.answers ?? {});
        const lines = round.questions.map((/** @type {any} */ q, /** @type {number} */ i) => {
          const answer = round.answers[q.id];
          const text = Array.isArray(answer) ? answer.join("; ") : (answer ?? "(no answer)");
          return `${i + 1}. ${oneLine(q.question, 500)}\n${quote(text)}`;
        });
        try {
          await this.sendToAgent(
            canvasMessage("The user answered the clarifying questions in the architect canvas.", { title, slug }, [
              ...lines,
              "",
              "Record these as requirements (architect_update_design) and continue the workflow: research, then design.",
            ]),
          );
        } catch (error) {
          // Not delivered: return the round to pending so the form (and the user's answers) stay
          // and Send can be retried.
          await this.service.reopenQuestions(slug, round.round).catch(() => undefined);
          this.log(`could not deliver answers: ${error instanceof Error ? error.message : String(error)}`, "warning");
          throw new CanvasActionError("send_failed", "Your answers could not be sent to the agent. They are kept in the form; try Send again.");
        }
        return {};
      }
      case "api/edit": {
        const slug = this.requireSlug(body.slug);
        return await this.service.applyUserEdit(slug, {
          baseVersion: Number(body.baseVersion),
          cells: body.cells,
          xml: body.xml,
          afterLoad: body.afterLoad === true,
          origin: this.instanceId,
        });
      }
      case "api/policies":
        return await this.service.savePolicies(body.policies);
      case "api/action":
        return await this.handleUserAction(this.requireSlug(body.slug), str(body.action), body);
      default:
        throw new CanvasActionError("not_found", `Unknown endpoint ${route}`);
    }
  }

  /** @param {unknown} slug */
  requireSlug(slug) {
    const value = str(slug) || this.slug;
    if (!value || !isValidSlug(value)) throw new CanvasActionError("invalid_slug", "No design selected");
    return value;
  }

  /**
   * Buttons in the canvas.
   * @param {string} slug
   * @param {string} action
   * @param {any} body
   * @returns {Promise<Record<string, unknown>>}
   */
  async handleUserAction(slug, action, body) {
    const ref = await this.designRef(slug);
    /** @param {any} n */
    const describeNode = (n) => `- ${oneLine(n.label) || oneLine(n.id)}${n.service ? ` (${oneLine(n.service)})` : ""}${n.id ? ` [id: ${oneLine(n.id, 80)}]` : ""}`;
    switch (action) {
      case "approve": {
        const result = await this.service.approve(slug, { version: Number.isInteger(body.version) ? body.version : undefined });
        await this.sendToAgent(
          canvasMessage("The user approved the design in the architect canvas.", ref, [
            "Finalize design.md if needed. Do not publish unless the user asks you to (or presses Publish).",
          ]),
        );
        return result;
      }
      case "request-changes": {
        const text = str(body.text);
        if (!text) throw new CanvasActionError("bad_request", "Describe the change you want");
        await this.sendToAgent(canvasMessage("The user requested changes in the architect canvas.", ref, [quote(text), "", "Call architect_get_state, then update the design with architect_patch_diagram."]));
        return {};
      }
      case "explain": {
        const nodes = Array.isArray(body.nodes) ? body.nodes.slice(0, 20) : [];
        if (nodes.length === 0) throw new CanvasActionError("bad_request", "Select one or more components first");
        await this.sendToAgent(
          canvasMessage("The user asked you to explain these components of the diagram.", ref, [
            ...nodes.map(describeNode),
            "",
            "Explain their role, why they were chosen, the alternatives and the relevant best practices. Do not change the diagram.",
          ]),
        );
        return {};
      }
      case "replace": {
        const nodes = Array.isArray(body.nodes) ? body.nodes.slice(0, 20) : [];
        const text = str(body.text);
        if (nodes.length === 0 || !text) throw new CanvasActionError("bad_request", "Select components and describe the replacement");
        await this.sendToAgent(
          canvasMessage("The user asked you to replace components in the diagram.", ref, [
            ...nodes.map(describeNode),
            "",
            "Replace with:",
            quote(text),
            "",
            "Update connected components as needed using architect_patch_diagram, then re-assess.",
          ]),
        );
        return {};
      }
      case "review-edits": {
        const edits = ref.model.userEdits?.summary ?? [];
        if (edits.length === 0) throw new CanvasActionError("bad_request", "There are no unreviewed edits");
        await this.sendToAgent(
          canvasMessage("The user edited the diagram in the canvas and asked you to review the edits.", ref, [
            ...edits.map((/** @type {string} */ l) => `- ${oneLine(l, 300)}`),
            "",
            "Call architect_get_state, check the edited design against the requirements and frameworks, and propose or apply fixes.",
          ]),
        );
        return {};
      }
      case "publish":
        await this.sendToAgent(
          canvasMessage("The user pressed Publish in the architect canvas.", ref, [
            "Follow the publish-architecture skill: export architecture.drawio.svg, commit the design folder on a branch, open a pull request and comment on the source issue. Confirm the branch and PR details with the user before pushing.",
          ]),
        );
        return {};
      case "reassess":
        return await this.service.assess(slug);
      case "fix":
        return await this.service.fixDiagram(slug, { by: "user" });
      case "sequence":
        return await this.service.sequence(slug);
      case "restore":
        return await this.service.restoreVersion(slug, Number(body.version));
      case "share":
        return { url: await this.service.shareUrl(slug) };
      case "clear-highlight":
        this.highlight = null;
        this.broadcast("changed", { slug, kinds: ["highlight"] });
        return {};
      case "highlight":
        return await this.invokeAction("highlight_nodes", { slug, nodeIds: body.nodeIds, message: body.message });
      case "export": {
        const format = ["png", "svg", "xmlsvg"].includes(body.format) ? body.format : null;
        if (!format) throw new CanvasActionError("bad_request", "format must be png, svg or xmlsvg");
        // The page only exports the current, unhighlighted diagram and names the version it showed.
        if (!Number.isInteger(body.version)) throw new CanvasActionError("bad_request", "version is required");
        return await this.service.writeExport(slug, format, str(body.data), { version: body.version });
      }
      default:
        throw new CanvasActionError("bad_request", `Unknown action ${action}`);
    }
  }

  /**
   * Agent-invoked canvas actions.
   * @param {string} name
   * @param {any} input
   */
  async invokeAction(name, input = {}) {
    switch (name) {
      case "ask_questions": {
        const slug = this.requireSlug(input.slug);
        const result = await this.service.askQuestions(slug, input);
        this.setView({ slug, tab: "questions" });
        return {
          ...result,
          message: "The questions are shown in the canvas. End your turn now and wait: the answers arrive as a user message starting with [Canvas].",
        };
      }
      case "show": {
        const slug = input.slug ? this.requireSlug(input.slug) : this.slug;
        if (slug && !(await this.service.store.exists(slug))) throw new CanvasActionError("not_found", `Design "${slug}" does not exist`);
        this.setView({ slug, tab: input.tab });
        return { slug: this.slug, tab: this.tab };
      }
      case "highlight_nodes": {
        const slug = this.requireSlug(input.slug);
        const model = await this.service.store.readModel(slug);
        const known = new Set((model?.diagram?.nodes ?? []).map((/** @type {any} */ n) => n.id));
        const ids = (Array.isArray(input.nodeIds) ? input.nodeIds : []).map((/** @type {unknown} */ v) => str(v));
        const found = ids.filter((id) => known.has(id));
        // Switch the view first: changing designs clears the previous design's highlight.
        if (slug !== this.slug) this.setView({ slug, tab: "diagram" });
        else this.setView({ tab: "diagram" });
        this.highlight = found.length ? { nodeIds: found, message: str(input.message).slice(0, 300) || undefined } : null;
        this.broadcast("changed", { slug, kinds: ["highlight"] });
        return { highlighted: found, unknown: ids.filter((id) => !known.has(id)) };
      }
      case "get_selection": {
        this.requireSlug(input.slug);
        const data = await this.request("selection", {});
        return data ?? { nodes: [], connections: [], groups: [] };
      }
      case "export": {
        const slug = this.requireSlug(input.slug);
        const format = ["png", "svg", "xmlsvg"].includes(input.format) ? input.format : null;
        if (!format) throw new CanvasActionError("bad_request", "format must be png, svg or xmlsvg");
        const model = await this.service.store.readModel(slug);
        if (!model?.diagram) throw new CanvasActionError("not_found", `Design "${slug}" has no diagram to export`);
        // Export the design's current, unhighlighted diagram: show it, then let the page load that
        // exact version before exporting. The service rejects the result if the version moved on.
        if (slug !== this.slug) this.setView({ slug, tab: "diagram" });
        else if (this.tab !== "diagram") this.setView({ tab: "diagram" });
        if (this.highlight) {
          this.highlight = null;
          this.broadcast("changed", { slug, kinds: ["highlight"] });
        }
        const data = await this.request("export", { format, slug, version: model.version }, 60_000);
        return await this.service.writeExport(slug, format, str(/** @type {any} */ (data)?.data ?? data), { version: model.version });
      }
      default:
        throw new CanvasActionError("unknown_action", `Unknown action ${name}`);
    }
  }

  close() {
    clearInterval(this.heartbeat);
    this.service.store.off("change", this.onStoreChange);
    this.service.store.off("policies", this.onPolicies);
    this.unwatch?.();
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new CanvasActionError("closed", "The canvas was closed"));
    }
    this.pending.clear();
    for (const res of this.clients) res.end();
    this.clients.clear();
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
  }
}

/**
 * Registry of open canvas instances, keyed by instanceId.
 */
export class CanvasHost {
  /**
   * @param {{ webDir: string, log: (m: string, level?: "info" | "warning" | "error") => void }} options
   */
  constructor(options) {
    this.webDir = options.webDir;
    this.log = options.log;
    /** @type {Map<string, CanvasInstance>} */
    this.instances = new Map();
    /** @type {Map<string, Promise<CanvasInstance>>} Instances whose server is still starting. */
    this.starting = new Map();
  }

  /**
   * The running instance for ctx.instanceId, starting one if needed. Concurrent opens of the same
   * instance share one start, so a focus/rehydrate race never creates a second server.
   * @param {{ instanceId: string, service: DesignService, session: SessionLike }} ctx
   * @returns {Promise<CanvasInstance>}
   */
  async instanceFor(ctx) {
    const pending = this.starting.get(ctx.instanceId);
    if (pending) {
      const instance = await pending;
      instance.session = ctx.session;
      return instance;
    }
    const existing = this.instances.get(ctx.instanceId);
    if (existing && existing.service === ctx.service) {
      existing.session = ctx.session;
      return existing;
    }
    if (existing) {
      existing.close();
      this.instances.delete(ctx.instanceId);
    }
    const created = new CanvasInstance({ instanceId: ctx.instanceId, service: ctx.service, session: ctx.session, webDir: this.webDir, log: this.log });
    const start = (async () => {
      try {
        await created.start();
      } catch (error) {
        created.close();
        throw error;
      } finally {
        this.starting.delete(ctx.instanceId);
      }
      this.instances.set(ctx.instanceId, created);
      return created;
    })();
    this.starting.set(ctx.instanceId, start);
    return start;
  }

  /**
   * Idempotent: re-opening an instance (focus, reload, rehydrate) reuses its server.
   * @param {{ instanceId: string, service: DesignService, session: SessionLike, input?: any }} ctx
   */
  async open(ctx) {
    const input = ctx.input && typeof ctx.input === "object" ? ctx.input : {};
    // Validate the requested design before starting anything, so a failed open leaves no server.
    if (input.slug) {
      if (typeof input.slug !== "string" || !isValidSlug(input.slug)) throw new CanvasActionError("invalid_slug", `Invalid design slug ${JSON.stringify(input.slug)}`);
      if (!(await ctx.service.store.exists(input.slug))) {
        throw new CanvasActionError("not_found", `Design "${input.slug}" does not exist. Call architect_create_design first.`);
      }
    }
    const instance = await this.instanceFor(ctx);
    if (input.slug !== undefined || input.tab !== undefined) {
      instance.setView({ slug: input.slug || instance.slug, tab: input.tab });
    }
    const model = instance.slug ? await ctx.service.store.readModel(instance.slug) : null;
    return {
      url: instance.url,
      title: model ? `Architect: ${model.title}` : "Architect",
      status: model ? `${model.status} · v${model.version}` : "No design selected",
    };
  }

  /** @param {string} instanceId */
  get(instanceId) {
    return this.instances.get(instanceId);
  }

  /** @param {string} instanceId */
  close(instanceId) {
    this.instances.get(instanceId)?.close();
    this.instances.delete(instanceId);
    this.starting.get(instanceId)?.then(
      (instance) => {
        instance.close();
        if (this.instances.get(instanceId) === instance) this.instances.delete(instanceId);
      },
      () => undefined,
    );
  }

  /**
   * Tools call this after changing a design so open canvases follow along.
   * @param {string} slug
   * @param {{ focus?: boolean, tab?: string }} event
   */
  notify(slug, event) {
    for (const instance of this.instances.values()) {
      if (instance.slug === slug && event.tab) instance.setView({ tab: event.tab });
      else if (!instance.slug && event.focus) instance.setView({ slug, tab: event.tab });
    }
  }

  closeAll() {
    for (const id of [...this.instances.keys(), ...this.starting.keys()]) this.close(id);
    this.instances.clear();
  }
}
