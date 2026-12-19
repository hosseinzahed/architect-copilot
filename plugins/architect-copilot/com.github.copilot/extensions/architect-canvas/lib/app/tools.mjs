// @ts-check
// Handlers for the architect_* agent tools. Each handler resolves the design service for the
// current working directory, runs one operation and returns compact JSON for the model. Expected
// failures are returned as { resultType: "failure" } so the model sees the reason.
import { ServiceError } from "./service.mjs";

/**
 * @typedef {import("./service.mjs").DesignService} DesignService
 * @typedef {{ textResultForLlm: string, resultType: "success" | "failure" }} ToolResult
 */

/** @param {unknown} data @returns {ToolResult} */
export function ok(data) {
  return { textResultForLlm: typeof data === "string" ? data : JSON.stringify(data), resultType: "success" };
}

/** @param {unknown} error @returns {ToolResult} */
export function fail(error) {
  const message = error instanceof ServiceError || error instanceof Error ? error.message : String(error);
  const data = error instanceof ServiceError && error.data ? ` ${JSON.stringify(error.data)}` : "";
  return { textResultForLlm: `Error: ${message}${data}`, resultType: "failure" };
}

/**
 * @param {() => DesignService} getService
 * @param {{ onChange?: (slug: string, event: { focus?: boolean, tab?: string }) => void, log?: (message: string, level?: "info" | "warning" | "error") => void }} [hooks]
 * @returns {Record<string, (args: any) => Promise<ToolResult>>}
 */
export function createToolHandlers(getService, hooks = {}) {
  /**
   * @param {string} name
   * @param {(service: DesignService, args: any) => Promise<unknown> | unknown} run
   */
  const wrap = (name, run) => async (/** @type {any} */ args) => {
    try {
      return ok(await run(getService(), args ?? {}));
    } catch (error) {
      if (!(error instanceof ServiceError)) hooks.log?.(`${name} failed: ${error instanceof Error ? error.stack : String(error)}`, "error");
      return fail(error);
    }
  };
  const focus = (/** @type {string} */ slug, /** @type {string} */ tab) => hooks.onChange?.(slug, { focus: true, tab });

  return {
    architect_create_design: wrap("architect_create_design", (s, a) => s.createDesign(a)),
    architect_update_design: wrap("architect_update_design", (s, a) => s.updateDesign(a)),
    architect_get_state: wrap("architect_get_state", (s, a) => s.getState(a.slug, { includeDiagram: a.includeDiagram })),
    architect_render_diagram: wrap("architect_render_diagram", async (s, a) => {
      const result = await s.renderDiagram(a.slug, a.diagram, { keepLayout: a.keepLayout === true });
      focus(a.slug, "diagram");
      return result;
    }),
    architect_patch_diagram: wrap("architect_patch_diagram", async (s, a) => {
      const result = await s.patchDiagram(a.slug, a.baseVersion, a.operations);
      focus(a.slug, "diagram");
      return result;
    }),
    architect_fix_diagram: wrap("architect_fix_diagram", async (s, a) => {
      const result = await s.fixDiagram(a.slug, { focus: a.focus });
      focus(a.slug, "diagram");
      return result;
    }),
    architect_assess: wrap("architect_assess", async (s, a) => {
      const result = await s.assess(a.slug, { focus: a.focus });
      focus(a.slug, "assessment");
      return result;
    }),
    architect_sequence: wrap("architect_sequence", async (s, a) => {
      const result = await s.sequence(a.slug, { title: a.title });
      focus(a.slug, "sequence");
      return result;
    }),
    architect_list_designs: wrap("architect_list_designs", (s) => s.listDesigns()),
    architect_list_providers: wrap("architect_list_providers", (s, a) => s.listProviders(a)),
  };
}
