import { ODT_MCP_SERVER_MODE_ENV, ODT_MCP_WORKFLOWS_SERVER_MODE } from "@openducktor/contracts";

/**
 * The environment of the `openducktor_workflows` server of a Workflow designer session. It keeps
 * the workspace binding of the `openducktor` server, drops its tool list, and selects the
 * workflows server mode. The command stays the same.
 */
export const toWorkflowsMcpEnvironment = <Environment extends Readonly<Record<string, string>>>(
  environment: Environment,
) => {
  const { ODT_ALLOWED_TOOLS: _, ...binding } = environment;
  return { ...binding, [ODT_MCP_SERVER_MODE_ENV]: ODT_MCP_WORKFLOWS_SERVER_MODE };
};
