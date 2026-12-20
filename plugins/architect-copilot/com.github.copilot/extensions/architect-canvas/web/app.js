// @ts-check
// Architect canvas page. Talks to the extension over same-origin fetch + Server-Sent Events and to
// the nested draw.io editor (https://embed.diagrams.net) over its JSON postMessage protocol.
/* global marked, DOMPurify, mermaid */
(() => {
  "use strict";

  const BASE = location.pathname.replace(/[^/]*$/, "");
  const TOKEN = BASE.split("/").filter(Boolean)[0] ?? "";
  const DRAWIO_ORIGIN = "https://embed.diagrams.net";
  const TABS = ["diagram", "questions", "assessment", "design", "sequence", "policies"];
  const SAVE_DEBOUNCE_MS = 800;
  /** After draw.io acknowledges a load, autosaves are likely re-serializations of that load. */
  const LOAD_SETTLE_MS = 1200;
  /** Relative links in design documents that open a canvas tab instead of a file. */
  const ARTIFACT_TABS = /** @type {Record<string, string>} */ ({
    "architecture.drawio": "diagram",
    "architecture.drawio.svg": "diagram",
    "architecture.svg": "diagram",
    "architecture.png": "diagram",
    "assessment.md": "assessment",
    "sequence.md": "sequence",
    "design.md": "design",
    "../policies.json": "policies",
  });

  /** @param {string} id @returns {any} */
  const $ = (id) => document.getElementById(id);
  const frame = /** @type {HTMLIFrameElement} */ ($("drawio"));

  /** @type {{ slug: string | null, tab: string, state: any, showPass: boolean, policies: any[], policiesDirty: boolean }} */
  const ui = { slug: null, tab: "diagram", state: null, showPass: false, policies: [], policiesDirty: false };
  const editor = {
    started: false,
    ready: false,
    dark: false,
    /** @type {string | null} Key of the diagram draw.io acknowledged loading (slug:version:highlight). */
    loadedKey: null,
    /** @type {string | null} Key of the latest diagram this page asked for. */
    requestedKey: null,
    /** Token of the latest load request; responses for older tokens are discarded. */
    loadSeq: 0,
    /** @type {Array<{ seq: number, key: string, slug: string, version: number, readOnly: boolean, highlighted: boolean, xml: string }>} Loads sent to draw.io, acknowledged in order. */
    sentLoads: [],
    /** @type {string | null} XML of the diagram draw.io acknowledged loading. */
    loadedXml: null,
    loadedHighlighted: false,
    /** @type {string | null} Why the last save failed. Kept until a save succeeds or the editor reloads. */
    saveFailure: null,
    /** @type {{ xml: string, slug: string, version: number, afterLoad: boolean, loadedXml: string | null } | null} A save that failed for a retryable reason; retried with the next flush. */
    failedSave: null,
    /** @type {number | null} */
    loadedVersion: null,
    /** @type {number | null} */
    viewingVersion: null,
    readOnly: false,
    suppressUntil: 0,
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    saveTimer: undefined,
    /** @type {{ xml: string, slug: string, version: number, afterLoad: boolean, loadedXml: string | null } | null} */
    pendingSave: null,
    /** Saves run one after another so each can rebase onto the version the previous one produced. */
    saveChain: Promise.resolve(),
    /** @type {Map<string, number>} "slug:version" → version this page's own save turned it into */
    ownVersions: new Map(),
    /** @type {string | null} */
    loadedSlug: null,
    /** @type {Array<{ id: number, resolve: (v: any) => void, reject: (e: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
    pendingExports: [],
    /** @type {Array<{ check: () => boolean, done: () => void }>} */
    readyWaiters: [],
    seq: 0,
  };

  // ---------------------------------------------------------------- API

  /** @param {string} path */
  async function get(path) {
    const res = await fetch(BASE + path, { cache: "no-store" });
    const body = await res.json();
    if (!res.ok || body.ok === false) throw new Error(body.error || res.statusText);
    return body;
  }

  /**
   * @param {string} path
   * @param {unknown} body
   */
  async function post(path, body) {
    const res = await fetch(BASE + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-architect-token": TOKEN },
      body: JSON.stringify(body ?? {}),
    });
    let json = {};
    try {
      json = await res.json();
    } catch {
      // Empty or non-JSON error bodies fall through to the status text.
    }
    if (!res.ok || /** @type {any} */ (json).ok === false) throw new Error(/** @type {any} */ (json).error || `${res.status} ${res.statusText}`);
    return /** @type {any} */ (json);
  }

  /**
   * Model-dependent toolbar action. Pending editor changes are saved first so the action sees them;
   * it stops if that save failed or conflicted.
   * @param {string} action
   * @param {Record<string, unknown>} [extra]
   */
  const action = async (action, extra = {}) => {
    const slug = ui.slug;
    await settleEdits();
    return post("api/action", { slug, action, ...extra });
  };

  /** Ids of this page's own api/view posts, so their SSE echoes are not applied a second time. */
  const ownViews = new Set();
  let viewSeq = 0;
  /** @type {string | null} The page's most recent view post; only its echo can change the tab. */
  let latestOwnView = null;
  /** @param {{ slug?: string | null, tab?: string }} view */
  function postView(view) {
    const viewId = `${Date.now().toString(36)}-${++viewSeq}`;
    ownViews.add(viewId);
    latestOwnView = viewId;
    return post("api/view", { ...view, viewId }).catch((error) => {
      ownViews.delete(viewId);
      throw error;
    });
  }

  // ---------------------------------------------------------------- helpers

  /**
   * @param {string} tag
   * @param {Record<string, any>} [props]
   * @param {Array<Node | string | null | undefined | false>} [children]
   */
  function h(tag, props = {}, children = []) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === "class") el.className = value;
      else if (key === "text") el.textContent = value;
      else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else if (key === "dataset") Object.assign(el.dataset, value);
      else el.setAttribute(key, value === true ? "" : String(value));
    }
    for (const child of children) if (child != null && child !== false) el.append(child);
    return el;
  }

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let toastTimer;
  /**
   * @param {string | Node} message
   * @param {{ error?: boolean, ms?: number }} [options]
   */
  function toast(message, options = {}) {
    const el = $("toast");
    el.replaceChildren(message);
    el.classList.toggle("error", Boolean(options.error));
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), options.ms ?? (options.error ? 7000 : 3500));
  }

  /**
   * @param {() => Promise<unknown>} fn
   * @param {string} [success]
   */
  async function run(fn, success) {
    try {
      const result = await fn();
      if (success) toast(success);
      return result;
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { error: true });
      return undefined;
    }
  }

  /**
   * @param {string} title
   * @param {string} help
   * @param {string} [placeholder]
   * @returns {Promise<string | null>}
   */
  function promptDialog(title, help, placeholder = "") {
    const dialog = /** @type {HTMLDialogElement} */ ($("prompt-dialog"));
    const text = /** @type {HTMLTextAreaElement} */ ($("prompt-text"));
    $("prompt-title").textContent = title;
    $("prompt-help").textContent = help;
    text.value = "";
    text.placeholder = placeholder;
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok" && text.value.trim() ? text.value.trim() : null), { once: true });
      dialog.showModal();
      text.focus();
    });
  }

  /** @type {WeakMap<Element, string>} */
  const renderedSignatures = new WeakMap();

  /**
   * Replace an element's children only when `signature` differs from the last render, so state
   * pushes don't rebuild unchanged UI (and close dropdowns or re-render Mermaid).
   * @param {Element} el
   * @param {string} signature
   * @param {() => Array<Node | string>} build
   */
  function renderIfChanged(el, signature, build) {
    if (renderedSignatures.get(el) === signature) return false;
    renderedSignatures.set(el, signature);
    el.replaceChildren(...build());
    return true;
  }

  /**
   * Rebuild a container without losing the user's place: an element inside it that has focus is
   * found again by its data-focus-key and gets focus and caret back.
   * @param {Element} container
   * @param {() => void} rebuild
   */
  function withFocusPreserved(container, rebuild) {
    const active = document.activeElement;
    const key = active instanceof HTMLElement && container.contains(active) ? active.dataset.focusKey : undefined;
    /** @type {[number, number, "forward" | "backward" | "none"] | null} */
    let selection = null;
    try {
      const field = /** @type {HTMLInputElement} */ (active);
      if (key && field.selectionStart != null && field.selectionEnd != null) selection = [field.selectionStart, field.selectionEnd, field.selectionDirection ?? "none"];
    } catch {
      // Inputs such as checkboxes have no selection.
    }
    rebuild();
    if (!key) return;
    const next = /** @type {HTMLInputElement | null} */ (container.querySelector(`[data-focus-key="${CSS.escape(key)}"]`));
    if (!next) return;
    next.focus();
    if (selection) {
      try {
        next.setSelectionRange(...selection);
      } catch {
        // Not a text field.
      }
    }
  }

  /** @param {number | null | undefined} score */
  const stars = (score) => (score == null ? "n/a" : `${"★".repeat(score)}${"☆".repeat(5 - score)}`);

  // ---------------------------------------------------------------- theme

  function isDark() {
    const mode = document.documentElement.getAttribute("data-color-mode");
    if (mode) return mode === "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function initTheme() {
    if (!document.documentElement.hasAttribute("data-color-mode")) {
      document.documentElement.setAttribute("data-color-mode", isDark() ? "dark" : "light");
    }
    editor.dark = isDark();
    new MutationObserver(() => {
      const dark = isDark();
      if (dark === editor.dark) return;
      editor.dark = dark;
      if (editor.started) startEditor();
      renderDocs();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-color-mode"] });
  }

  // ---------------------------------------------------------------- draw.io editor

  function drawioUrl() {
    const params = new URLSearchParams({
      embed: "1",
      proto: "json",
      spin: "1",
      configure: "1",
      noExitBtn: "1",
      saveAndExit: "0",
      noSaveBtn: "1",
      libraries: "1",
      libs: "azure",
    });
    if (editor.dark) params.set("dark", "1");
    return `${DRAWIO_ORIGIN}/?${params}`;
  }

  function startEditor() {
    editor.started = true;
    editor.ready = false;
    forgetLoads();
    frame.src = drawioUrl();
  }

  /** Nothing reliable is in the editor: ignore autosaves until the next acknowledged load. */
  function forgetLoads() {
    editor.loadedXml = null;
    editor.loadedKey = null;
    editor.requestedKey = null;
    editor.loadedSlug = null;
    editor.loadedVersion = null;
    editor.loadedHighlighted = false;
    editor.sentLoads = [];
  }

  /** @param {Record<string, unknown>} message */
  function toDrawio(message) {
    frame.contentWindow?.postMessage(JSON.stringify(message), DRAWIO_ORIGIN);
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== DRAWIO_ORIGIN || event.source !== frame.contentWindow || typeof event.data !== "string") return;
    /** @type {any} */
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    switch (msg.event) {
      case "configure":
        toDrawio({ action: "configure", config: { compressXml: false } });
        break;
      case "init":
        editor.ready = true;
        forgetLoads();
        void loadDiagram(true);
        break;
      case "load": {
        // draw.io acknowledges load actions in order. Only the latest request counts as loaded.
        const ack = editor.sentLoads.shift();
        if (ack && ack.seq === editor.loadSeq) {
          editor.loadedKey = ack.key;
          editor.loadedSlug = ack.slug;
          editor.loadedVersion = ack.version;
          editor.loadedHighlighted = ack.highlighted;
          editor.loadedXml = ack.xml;
          editor.readOnly = ack.readOnly;
          editor.suppressUntil = Date.now() + LOAD_SETTLE_MS;
          // The editor now shows the server's diagram: an earlier failed save has nothing left to retry.
          editor.failedSave = null;
          editor.saveFailure = null;
          notifyEditorWaiters();
        }
        break;
      }
      case "autosave":
        onAutosave(String(msg.xml ?? ""));
        break;
      case "export": {
        const id = msg.message?.requestId;
        const idx = editor.pendingExports.findIndex((p) => p.id === id);
        const pending = editor.pendingExports.splice(idx === -1 ? 0 : idx, 1)[0];
        if (pending) {
          clearTimeout(pending.timer);
          pending.resolve(msg);
        }
        break;
      }
      default:
        break;
    }
  });

  function highlightKey() {
    return (ui.state?.highlight?.nodeIds ?? []).join(",");
  }

  /** @param {boolean} [force] */
  async function loadDiagram(force = false) {
    const design = ui.state?.design;
    const hasDiagram = Boolean(design?.hasDiagram);
    $("diagram-empty").hidden = hasDiagram;
    if (!design || !hasDiagram || !editor.ready) return;
    const viewing = editor.viewingVersion;
    const version = viewing ?? design.version;
    const key = `${design.slug}:${version}:${highlightKey()}`;
    if (!force && key === editor.requestedKey) return;
    // An edit captured against the diagram being replaced is saved against that diagram's own
    // slug and version (the server rejects it as a conflict if the version moved on).
    flushPendingSave();
    // Until draw.io acknowledges the new diagram, autosaves still describe the old one: ignore them.
    const seq = ++editor.loadSeq;
    editor.requestedKey = key;
    editor.loadedKey = null;
    editor.loadedSlug = null;
    editor.loadedVersion = null;
    const res = await get(`api/diagram${viewing != null ? `?version=${viewing}` : ""}`).catch((error) => {
      if (seq === editor.loadSeq) toast(error.message, { error: true });
      return null;
    });
    // A newer design, version or highlight was requested meanwhile: this response is stale.
    if (seq !== editor.loadSeq) return;
    if (!res?.xml || res.slug !== design.slug || ui.slug !== design.slug) {
      // Let the next refresh retry instead of treating this request as loaded.
      editor.requestedKey = null;
      return;
    }
    const readOnly = !res.current || Boolean(res.highlighted);
    editor.readOnly = readOnly;
    editor.sentLoads.push({ seq, key, slug: design.slug, version: res.version, readOnly, highlighted: Boolean(res.highlighted), xml: res.xml });
    toDrawio({ action: "load", xml: res.xml, autosave: readOnly ? 0 : 1, fit: 1 });
  }

  /** @param {(() => boolean) | undefined} match */
  function editorShows(match) {
    return editor.ready && editor.loadedKey !== null && editor.loadedKey === editor.requestedKey && (!match || match());
  }

  function notifyEditorWaiters() {
    editor.readyWaiters = editor.readyWaiters.filter((waiter) => {
      if (!waiter.check()) return true;
      waiter.done();
      return false;
    });
  }

  /**
   * Resolve once draw.io has acknowledged loading the latest requested diagram (and `match`, if
   * given, accepts it), so exports and selections never read a diagram that is being replaced.
   * @param {() => boolean} [match]
   * @param {number} [timeoutMs]
   */
  function waitForEditor(match, timeoutMs = 25000) {
    if (ui.tab !== "diagram") selectTab("diagram");
    if (!editor.started) startEditor();
    if (editorShows(match)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiter = {
        check: () => editorShows(match),
        done: () => {
          clearTimeout(timer);
          resolve(undefined);
        },
      };
      const timer = setTimeout(() => {
        editor.readyWaiters = editor.readyWaiters.filter((w) => w !== waiter);
        reject(new Error("The diagram editor did not finish loading"));
      }, timeoutMs);
      editor.readyWaiters.push(waiter);
    });
  }

  /**
   * @param {Record<string, unknown>} params
   * @param {() => boolean} [match]
   * @returns {Promise<{ msg: any, slug: string, version: number }>}
   */
  async function drawioExport(params, match) {
    await waitForEditor(match);
    const key = editor.loadedKey;
    const shown = { slug: /** @type {string} */ (editor.loadedSlug), version: /** @type {number} */ (editor.loadedVersion) };
    const id = ++editor.seq;
    const msg = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        editor.pendingExports = editor.pendingExports.filter((p) => p.id !== id);
        reject(new Error("draw.io did not return the export"));
      }, 30000);
      editor.pendingExports.push({ id, resolve, reject, timer });
      toDrawio({ action: "export", requestId: id, spin: "Exporting", ...params });
    });
    if (editor.loadedKey !== key) throw new Error("The diagram changed while exporting. Try again.");
    return { msg, ...shown };
  }

  /**
   * Export the diagram draw.io shows, with the design and version it belongs to.
   * @param {string} format
   * @param {() => boolean} [match]
   */
  async function exportData(format, match) {
    const params = format === "png" ? { format: "png", border: 10, scale: 2 } : { format, border: 10 };
    const { msg, slug, version } = await drawioExport(params, match);
    if (!msg?.data) throw new Error(msg?.message?.error || "Export returned no data");
    return { data: String(msg.data), slug, version };
  }

  async function selectionData() {
    const { msg } = await drawioExport({ format: "json", selection: true });
    /** @type {any} */
    let data = msg?.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        data = null;
      }
    }
    const cells = data?.pages?.[0]?.cells ?? data?.cells ?? [];
    const nodes = [];
    const groups = [];
    const connections = [];
    for (const cell of cells) {
      const meta = cell.metadata ?? cell.attributes ?? {};
      const label = stripHtml(String(meta.label ?? cell.value ?? cell.label ?? ""));
      if (meta.nodeId) nodes.push({ id: meta.nodeId, label, service: meta.service, provider: meta.provider, iconId: meta.iconId, tier: meta.tier });
      else if (meta.groupId) groups.push({ id: meta.groupId, label, type: meta.groupType });
      else if (cell.edge) connections.push({ label });
      else if (cell.vertex && label && cell.id !== "title") nodes.push({ label });
    }
    return { nodes, connections, groups };
  }

  /** @param {string} html */
  function stripHtml(html) {
    const doc = new DOMParser().parseFromString(`<body>${html.replace(/<br\s*\/?>/gi, " ")}</body>`, "text/html");
    return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
  }

  /** @param {string} base64 */
  async function inflate(base64) {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return decodeURIComponent(await new Response(stream).text());
  }

  /**
   * Parse draw.io XML into plain cells for the extension (it maps them back onto the model).
   * @param {string} xml
   */
  async function parseCells(xml) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xml, "text/xml");
    let model = doc.querySelector("mxGraphModel");
    if (!model) {
      const diagram = doc.querySelector("diagram");
      const text = diagram?.textContent?.trim();
      if (text) model = parser.parseFromString(await inflate(text), "text/xml").querySelector("mxGraphModel");
    }
    const root = model?.querySelector("root");
    if (!root) throw new Error("Could not read the diagram XML");
    const cells = [];
    for (const el of Array.from(root.children)) {
      const isWrapper = el.tagName === "object" || el.tagName === "UserObject";
      const cell = isWrapper ? el.querySelector(":scope > mxCell") : el.tagName === "mxCell" ? el : null;
      if (!cell) continue;
      const geo = cell.querySelector(":scope > mxGeometry");
      /** @type {Record<string, string>} */
      const attrs = {};
      if (isWrapper) for (const attr of Array.from(el.attributes)) attrs[attr.name] = attr.value;
      const num = (/** @type {string} */ name) => (geo?.getAttribute(name) != null ? Number(geo.getAttribute(name)) : undefined);
      const points = Array.from(geo?.querySelectorAll(':scope > Array[as="points"] > mxPoint') ?? []).map((pt) => [Number(pt.getAttribute("x") ?? 0), Number(pt.getAttribute("y") ?? 0)]);
      cells.push({
        id: isWrapper ? el.getAttribute("id") : cell.getAttribute("id"),
        vertex: cell.getAttribute("vertex") === "1",
        edge: cell.getAttribute("edge") === "1",
        parent: cell.getAttribute("parent") ?? undefined,
        source: cell.getAttribute("source") ?? undefined,
        target: cell.getAttribute("target") ?? undefined,
        label: isWrapper ? (el.getAttribute("label") ?? "") : (cell.getAttribute("value") ?? ""),
        style: cell.getAttribute("style") ?? "",
        x: num("x") ?? 0,
        y: num("y") ?? 0,
        width: num("width") ?? 0,
        height: num("height") ?? 0,
        ...(points.length ? { points } : {}),
        attrs: isWrapper ? attrs : undefined,
      });
    }
    return cells;
  }

  /**
   * Everything a user can change in the editor (cells, labels, attributes, styles, geometry and
   * waypoints), independent of how draw.io serializes it.
   * @param {string} xml
   */
  async function diagramSignature(xml) {
    const cells = await parseCells(xml);
    return JSON.stringify(cells.map((c) => ({ ...c, attrs: c.attrs ? Object.entries(c.attrs).sort(([a], [b]) => a.localeCompare(b)) : undefined })));
  }

  /** @param {string} xml */
  function onAutosave(xml) {
    if (!xml || editor.readOnly || !editor.loadedSlug || editor.loadedVersion == null) return;
    clearTimeout(editor.saveTimer);
    // Right after a load, draw.io may re-serialize the diagram. Such autosaves are kept (a real
    // edit, even a formatting-only one, can arrive then too) and compared with the loaded diagram
    // when they are saved: only an identical diagram is skipped.
    const settle = Math.max(0, editor.suppressUntil - Date.now());
    editor.pendingSave = { xml, slug: editor.loadedSlug, version: editor.loadedVersion, afterLoad: settle > 0, loadedXml: editor.loadedXml };
    editor.saveTimer = setTimeout(flushPendingSave, settle + SAVE_DEBOUNCE_MS);
  }

  /**
   * Save pending editor changes now (retrying a failed save) and wait for every queued save. Throws
   * while a save is failing, so model-dependent actions never run on top of unsaved edits.
   */
  async function settleEdits() {
    while (true) {
      flushPendingSave();
      const chain = editor.saveChain;
      await chain;
      if (!editor.pendingSave && editor.saveChain === chain) break;
    }
    if (editor.saveFailure) throw new Error(editor.saveFailure);
  }

  function flushPendingSave() {
    clearTimeout(editor.saveTimer);
    // A newer autosave carries the whole editor state, so it supersedes a failed one.
    const pending = editor.pendingSave ?? editor.failedSave;
    editor.pendingSave = null;
    editor.failedSave = null;
    if (pending) editor.saveChain = editor.saveChain.then(() => saveEdit(pending));
  }

  /** @param {{ xml: string, slug: string, version: number, afterLoad: boolean, loadedXml: string | null }} edit */
  async function saveEdit(edit) {
    // Each autosave carries the whole editor state, so an edit made on top of this page's own
    // earlier save can be rebased onto the version that save produced.
    let base = edit.version;
    for (let guard = 0; guard < 1000 && editor.ownVersions.has(`${edit.slug}:${base}`); guard++) {
      base = /** @type {number} */ (editor.ownVersions.get(`${edit.slug}:${base}`));
    }
    const shown = () => editor.loadedSlug === edit.slug && editor.loadedVersion === base;
    try {
      if (edit.afterLoad && edit.loadedXml && (await diagramSignature(edit.xml)) === (await diagramSignature(edit.loadedXml))) {
        return; // draw.io re-serialized the diagram it just loaded; nothing changed
      }
      const cells = await parseCells(edit.xml);
      const res = await post("api/edit", { slug: edit.slug, baseVersion: base, cells, xml: edit.xml });
      if (res.conflict) {
        editor.failedSave = null;
        editor.saveFailure = "Your last edit was not saved because the diagram changed meanwhile. Review the latest version, then try again.";
        toast("Your last edit was not saved because the diagram changed meanwhile (the agent updated it). The latest version is shown; please redo the edit.", { error: true });
        if (shown()) {
          await refresh();
          await loadDiagram(true);
        }
        return;
      }
      if (res.changed && res.structural) {
        editor.ownVersions.set(`${edit.slug}:${base}`, res.version);
        if (shown()) {
          const key = `${edit.slug}:${res.version}:${highlightKey()}`;
          if (editor.requestedKey === editor.loadedKey) editor.requestedKey = key;
          editor.loadedVersion = res.version;
          editor.loadedKey = key;
        }
        toast(`Saved: ${(res.summary ?? []).slice(0, 3).join("; ")}`);
      }
      editor.saveFailure = null;
    } catch (error) {
      // Keep the edit so the next flush (or a toolbar action) retries it, unless a newer autosave
      // already carries the editor state.
      if (!editor.pendingSave) editor.failedSave = edit;
      editor.saveFailure = `Your last edit could not be saved: ${error instanceof Error ? error.message : String(error)}`;
      toast(`Could not save the edit: ${error instanceof Error ? error.message : String(error)}`, { error: true });
    }
  }

  // ---------------------------------------------------------------- commands from the extension

  /** @param {{ id: string, command: string, payload: any }} cmd */
  async function onCommand(cmd) {
    try {
      let data;
      if (cmd.command === "selection") data = await selectionData();
      else if (cmd.command === "export") data = { data: await agentExport(cmd.payload ?? {}) };
      else throw new Error(`Unknown command ${cmd.command}`);
      await post("api/respond", { id: cmd.id, ok: true, data });
    } catch (error) {
      await post("api/respond", { id: cmd.id, ok: false, error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
    }
  }

  /**
   * Export for the agent: the extension already switched to the design and cleared any highlight;
   * show that design's current version, wait until draw.io has loaded exactly it, then export.
   * @param {{ format?: string, slug?: string, version?: number }} payload
   */
  async function agentExport(payload) {
    const format = String(payload.format ?? "png");
    if (!payload.slug) return (await exportData(format)).data;
    const { slug, version } = payload;
    editor.viewingVersion = null;
    await settleEdits();
    await refresh();
    if (ui.slug !== slug) throw new Error(`The canvas is not showing ${slug}`);
    if (ui.state?.design?.version !== version) throw new Error("The design changed before the export started. Export again.");
    render();
    if (ui.tab !== "diagram") selectTab("diagram");
    else void loadDiagram(false);
    const result = await exportData(format, () => editor.loadedSlug === slug && editor.loadedVersion === version && !editor.loadedHighlighted && !editor.readOnly);
    return result.data;
  }

  // ---------------------------------------------------------------- state + rendering

  /** @type {Promise<void> | null} */
  let refreshing = null;
  let refreshAgain = false;

  async function refresh() {
    if (refreshing) {
      refreshAgain = true;
      return refreshing;
    }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        try {
          ui.state = await get("api/state");
          ui.slug = ui.state.slug;
          if (!ui.policiesDirty) ui.policies = structuredClone(ui.state.policies ?? []);
          render();
          // Not awaited: a slow diagram fetch must not hold up state updates; superseded
          // responses are discarded by loadDiagram's request token.
          if (ui.tab === "diagram") void loadDiagram(false);
        } catch (error) {
          toast(error instanceof Error ? error.message : String(error), { error: true });
        }
      } while (refreshAgain);
    })();
    try {
      await refreshing;
    } finally {
      refreshing = null;
    }
  }

  /** @param {string} tab */
  function selectTab(tab) {
    if (!TABS.includes(tab)) return;
    showTab(tab);
    void postView({ tab }).catch(() => undefined);
  }

  /**
   * Show a tab locally, without telling the extension.
   * @param {string} tab
   */
  function showTab(tab) {
    if (!TABS.includes(tab)) return;
    ui.tab = tab;
    renderTabs();
    if (tab === "diagram") {
      if (!editor.started) startEditor();
      else void loadDiagram(false);
    }
  }

  function renderTabs() {
    const design = ui.state?.design;
    $("home").hidden = Boolean(design);
    for (const btn of document.querySelectorAll(".tabs button")) {
      const tab = /** @type {HTMLElement} */ (btn).dataset.tab;
      btn.setAttribute("aria-selected", String(tab === ui.tab));
      // Roving tabindex: only the selected tab is in the Tab order; arrow keys move between tabs.
      btn.setAttribute("tabindex", tab === ui.tab ? "0" : "-1");
      /** @type {HTMLButtonElement} */ (btn).disabled = !design;
    }
    for (const tab of TABS) $(`tab-${tab}`).hidden = !design || tab !== ui.tab;
  }

  function render() {
    const state = ui.state;
    const design = state?.design;
    renderHeader(state);
    renderTabs();
    renderBanner();
    for (const el of document.querySelectorAll(".needs-design")) /** @type {HTMLButtonElement} */ (el).disabled = !design;
    for (const el of document.querySelectorAll(".needs-diagram")) {
      if (el.tagName === "DETAILS") el.classList.toggle("disabled", !design?.hasDiagram);
      else /** @type {HTMLButtonElement} */ (el).disabled = !design?.hasDiagram;
    }
    if (!design) {
      renderHome(state);
      return;
    }
    // Approval applies to the current version only, never to an older one shown read-only.
    /** @type {HTMLButtonElement} */ ($("btn-approve")).disabled = !design.hasDiagram || editor.viewingVersion != null;
    renderVersions(design);
    renderQuestions(design);
    renderAssessment(design);
    renderDocs();
    renderPolicies();
    $("btn-review").hidden = !design.userEdits?.summary?.length;
  }

  /** @param {any} state */
  function renderHeader(state) {
    const select = /** @type {HTMLSelectElement} */ ($("design-select"));
    const designs = (state?.designs ?? []).map((/** @type {any} */ d) => [d.slug, d.title]);
    renderIfChanged(select, JSON.stringify([designs, state?.slug ?? null]), () => [
      h("option", { value: "", text: designs.length ? "Select a design…" : "No designs yet" }),
      ...designs.map(([slug, title]) => h("option", { value: slug, text: `${title} (${slug})`, selected: slug === state.slug })),
    ]);
    select.value = state?.slug ?? "";
    const design = state?.design;
    const badge = $("status-badge");
    badge.hidden = !design;
    if (design) {
      badge.textContent = design.status;
      badge.dataset.status = design.status;
      $("version-label").textContent = design.version ? `v${design.version}` : "";
    } else {
      $("version-label").textContent = "";
    }
  }

  /** @param {any} state */
  function renderHome(state) {
    const list = $("design-list");
    const designs = state?.designs ?? [];
    list.replaceChildren(
      ...designs.map((/** @type {any} */ d) =>
        h("button", { type: "button", class: "card", onclick: () => run(() => postView({ slug: d.slug, tab: "diagram" })) }, [
          h("strong", { text: d.title }),
          h("span", { class: "muted", text: `${d.status} · v${d.version} · ${d.source}` }),
          h("code", { text: d.slug }),
        ]),
      ),
    );
    if (designs.length === 0) list.replaceChildren(h("p", { class: "muted", text: "No designs in this repository yet." }));
  }

  function renderBanner() {
    const banner = $("banner");
    const design = ui.state?.design;
    const highlight = ui.state?.highlight;
    banner.classList.remove("highlight");
    if (design && highlight?.nodeIds?.length) {
      banner.classList.add("highlight");
      const labels = highlight.nodeIds.map((/** @type {string} */ id) => design.nodes.find((/** @type {any} */ n) => n.id === id)?.label ?? id);
      $("banner-text").textContent = `${highlight.message ? `${highlight.message}: ` : "Highlighted: "}${labels.join(", ")} (read-only while highlighted)`;
      $("banner-actions").replaceChildren(h("button", { type: "button", text: "Clear highlight", onclick: () => run(() => action("clear-highlight")) }));
      banner.hidden = false;
      return;
    }
    if (design?.userEdits?.summary?.length) {
      const edits = design.userEdits.summary;
      $("banner-text").textContent = `You edited the diagram since the agent's version ${design.userEdits.sinceVersion}: ${edits.slice(0, 4).join("; ")}${edits.length > 4 ? ` (+${edits.length - 4} more)` : ""}`;
      $("banner-actions").replaceChildren(h("button", { type: "button", text: "Ask agent to review", onclick: () => run(() => action("review-edits"), "Sent your edits to the agent") }));
      banner.hidden = false;
      return;
    }
    banner.hidden = true;
  }

  /** @param {any} design */
  function renderVersions(design) {
    const select = /** @type {HTMLSelectElement} */ ($("version-select"));
    const current = h("option", { value: "", text: `v${design.version} (current)` });
    const older = (design.versions ?? [])
      .filter((/** @type {any} */ v) => v.version !== design.version)
      .map((/** @type {any} */ v) =>
        h("option", {
          value: String(v.version),
          text: `v${v.version} · ${v.by ?? ""}${v.summary?.[0] ? ` · ${v.summary[0]}` : ""}`.slice(0, 80),
          selected: editor.viewingVersion === v.version,
        }),
      );
    const signature = JSON.stringify([design.slug, design.version, (design.versions ?? []).map((/** @type {any} */ v) => v.version), editor.viewingVersion]);
    renderIfChanged(select, signature, () => [current, ...older]);
    select.disabled = older.length === 0;
    const notice = $("version-notice");
    if (editor.viewingVersion != null) {
      notice.hidden = false;
      notice.replaceChildren(
        h("span", { text: `Viewing version ${editor.viewingVersion} (read-only).` }),
        h("button", {
          type: "button",
          text: "Restore this version",
          onclick: () =>
            run(async () => {
              await action("restore", { version: editor.viewingVersion });
              editor.viewingVersion = null;
              await refresh();
              await loadDiagram(true);
            }, "Restored as a new version"),
        }),
        h("button", { type: "button", text: "Back to current", onclick: () => viewVersion(null) }),
      );
    } else {
      notice.hidden = true;
    }
  }

  /** @param {number | null} version */
  function viewVersion(version) {
    editor.viewingVersion = version;
    render();
    void loadDiagram(true);
  }

  /** @type {{ key: string | null }} */
  const questionsView = { key: null };
  /** @type {Map<string, Record<string, string | string[]>>} Unsent answers per question round. */
  const answerDrafts = new Map();

  /**
   * @param {any} design
   * @param {any} round
   */
  const roundKey = (design, round) => `${design.slug}:${round.round ?? ""}:${round.askedAt ?? ""}`;

  /** @param {any} design */
  function renderQuestions(design) {
    const container = $("questions");
    let pendingSlot = /** @type {HTMLElement | null} */ (container.querySelector(":scope > .questions-pending"));
    let historySlot = /** @type {HTMLElement | null} */ (container.querySelector(":scope > .questions-history"));
    if (!pendingSlot || !historySlot) {
      pendingSlot = h("div", { class: "questions-pending" });
      historySlot = h("div", { class: "questions-history" });
      container.replaceChildren(pendingSlot, historySlot);
    }
    const rounds = design.clarifications ?? [];
    const pending = rounds.find((/** @type {any} */ r) => r.status === "pending");
    const count = $("questions-count");
    count.hidden = !pending;
    count.textContent = pending ? String(pending.questions.length) : "";
    count.classList.toggle("alert", Boolean(pending));

    // The form is rebuilt only for a different round, so state pushes never touch inputs the user
    // is typing in. Drafts restore answers if it is rebuilt (e.g. after switching designs).
    const key = pending ? roundKey(design, pending) : null;
    if (key !== questionsView.key) {
      questionsView.key = key;
      pendingSlot.replaceChildren(...(pending ? [questionForm(design, pending)] : []));
    }

    const answered = rounds.filter((/** @type {any} */ r) => r.status === "answered").reverse();
    renderIfChanged(historySlot, JSON.stringify([Boolean(pending), answered]), () => {
      if (!pending && answered.length === 0) return [h("p", { class: "muted", text: "No questions yet. The agent asks here when the request leaves important gaps." })];
      return answered.map((/** @type {any} */ round) =>
        h("section", { class: "answered" }, [
          h("h2", { text: `Answered${round.answeredAt ? ` ${new Date(round.answeredAt).toLocaleString()}` : ""}` }),
          h(
            "dl",
            {},
            round.questions.flatMap((/** @type {any} */ q) => {
              const a = round.answers?.[q.id];
              return [h("dt", { text: q.question }), h("dd", { text: Array.isArray(a) ? a.join("; ") : (a ?? "—") })];
            }),
          ),
        ]),
      );
    });
  }

  /** @param {HTMLFormElement} form */
  function readFormDraft(form) {
    /** @type {Record<string, string | string[]>} */
    const draft = {};
    for (const el of Array.from(form.elements)) {
      const field = /** @type {HTMLInputElement} */ (el);
      if (!field.name) continue;
      if (field.type === "checkbox" || field.type === "radio") {
        const list = /** @type {string[]} */ (draft[field.name] ?? []);
        if (field.checked) list.push(field.value);
        draft[field.name] = list;
      } else if ("value" in field) {
        draft[field.name] = field.value;
      }
    }
    return draft;
  }

  /**
   * @param {HTMLFormElement} form
   * @param {Record<string, string | string[]> | undefined} draft
   */
  function applyFormDraft(form, draft) {
    if (!draft) return;
    for (const el of Array.from(form.elements)) {
      const field = /** @type {HTMLInputElement} */ (el);
      const saved = draft[field.name];
      if (!field.name || saved === undefined) continue;
      if (field.type === "checkbox" || field.type === "radio") field.checked = Array.isArray(saved) && saved.includes(field.value);
      else field.value = String(saved);
    }
  }

  /**
   * @param {any} design
   * @param {any} round
   */
  function questionForm(design, round) {
    const form = /** @type {HTMLFormElement} */ (h("form", { class: "questions-form" }));
    const key = roundKey(design, round);
    if (round.intro) form.append(h("p", { text: round.intro }));
    for (const q of round.questions) {
      const name = `q-${q.id}`;
      const fieldset = h("fieldset", { class: "question", dataset: { id: q.id } }, [
        h("legend", {}, [q.question, q.required ? h("span", { class: "required", text: " *", title: "Required" }) : null]),
        q.help ? h("p", { class: "help", text: q.help }) : null,
      ]);
      if (q.type === "text") {
        fieldset.append(h("textarea", { name, rows: "3", placeholder: q.placeholder ?? "" }));
      } else {
        const type = q.type === "multi" ? "checkbox" : "radio";
        for (const option of q.options ?? []) {
          fieldset.append(h("label", { class: "option" }, [h("input", { type, name, value: option }), option]));
        }
        if (q.allowOther) fieldset.append(h("input", { type: "text", name: `${name}-other`, placeholder: "Other…" }));
      }
      form.append(fieldset);
    }
    form.append(h("div", { class: "panel-actions" }, [h("button", { type: "submit", class: "primary", text: "Send answers to the agent" })]));
    applyFormDraft(form, answerDrafts.get(key));
    const saveDraft = () => answerDrafts.set(key, readFormDraft(form));
    form.addEventListener("input", (event) => {
      /** @type {HTMLElement} */ (event.target).closest("fieldset")?.classList.remove("invalid");
      saveDraft();
    });
    form.addEventListener("change", saveDraft);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      /** @type {Record<string, string | string[]>} */
      const answers = {};
      let firstInvalid = null;
      for (const q of round.questions) {
        const name = `q-${q.id}`;
        const fieldset = form.querySelector(`fieldset[data-id="${CSS.escape(q.id)}"]`);
        const other = /** @type {HTMLInputElement | null} */ (form.querySelector(`[name="${CSS.escape(`${name}-other`)}"]`))?.value.trim();
        if (q.type === "text") {
          const value = /** @type {HTMLTextAreaElement} */ (form.querySelector(`[name="${CSS.escape(name)}"]`)).value.trim();
          if (value) answers[q.id] = value;
        } else if (q.type === "multi") {
          const values = Array.from(form.querySelectorAll(`[name="${CSS.escape(name)}"]:checked`)).map((el) => /** @type {HTMLInputElement} */ (el).value);
          if (other) values.push(other);
          if (values.length) answers[q.id] = values;
        } else {
          const checked = /** @type {HTMLInputElement | null} */ (form.querySelector(`[name="${CSS.escape(name)}"]:checked`));
          const value = other || checked?.value;
          if (value) answers[q.id] = value;
        }
        const invalid = q.required && answers[q.id] === undefined;
        fieldset?.classList.toggle("invalid", invalid);
        if (invalid && !firstInvalid) firstInvalid = fieldset;
      }
      if (firstInvalid) {
        firstInvalid.scrollIntoView({ behavior: "smooth", block: "center" });
        toast("Please answer the required questions", { error: true });
        return;
      }
      void run(async () => {
        await post("api/answers", { slug: design.slug, answers });
        answerDrafts.delete(key);
        await refresh();
      }, "Answers sent to the agent");
    });
    return form;
  }

  /** @param {any} design */
  function renderAssessment(design) {
    const container = $("assessment");
    const a = design.assessment;
    const count = $("assessment-count");
    if (!a) {
      count.hidden = true;
      container.replaceChildren(h("p", { class: "muted", text: "Not assessed yet. The agent runs the assessment after rendering the diagram, or press Re-assess." }));
      return;
    }
    const open = a.counts.fail + a.counts.warn;
    count.hidden = open === 0;
    count.textContent = String(open);
    count.classList.toggle("alert", a.counts.fail > 0);
    const children = [
      h("p", {}, [
        h("span", { class: `status-pill ${a.status}`, text: a.status.toUpperCase() }),
        ` ${a.counts.pass} pass · ${a.counts.warn} warn · ${a.counts.fail} fail · ${a.counts.info} to review`,
        a.version !== design.version ? h("span", { class: "muted", text: ` · assessed version ${a.version}, current is ${design.version}` }) : null,
      ]),
    ];
    for (const fw of a.pillars ?? []) {
      children.push(
        h("h2", {}, [fw.url ? h("a", { href: fw.url, target: "_blank", rel: "noopener noreferrer", text: fw.name }) : fw.name]),
        h("table", {}, [
          h("thead", {}, [h("tr", {}, [h("th", { text: "Pillar" }), h("th", { text: "Score" }), h("th", { text: "Checks met" })])]),
          h(
            "tbody",
            {},
            fw.pillars.map((/** @type {any} */ p) =>
              h("tr", {}, [h("td", { text: p.name }), h("td", {}, [h("span", { class: "stars", text: stars(p.score) }), p.score != null ? ` ${p.score}/5` : ""]), h("td", { text: `${p.satisfied}/${p.total}` })]),
            ),
          ),
        ]),
      );
    }
    const findings = (a.findings ?? []).filter((/** @type {any} */ f) => ui.showPass || f.status !== "pass");
    const order = { fail: 0, warn: 1, info: 2, pass: 3 };
    /** @type {Map<string, any[]>} */
    const byCategory = new Map();
    for (const f of findings) byCategory.set(f.category, [...(byCategory.get(f.category) ?? []), f]);
    children.push(h("h2", { text: "Findings" }));
    for (const [category, list] of byCategory) {
      children.push(h("h3", { text: category }));
      list.sort((/** @type {any} */ x, /** @type {any} */ y) => (order[x.status] ?? 9) - (order[y.status] ?? 9));
      for (const f of list) {
        children.push(
          h("div", { class: "finding" }, [
            h("span", { class: `status-pill ${f.status}`, text: f.status.toUpperCase() }),
            h("div", { class: "body" }, [
              h("div", { text: f.message }),
              f.status !== "pass" ? h("div", { class: "rec", text: f.recommendation }) : null,
              h("div", {}, [
                ...(f.nodes ?? []).map((/** @type {string} */ id) => h("span", { class: "chip", text: design.nodes.find((/** @type {any} */ n) => n.id === id)?.label ?? id })),
                f.nodes?.length
                  ? h("button", { type: "button", class: "link", text: " Highlight", onclick: () => run(() => action("highlight", { nodeIds: f.nodes, message: f.message })) })
                  : null,
                f.reference ? h("a", { href: f.reference, target: "_blank", rel: "noopener noreferrer", text: " Learn more" }) : null,
              ]),
            ]),
          ]),
        );
      }
    }
    if (findings.length === 0) children.push(h("p", { class: "muted", text: "No open findings." }));
    container.replaceChildren(...children);
  }

  function renderDocs() {
    const design = ui.state?.design;
    if (!design) return;
    renderOverview(design);
    renderMarkdown($("design-doc"), design.docs?.design, "The agent writes design.md (an ADR-style design document with citations) after the design is assessed.");
    renderMarkdown($("sequence-doc"), design.docs?.sequence, "No sequence diagram yet. Generate one from the diagram's connections.");
  }

  /** @param {any} design */
  function renderOverview(design) {
    const src = design.source ?? {};
    const req = design.requirements ?? {};
    const list = (/** @type {string} */ title, /** @type {string[]} */ items) =>
      items?.length ? h("div", {}, [h("strong", { text: title }), h("ul", {}, items.map((i) => h("li", { text: i })))]) : null;
    $("overview").replaceChildren(
      h("div", { class: "overview" }, [
        h("div", {}, [
          h("strong", { text: "Source: " }),
          src.type === "issue"
            ? src.url
              ? h("a", { href: src.url, target: "_blank", rel: "noopener noreferrer", text: `${src.repo ?? ""}#${src.number ?? ""}${src.title ? ` ${src.title}` : ""}` })
              : `${src.repo ?? ""}#${src.number ?? ""}`
            : "prompt",
          design.platforms?.length ? `  ·  Platforms: ${design.platforms.join(", ")}` : "",
          `  ·  Files: docs/architecture/${design.slug}/`,
        ]),
        design.summary ? h("p", { text: design.summary }) : null,
        list("Functional requirements", req.functional),
        list("Non-functional requirements", req.nonFunctional),
        list("Constraints", req.constraints),
        list("Assumptions", req.assumptions),
        design.citations?.length
          ? h("div", {}, [
              h("strong", { text: "References" }),
              h("ul", {}, design.citations.map((/** @type {any} */ c) => h("li", {}, [h("a", { href: c.url, target: "_blank", rel: "noopener noreferrer", text: c.title || c.url })]))),
            ])
          : null,
      ]),
    );
  }

  /**
   * @param {HTMLElement} container
   * @param {string | null | undefined} markdown
   * @param {string} emptyText
   */
  function renderMarkdown(container, markdown, emptyText) {
    const signature = JSON.stringify([markdown ?? null, editor.dark]);
    if (renderedSignatures.get(container) === signature) return;
    renderedSignatures.set(container, signature);
    if (!markdown) {
      container.replaceChildren(h("p", { class: "muted", text: emptyText }));
      return;
    }
    const w = /** @type {any} */ (window);
    if (!w.marked || !w.DOMPurify) {
      container.replaceChildren(h("pre", { text: markdown }));
      return;
    }
    const html = w.DOMPurify.sanitize(w.marked.parse(markdown, { gfm: true }), { USE_PROFILES: { html: true } });
    container.innerHTML = html;
    for (const a of container.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href") ?? "";
      if (/^(https?:|mailto:)/i.test(href)) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
        continue;
      }
      // Relative links point at files next to design.md. The design's artifacts open their tab;
      // other files only exist in the repository, so the link is shown as plain text.
      const file = href.replace(/^\.\//, "").split(/[?#]/)[0];
      const tab = ARTIFACT_TABS[file];
      if (tab) {
        a.setAttribute("href", `#${tab}`);
        a.setAttribute("title", `Open the ${tab} tab`);
        a.addEventListener("click", (event) => {
          event.preventDefault();
          selectTab(tab);
        });
      } else {
        a.removeAttribute("href");
        a.setAttribute("title", `${href} (a file in the repository)`);
      }
    }
    const blocks = Array.from(container.querySelectorAll("pre > code.language-mermaid"));
    if (blocks.length > 0) void renderMermaid(blocks);
  }

  /** @type {Promise<any> | null} */
  let mermaidLoading = null;
  function loadMermaid() {
    mermaidLoading ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "vendor/mermaid.min.js";
      script.onload = () => resolve(/** @type {any} */ (window).mermaid);
      script.onerror = () => reject(new Error("Could not load the Mermaid renderer"));
      document.head.append(script);
    });
    return mermaidLoading;
  }

  let mermaidSeq = 0;
  /** @param {Element[]} blocks */
  async function renderMermaid(blocks) {
    try {
      const m = await loadMermaid();
      m.initialize({ startOnLoad: false, securityLevel: "strict", theme: editor.dark ? "dark" : "default" });
      for (const code of blocks) {
        const pre = code.parentElement;
        if (!pre?.isConnected) continue;
        try {
          const { svg } = await m.render(`mermaid-${++mermaidSeq}`, code.textContent ?? "");
          const figure = h("div", { class: "mermaid-figure" });
          figure.innerHTML = svg;
          pre.replaceWith(figure);
        } catch (error) {
          pre.before(h("p", { class: "muted", text: `Mermaid could not render this block: ${error instanceof Error ? error.message : String(error)}` }));
        }
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { error: true });
    }
  }

  /** Signature of the policies the table currently shows; typing keeps it in sync with ui.policies. */
  let policiesShown = "";
  let policyKeySeq = 0;

  /**
   * Give every policy row a stable identity (its id, or a page-local key for unsaved or id-less
   * rows), so focus and edits follow the policy even when rows are added or removed elsewhere.
   */
  function assignPolicyKeys() {
    const seen = new Set();
    for (const p of ui.policies) {
      if (!p._key) p._key = typeof p.id === "string" && p.id ? `id-${p.id}` : `new-${++policyKeySeq}`;
      if (seen.has(p._key)) p._key = `new-${++policyKeySeq}`;
      seen.add(p._key);
    }
  }

  /** @param {boolean} [force] Rebuild even when the data is unchanged (rows added or removed). */
  function renderPolicies(force = false) {
    // An unreadable policies.json must be fixed in the repository; saving would overwrite it.
    const error = ui.state?.policiesError ?? null;
    const errorEl = $("policies-error");
    errorEl.hidden = !error;
    errorEl.textContent = error ?? "";
    /** @type {HTMLButtonElement} */ ($("btn-save-policies")).disabled = Boolean(error);
    /** @type {HTMLButtonElement} */ ($("btn-add-policy")).disabled = Boolean(error);
    const body = $("policy-rows");
    assignPolicyKeys();
    const signature = JSON.stringify(ui.policies);
    if (!force && signature === policiesShown) return;
    policiesShown = signature;
    withFocusPreserved(body, () => buildPolicyRows(body));
  }

  /** @param {HTMLElement} body */
  function buildPolicyRows(body) {
    body.replaceChildren(
      ...ui.policies.map((p) => {
        const rowKey = p._key;
        const indexOf = () => ui.policies.findIndex((x) => x._key === rowKey);
        const update = (/** @type {string} */ key, /** @type {any} */ value) => {
          const index = indexOf();
          if (index === -1) return;
          ui.policies[index] = { ...ui.policies[index], [key]: value };
          ui.policiesDirty = true;
          policiesShown = JSON.stringify(ui.policies);
        };
        const terms = (/** @type {string} */ kind) => (p.check?.[kind] ?? []).join(", ");
        const setTerms = (/** @type {string} */ kind, /** @type {string} */ value) => {
          const list = value.split(",").map((s) => s.trim()).filter(Boolean);
          const check = { ...(ui.policies[indexOf()]?.check ?? {}), [kind]: list };
          update("check", check);
        };
        return h("tr", {}, [
          h("td", {}, [h("input", { type: "checkbox", "data-focus-key": `${rowKey}:enabled`, checked: p.enabled !== false, onchange: (/** @type {Event} */ e) => update("enabled", /** @type {HTMLInputElement} */ (e.target).checked) })]),
          h("td", {}, [h("input", { type: "text", "data-focus-key": `${rowKey}:category`, value: p.category ?? "", placeholder: "security", oninput: (/** @type {Event} */ e) => update("category", /** @type {HTMLInputElement} */ (e.target).value) })]),
          h("td", {}, [h("input", { type: "text", "data-focus-key": `${rowKey}:rule`, value: p.rule ?? "", placeholder: "Data stays in the EU", oninput: (/** @type {Event} */ e) => update("rule", /** @type {HTMLInputElement} */ (e.target).value) })]),
          h("td", {}, [h("input", { type: "text", "data-focus-key": `${rowKey}:forbid`, value: terms("forbid"), placeholder: "public-ip", oninput: (/** @type {Event} */ e) => setTerms("forbid", /** @type {HTMLInputElement} */ (e.target).value) })]),
          h("td", {}, [h("input", { type: "text", "data-focus-key": `${rowKey}:require`, value: terms("require"), placeholder: "key-vault", oninput: (/** @type {Event} */ e) => setTerms("require", /** @type {HTMLInputElement} */ (e.target).value) })]),
          h("td", {}, [
            h("button", {
              type: "button",
              text: "Remove",
              onclick: () => {
                const index = indexOf();
                if (index !== -1) ui.policies.splice(index, 1);
                ui.policiesDirty = true;
                renderPolicies(true);
              },
            }),
          ]),
        ]);
      }),
    );
    if (ui.policies.length === 0) body.replaceChildren(h("tr", {}, [h("td", { colspan: "6", class: "muted", text: "No policies yet." })]));
  }

  // ---------------------------------------------------------------- toolbar wiring

  function wire() {
    for (const btn of document.querySelectorAll(".tabs button")) {
      btn.addEventListener("click", () => selectTab(/** @type {HTMLElement} */ (btn).dataset.tab ?? "diagram"));
    }
    $("tabs").addEventListener("keydown", (/** @type {KeyboardEvent} */ event) => {
      const buttons = /** @type {HTMLButtonElement[]} */ (Array.from(document.querySelectorAll(".tabs button"))).filter((b) => !b.disabled);
      const index = buttons.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
      if (index === -1 || buttons.length === 0) return;
      /** @type {Record<string, number>} */
      const moves = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buttons.length - 1 };
      if (!(event.key in moves)) return;
      event.preventDefault();
      const next = buttons[(moves[event.key] + buttons.length) % buttons.length];
      selectTab(next.dataset.tab ?? "diagram");
      next.focus();
    });
    $("design-select").addEventListener("change", (/** @type {Event} */ e) => {
      const slug = /** @type {HTMLSelectElement} */ (e.target).value || null;
      editor.viewingVersion = null;
      void run(() => postView({ slug }));
    });
    $("version-select").addEventListener("change", (/** @type {Event} */ e) => {
      const value = /** @type {HTMLSelectElement} */ (e.target).value;
      viewVersion(value ? Number(value) : null);
    });
    $("btn-approve").addEventListener("click", () =>
      run(async () => {
        if (editor.viewingVersion != null) throw new Error("You are viewing an older version. Go back to the current version to approve it.");
        // Approve the design selected when the button was pressed, never one selected meanwhile.
        const slug = ui.slug;
        await settleEdits();
        if (ui.slug !== slug) throw new Error("The selected design changed before approval. Nothing was approved.");
        if (ui.tab === "diagram" && !editorShows(() => editor.loadedSlug === slug)) {
          throw new Error("Wait for the current diagram to finish loading before approving.");
        }
        const shown = editor.loadedSlug === slug && editor.loadedVersion != null && !editor.readOnly;
        // Approve exactly the version the user looked at; the extension rejects it if it moved on.
        await action("approve", { slug, version: shown ? editor.loadedVersion : ui.state?.design?.version });
      }, "Approved. The agent was notified."),
    );
    $("btn-publish").addEventListener("click", () => {
      if (window.confirm("Ask the agent to export, commit this design on a branch, open a pull request and comment on the issue?")) {
        void run(() => action("publish"), "Publish request sent to the agent");
      }
    });
    $("btn-changes").addEventListener("click", async () => {
      const text = await promptDialog("Request changes", "Describe what the agent should change in the design.", "e.g. Use Azure Container Apps instead of AKS and add a Redis cache");
      if (text) void run(() => action("request-changes", { text }), "Sent to the agent");
    });
    $("btn-explain").addEventListener("click", () =>
      run(async () => {
        const selection = await selectionData();
        if (selection.nodes.length === 0) throw new Error("Select one or more components in the diagram first");
        await action("explain", { nodes: selection.nodes });
      }, "Asked the agent to explain the selection"),
    );
    $("btn-replace").addEventListener("click", async () => {
      const selection = await run(() => selectionData());
      if (!selection) return;
      if (/** @type {any} */ (selection).nodes.length === 0) {
        toast("Select one or more components in the diagram first", { error: true });
        return;
      }
      const names = /** @type {any} */ (selection).nodes.map((/** @type {any} */ n) => n.label).join(", ");
      const text = await promptDialog(`Replace ${names}`, "Describe the replacement. The agent updates connected components too.", "e.g. Azure Cosmos DB for NoSQL");
      if (text) void run(() => action("replace", { nodes: /** @type {any} */ (selection).nodes, text }), "Sent to the agent");
    });
    $("btn-review").addEventListener("click", () => run(() => action("review-edits"), "Sent your edits to the agent"));
    $("btn-fix").addEventListener("click", () => run(() => action("fix"), "Layout fixed"));
    const reassess = () =>
      run(async () => {
        await action("reassess");
        selectTab("assessment");
      }, "Assessment updated");
    $("btn-reassess").addEventListener("click", reassess);
    $("btn-reassess-2").addEventListener("click", reassess);
    $("btn-sequence").addEventListener("click", () => run(() => action("sequence"), "Sequence diagram generated"));
    $("show-pass").addEventListener("change", (/** @type {Event} */ e) => {
      ui.showPass = /** @type {HTMLInputElement} */ (e.target).checked;
      if (ui.state?.design) renderAssessment(ui.state.design);
    });
    for (const btn of document.querySelectorAll("[data-export]")) {
      btn.addEventListener("click", () => {
        /** @type {HTMLDetailsElement} */ (btn.closest("details")).open = false;
        const format = /** @type {HTMLElement} */ (btn).dataset.export ?? "png";
        void run(async () => {
          // Exports become the design's canonical images, so only the current, unhighlighted
          // diagram can be exported. The result is bound to the design and version it showed.
          if (editor.viewingVersion != null) throw new Error("You are viewing an older version. Go back to the current version to export.");
          if (highlightKey()) throw new Error("Clear the highlight before exporting.");
          const slug = ui.slug;
          if (!slug) throw new Error("No design selected");
          await settleEdits();
          const result = await exportData(format, () => editor.loadedSlug === slug && !editor.loadedHighlighted && !editor.readOnly);
          const res = await action("export", { slug: result.slug, format, data: result.data, version: result.version });
          toast(`Saved ${res.file}`);
        });
      });
    }
    $("btn-open-drawio").addEventListener("click", () =>
      run(async () => {
        const { url } = await action("share");
        const opened = window.open(url, "_blank", "noopener,noreferrer");
        if (!opened) {
          toast(h("span", {}, ["Pop-up blocked. ", h("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: "Open in draw.io" })]), { ms: 15000 });
        }
      }),
    );
    $("btn-add-policy").addEventListener("click", () => {
      const policy = { category: "governance", rule: "", enabled: true, _key: `new-${++policyKeySeq}` };
      ui.policies.push(policy);
      ui.policiesDirty = true;
      renderPolicies(true);
      /** @type {HTMLInputElement | null} */ ($("policy-rows").querySelector(`[data-focus-key="${CSS.escape(policy._key)}:rule"]`))?.focus();
    });
    $("btn-save-policies").addEventListener("click", () =>
      run(async () => {
        await post("api/policies", { policies: ui.policies.filter((p) => String(p.rule ?? "").trim()).map(({ _key, ...p }) => p) });
        ui.policiesDirty = false;
        await refresh();
      }, "Policies saved"),
    );
  }

  // ---------------------------------------------------------------- events from the extension

  function connectEvents() {
    const events = new EventSource(BASE + "events");
    events.addEventListener("view", (e) => {
      const view = JSON.parse(/** @type {MessageEvent} */ (e).data);
      const slugChanged = view.slug !== ui.slug;
      if (view.viewId && ownViews.delete(view.viewId)) {
        // The echo of this page's own view post. Older echoes are superseded by later local choices
        // and never change the tab; the latest one reconciles it (an agent view can switch the tab
        // between the post and its echo). A design change still needs a full refresh.
        if (view.viewId === latestOwnView && view.tab && view.tab !== ui.tab) showTab(view.tab);
        if (slugChanged) {
          editor.viewingVersion = null;
          void refresh().then(() => loadDiagram(true));
        } else if (refreshing) void refresh();
        return;
      }
      if (slugChanged) editor.viewingVersion = null;
      if (view.tab && view.tab !== ui.tab) {
        ui.tab = view.tab;
        if (view.tab === "diagram" && !editor.started) startEditor();
      }
      void refresh().then(() => (slugChanged ? loadDiagram(true) : undefined));
    });
    events.addEventListener("changed", (e) => {
      // A change caused by this page's own save: let the save finish (it records the new version)
      // so the refresh does not reload the editor under the user.
      const change = JSON.parse(/** @type {MessageEvent} */ (e).data);
      if (change.fromThisCanvas) void editor.saveChain.then(refresh);
      else void refresh();
    });
    events.addEventListener("command", (e) => void onCommand(JSON.parse(/** @type {MessageEvent} */ (e).data)));
  }

  initTheme();
  wire();
  connectEvents();
  void refresh().then(() => {
    if (ui.state?.design && ui.tab === "diagram" && !editor.started) startEditor();
  });
})();
