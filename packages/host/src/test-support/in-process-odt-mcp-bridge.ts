import {
  ODT_HTML_PREVIEW_TOOL_NAME,
  type OdtBrowserToolName,
  type OdtSessionToolName,
  type OdtSubagentToolName,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { JSONType } from "zod";
import type { CallerChainResolver } from "../application/agent-sessions/caller-chain-resolver";
import { executeOdtMcpBrowserTool } from "../application/mcp/odt-mcp-bridge-browser-tools";
import { executePublishHtml } from "../application/mcp/odt-mcp-bridge-mutation-tools";
import {
  createOdtMcpServerTools,
  type OdtMcpTaskToolName,
} from "../application/mcp/odt-mcp-bridge-service";
import type {
  CreateOdtMcpToolContextInput,
  OdtMcpRunnerToolContext,
} from "../application/mcp/odt-mcp-bridge-tool-context";
import { toForwardedToolCall } from "../application/mcp/odt-mcp-tool-forwarding";

/**
 * The runner part and the server part of the ODT tools in one process. The runner composition runs
 * the same parts with the runner link between them.
 */
export const createOdtMcpBridgeService = ({
  callerChains,
  browserAgentTools,
  browserCallers,
  sessionHtmlPreviews,
  ...server
}: CreateOdtMcpToolContextInput &
  OdtMcpRunnerToolContext & {
    /** The runner part of the caller resolution: the caller chain of a native caller. */
    callerChains: CallerChainResolver;
  }) => {
  const tools = createOdtMcpServerTools(server);
  const local = { browserAgentTools, browserCallers, sessionHtmlPreviews };
  return {
    ...tools,
    invoke(toolName: OdtMcpTaskToolName, body: JSONType) {
      // HTML previews read local files, so they run where the runtime runs.
      if (toolName === ODT_HTML_PREVIEW_TOOL_NAME) return executePublishHtml(local, body);
      return toForwardedToolCall(callerChains, toolName, body).pipe(
        Effect.flatMap((call) => tools.invokeForwarded(toolName, call.body, call.caller)),
      );
    },
    invokeRoutineTool: () => Effect.die(new Error("Unexpected Routine tool call.")),
    invokeBrowserTool: (toolName: OdtBrowserToolName, input: JSONType) =>
      executeOdtMcpBrowserTool(local, toolName, input),
    invokeSessionTool: (toolName: OdtSessionToolName | OdtSubagentToolName, body: JSONType) =>
      toForwardedToolCall(callerChains, toolName, body).pipe(
        Effect.flatMap((call) =>
          tools.invokeForwardedSessionTool(toolName, call.body, call.caller),
        ),
      ),
  };
};
