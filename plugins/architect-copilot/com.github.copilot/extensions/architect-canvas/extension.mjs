// @ts-check
// architect-canvas extension entry point: wiring only. Declarations come from extension.json
// (generated from lib/app/manifest.mjs by scripts/build-manifest.mjs); this file adds handlers.
// Never write to stdout here: it is the JSON-RPC channel. Use session.log.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import { CanvasActionError, CanvasHost } from "./lib/app/canvas.mjs";
import { createDesignService, ServiceError } from "./lib/app/service.mjs";
import { DesignStore, resolveRepoRoot } from "./lib/app/store.mjs";
import { createToolHandlers } from "./lib/app/tools.mjs";
import { getDefaultRegistry } from "./lib/providers/index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(HERE, "extension.json"), "utf8"));

/** @type {import("@microsoft/copilot-sdk/extension").CopilotSessionLike | null} */
let joined = null;
/** @type {string | undefined} */
let lastWorkingDirectory;
/** @type {Map<string, import("./lib/app/service.mjs").DesignService>} */
const services = new Map();

/**
 * @param {string} message
 * @param {"info" | "warning" | "error"} [level]
 */
function log(message, level = "info") {
  joined?.log(`[architect-canvas] ${message}`, { level, ephemeral: level === "info" }).catch(() => undefined);
}

/**
 * One design service per repository root. Version snapshots go to the session workspace
 * (files/architect) once it is known; canvas rehydration can run before joinSession resolves.
 * @param {string | undefined} [workingDirectory]
 * @param {string | undefined} [workspacePath]
 */
function getService(workingDirectory, workspacePath) {
  if (workingDirectory) lastWorkingDirectory = workingDirectory;
  const root = resolveRepoRoot(workingDirectory ?? lastWorkingDirectory ?? process.cwd());
  const workspace = workspacePath ?? joined?.workspacePath;
  const scratchDir = workspace ? path.join(workspace, "files", "architect") : undefined;
  let service = services.get(root);
  if (!service) {
    service = createDesignService(new DesignStore({ root, scratchDir }), getDefaultRegistry());
    services.set(root, service);
  } else if (scratchDir && service.store.scratchDir !== scratchDir) {
    service.store.scratchDir = scratchDir;
  }
  return service;
}

/** @param {unknown} error */
function toCanvasError(error) {
  if (error instanceof CanvasError) return error;
  if (error instanceof CanvasActionError) return new CanvasError(error.code, error.message);
  if (error instanceof ServiceError) return new CanvasError("invalid_request", error.message);
  log(`canvas callback failed: ${error instanceof Error ? error.stack : String(error)}`, "error");
  return new CanvasError("internal_error", error instanceof Error ? error.message : String(error));
}

const host = new CanvasHost({ webDir: path.join(HERE, "web"), log });

/** @param {string} name */
const actionHandler = (name) => async (/** @type {import("@microsoft/copilot-sdk/extension").CanvasActionContext} */ ctx) => {
  if (ctx.workingDirectory) lastWorkingDirectory = ctx.workingDirectory;
  const instance = host.get(ctx.instanceId);
  if (!instance) throw new CanvasError("not_open", "This architect canvas instance is not open. Call open_canvas first.");
  try {
    return await instance.invokeAction(name, ctx.input ?? {});
  } catch (error) {
    throw toCanvasError(error);
  }
};

const declaration = manifest.canvases[0];
const canvas = createCanvas({
  ...declaration,
  actions: declaration.actions.map((/** @type {{ name: string }} */ action) => ({ ...action, handler: actionHandler(action.name) })),
  open: async (ctx) => {
    try {
      const service = getService(ctx.workingDirectory, ctx.session?.workspacePath);
      return await host.open({ instanceId: ctx.instanceId, service, session: ctx.session, input: ctx.input });
    } catch (error) {
      throw toCanvasError(error);
    }
  },
  onClose: (ctx) => host.close(ctx.instanceId),
});

const toolHandlers = createToolHandlers(() => getService(), { onChange: (slug, event) => host.notify(slug, event), log });

joined = await joinSession({
  canvases: { definitions: [canvas] },
  tools: {
    definitions: manifest.tools.map((/** @type {{ name: string }} */ tool) => ({ ...tool, handler: toolHandlers[tool.name] })),
  },
});

process.on("exit", () => host.closeAll());
