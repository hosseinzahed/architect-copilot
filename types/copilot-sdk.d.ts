// Minimal ambient types for the Copilot SDK extension entry point. The runtime resolves
// `@microsoft/copilot-sdk/extension` automatically; these declarations only exist so `tsc --checkJs`
// can type-check the extension without installing the SDK. See the installed SDK's `canvas.d.ts`
// and `extension.d.ts` for the authoritative signatures.
declare module "@microsoft/copilot-sdk/extension" {
  export interface CopilotSessionLike {
    readonly sessionId: string;
    readonly workspacePath?: string;
    send(options: { prompt: string; attachments?: unknown[] }): Promise<unknown>;
    log(message: string, options?: { level?: "info" | "warning" | "error"; ephemeral?: boolean }): Promise<void>;
  }

  export interface CanvasContextBase {
    readonly sessionId: string;
    readonly extensionId: string;
    readonly canvasId: string;
    readonly instanceId: string;
    readonly workingDirectory?: string;
    readonly session: CopilotSessionLike;
  }

  export interface CanvasOpenContext extends CanvasContextBase {
    readonly input?: any;
    readonly reason?: string;
  }

  export interface CanvasActionContext extends CanvasContextBase {
    readonly actionName: string;
    readonly input?: any;
  }

  export interface CanvasAction {
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
    handler: (ctx: CanvasActionContext) => Promise<unknown> | unknown;
  }

  export interface CanvasOptions {
    id: string;
    displayName: string;
    description: string;
    icon?: string;
    inputSchema?: Record<string, unknown>;
    actions?: CanvasAction[];
    open: (ctx: CanvasOpenContext) => Promise<{ url?: string; title?: string; status?: string }> | { url?: string; title?: string; status?: string };
    onClose?: (ctx: CanvasContextBase) => Promise<void> | void;
  }

  export class CanvasError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
  }

  export function createCanvas(options: CanvasOptions): unknown;

  export interface ToolInvocation {
    sessionId: string;
    toolCallId: string;
    toolName: string;
  }

  export interface ToolDefinition {
    name: string;
    description: string;
    parameters?: Record<string, unknown>;
    handler: (args: any, invocation: ToolInvocation) => Promise<unknown> | unknown;
    [key: string]: unknown;
  }

  export function joinSession(options: {
    canvases?: { definitions: unknown[] };
    tools?: { definitions: ToolDefinition[] };
    [key: string]: unknown;
  }): Promise<CopilotSessionLike>;
}
