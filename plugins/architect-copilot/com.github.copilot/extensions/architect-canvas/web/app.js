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

  /** @param {string} id @returns {any} */
  const $ = (id) => document.getElementById(id);
  const frame = /** @type {HTMLIFrameElement} */ ($("drawio"));

  /** @type {{ slug: string | null, tab: string, state: any, showPass: boolean, policies: any[], policiesDirty: boolean }} */
  const ui = { slug: null, tab: "diagram", state: null, showPass: false, policies: [], policiesDirty: false };
  const editor = {
    started: false,
    ready: false,
    dark: false,
    /** @type {string | null} */
    loadedKey: null,
    /** @type {number | null} */
    loadedVersion: null,
    /** @type {number | null} */
    viewingVersion: null,
    readOnly: false,
    suppressUntil: 0,
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    saveTimer: undefined,
    /** @type {{ xml: string, slug: string, version: number } | null} */
    pendingSave: null,
    /** Saves run one after another so each can rebase onto the version the previous one produced. */
    saveChain: Promise.resolve(),
    /** @type {Map<string, number>} "slug:version" → version this page's own save turned it into */
    ownVersions: new Map(),
    /** @type {string | null} */
    loadedSlug: null,
    /** @type {Array<{ id: number, resolve: (v: any) => void, reject: (e: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
    pendingExports: [],
    /** @type {Array<() => void>} */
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
   * @param {string} action
   * @param {Record<string, unknown>} [extra]
   */
  const action = (action, extra = {}) => post("api/action", { slug: ui.slug, action, ...extra });

  /** Ids of this page's own api/view posts, so their SSE echoes are not applied a second time. */
  const ownViews = new Set();
  let viewSeq = 0;
  /** @param {{ slug?: string | null, tab?: string }} view */
  function postView(view) {
    const viewId = `${Date.now().toString(36)}-${++viewSeq}`;
    ownViews.add(viewId);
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
    editor.loadedKey = null;
    frame.src = drawioUrl();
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
        editor.loadedKey = null;
        void loadDiagram(true);
        break;
      case "load":
        editor.suppressUntil = Date.now() + 1200;
        for (const resolve of editor.readyWaiters.splice(0)) resolve();
        break;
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
    const version = editor.viewingVersion ?? design.version;
    const key = `${design.slug}:${version}:${highlightKey()}`;
    if (!force && key === editor.loadedKey) return;
    // An edit captured against the diagram being replaced is saved against that diagram's own
    // slug and version (the server rejects it as a conflict if the version moved on).
    flushPendingSave();
    // Until the new diagram is in the editor, autosaves still describe the old one: ignore them.
    editor.loadedVersion = null;
    editor.loadedSlug = null;
    editor.loadedKey = key;
    const res = await get(`api/diagram${editor.viewingVersion != null ? `?version=${editor.viewingVersion}` : ""}`).catch((error) => {
      toast(error.message, { error: true });
      return null;
    });
    if (!res?.xml) return;
    editor.loadedVersion = res.version;
    editor.loadedSlug = design.slug;
    editor.readOnly = !res.current || Boolean(res.highlighted);
    editor.suppressUntil = Date.now() + 1500;
    toDrawio({ action: "load", xml: res.xml, autosave: editor.readOnly ? 0 : 1, fit: 1 });
  }

  function waitForEditor(timeoutMs = 25000) {
    if (ui.tab !== "diagram") selectTab("diagram");
    if (!editor.started) startEditor();
    if (editor.ready && editor.loadedKey) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The diagram editor did not finish loading")), timeoutMs);
      editor.readyWaiters.push(() => {
        clearTimeout(timer);
        resolve(undefined);
      });
    });
  }

  /**
   * @param {Record<string, unknown>} params
   * @returns {Promise<any>}
   */
  async function drawioExport(params) {
    await waitForEditor();
    const id = ++editor.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        editor.pendingExports = editor.pendingExports.filter((p) => p.id !== id);
        reject(new Error("draw.io did not return the export"));
      }, 30000);
      editor.pendingExports.push({ id, resolve, reject, timer });
      toDrawio({ action: "export", requestId: id, spin: "Exporting", ...params });
    });
  }

  /** @param {string} format */
  async function exportData(format) {
    const params = format === "png" ? { format: "png", border: 10, scale: 2 } : { format, border: 10 };
    const msg = await drawioExport(params);
    if (!msg?.data) throw new Error(msg?.message?.error || "Export returned no data");
    return String(msg.data);
  }

  async function selectionData() {
    const msg = await drawioExport({ format: "json", selection: true });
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
        attrs: isWrapper ? attrs : undefined,
      });
    }
    return cells;
  }

  /** @param {string} xml */
  function onAutosave(xml) {
    if (!xml || editor.readOnly || Date.now() < editor.suppressUntil || !editor.loadedSlug || editor.loadedVersion == null) return;
    clearTimeout(editor.saveTimer);
    editor.pendingSave = { xml, slug: editor.loadedSlug, version: editor.loadedVersion };
    editor.saveTimer = setTimeout(flushPendingSave, SAVE_DEBOUNCE_MS);
  }

  function flushPendingSave() {
    clearTimeout(editor.saveTimer);
    const pending = editor.pendingSave;
    editor.pendingSave = null;
    if (pending) editor.saveChain = editor.saveChain.then(() => saveEdit(pending));
  }

  /** @param {{ xml: string, slug: string, version: number }} edit */
  async function saveEdit(edit) {
    // Each autosave carries the whole editor state, so an edit made on top of this page's own
    // earlier save can be rebased onto the version that save produced.
    let base = edit.version;
    for (let guard = 0; guard < 1000 && editor.ownVersions.has(`${edit.slug}:${base}`); guard++) {
      base = /** @type {number} */ (editor.ownVersions.get(`${edit.slug}:${base}`));
    }
    const shown = () => editor.loadedSlug === edit.slug && editor.loadedVersion === base;
    try {
      const cells = await parseCells(edit.xml);
      const res = await post("api/edit", { slug: edit.slug, baseVersion: base, cells, xml: edit.xml });
      if (res.conflict) {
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
          editor.loadedVersion = res.version;
          editor.loadedKey = `${edit.slug}:${res.version}:${highlightKey()}`;
        }
        toast(`Saved: ${(res.summary ?? []).slice(0, 3).join("; ")}`);
      }
    } catch (error) {
      toast(`Could not save the edit: ${error instanceof Error ? error.message : String(error)}`, { error: true });
    }
  }

  // ---------------------------------------------------------------- commands from the extension

  /** @param {{ id: string, command: string, payload: any }} cmd */
  async function onCommand(cmd) {
    try {
      let data;
      if (cmd.command === "selection") data = await selectionData();
      else if (cmd.command === "export") data = { data: await exportData(String(cmd.payload?.format ?? "png")) };
      else throw new Error(`Unknown command ${cmd.command}`);
      await post("api/respond", { id: cmd.id, ok: true, data });
    } catch (error) {
      await post("api/respond", { id: cmd.id, ok: false, error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
    }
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
          if (ui.tab === "diagram") await loadDiagram(false);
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
    ui.tab = tab;
    renderTabs();
    if (tab === "diagram") {
      if (!editor.started) startEditor();
      else void loadDiagram(false);
    }
    void postView({ tab }).catch(() => undefined);
  }

  function renderTabs() {
    const design = ui.state?.design;
    $("home").hidden = Boolean(design);
    for (const btn of document.querySelectorAll(".tabs button")) {
      const tab = /** @type {HTMLElement} */ (btn).dataset.tab;
      btn.setAttribute("aria-selected", String(tab === ui.tab));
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
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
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

  /** @param {boolean} [force] Rebuild even when the data is unchanged (rows added or removed). */
  function renderPolicies(force = false) {
    const body = $("policy-rows");
    const signature = JSON.stringify(ui.policies);
    if (!force && signature === policiesShown) return;
    policiesShown = signature;
    withFocusPreserved(body, () => buildPolicyRows(body));
  }

  /** @param {HTMLElement} body */
  function buildPolicyRows(body) {
    body.replaceChildren(
      ...ui.policies.map((p, index) => {
        const update = (/** @type {string} */ key, /** @type {any} */ value) => {
          ui.policies[index] = { ...ui.policies[index], [key]: value };
          ui.policiesDirty = true;
          policiesShown = JSON.stringify(ui.policies);
        };
        const terms = (/** @type {string} */ kind) => (p.check?.[kind] ?? []).join(", ");
        const setTerms = (/** @type {string} */ kind, /** @type {string} */ value) => {
          const list = value.split(",").map((s) => s.trim()).filter(Boolean);
          const check = { ...(ui.policies[index].check ?? {}), [kind]: list };
          update("check", check);
        };
        return h("tr", {}, [
          h("td", {}, [h("input", { type: "checkbox", "data-focus-key": `${index}:enabled`, checked: p.enabled !== false, onchange: (/** @type {Event} */ e) => update("enabled", /** @type {HTMLInputElement} */ (e.target).checked) })]),
          h("td", {}, [h("input", { type: "text", "data-focus-key": `${index}:category`, value: p.category ?? "", placeholder: "security", oninput: (/** @type {Event} */ e) => update("category", /** @type {HTMLInputElement} */ (e.target).value) })]),
          h("td", {}, [h("input", { type: "text", "data-focus-key": `${index}:rule`, value: p.rule ?? "", placeholder: "Data stays in the EU", oninput: (/** @type {Event} */ e) => update("rule", /** @type {HTMLInputElement} */ (e.target).value) })]),
          h("td", {}, [h("input", { type: "text", "data-focus-key": `${index}:forbid`, value: terms("forbid"), placeholder: "public-ip", oninput: (/** @type {Event} */ e) => setTerms("forbid", /** @type {HTMLInputElement} */ (e.target).value) })]),
          h("td", {}, [h("input", { type: "text", "data-focus-key": `${index}:require`, value: terms("require"), placeholder: "key-vault", oninput: (/** @type {Event} */ e) => setTerms("require", /** @type {HTMLInputElement} */ (e.target).value) })]),
          h("td", {}, [
            h("button", {
              type: "button",
              text: "Remove",
              onclick: () => {
                ui.policies.splice(index, 1);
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
    $("design-select").addEventListener("change", (/** @type {Event} */ e) => {
      const slug = /** @type {HTMLSelectElement} */ (e.target).value || null;
      editor.viewingVersion = null;
      void run(() => postView({ slug }));
    });
    $("version-select").addEventListener("change", (/** @type {Event} */ e) => {
      const value = /** @type {HTMLSelectElement} */ (e.target).value;
      viewVersion(value ? Number(value) : null);
    });
    $("btn-approve").addEventListener("click", () => run(() => action("approve"), "Approved. The agent was notified."));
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
          const data = await exportData(format);
          const res = await action("export", { format, data });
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
      ui.policies.push({ category: "governance", rule: "", enabled: true });
      ui.policiesDirty = true;
      renderPolicies(true);
      /** @type {HTMLInputElement | null} */ ($("policy-rows").querySelector(`[data-focus-key="${ui.policies.length - 1}:rule"]`))?.focus();
    });
    $("btn-save-policies").addEventListener("click", () =>
      run(async () => {
        await post("api/policies", { policies: ui.policies.filter((p) => String(p.rule ?? "").trim()) });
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
      // The echo of this page's own tab selection: the tab is already shown, and applying an older
      // echo after quicker clicks would flip it back.
      if (view.viewId && ownViews.delete(view.viewId) && !slugChanged) return;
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
