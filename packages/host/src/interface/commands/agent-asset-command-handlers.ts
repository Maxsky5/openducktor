import {
  AGENT_ASSET_COMMAND_CONTRACTS,
  SESSION_MCP_COMMAND_CONTRACTS,
  type SchemaCommandContract,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentAssetService } from "../../application/agent-assets/agent-asset-service";
import type { SessionMcpService } from "../../application/agent-assets/session-mcp-service";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import type { HostCommandArgs } from "./command-inputs";

const envelopeSchema = z.object({ input: z.unknown() }).strict();

const handler =
  <Input, Result>(
    contract: SchemaCommandContract<Input, Result>,
    invoke: (input: Input) => Effect.Effect<Result, HostError>,
  ) =>
  (args: HostCommandArgs): Effect.Effect<Result, HostError> =>
    Effect.gen(function* () {
      const input = yield* Effect.try({
        try: () => contract.inputSchema.parse(envelopeSchema.parse(args).input),
        catch: (cause) =>
          new HostValidationError({
            field: "input",
            message: `The ${contract.command} input is invalid. Reload the agent assets and retry.`,
            cause,
          }),
      });
      const result = yield* invoke(input);
      return yield* Effect.try({
        try: () => contract.responseSchema.parse(result),
        catch: (cause) =>
          new HostValidationError({
            field: "result",
            message: `The runtime returned invalid agent asset data for ${contract.command}. Check the host logs and update the runtime.`,
            cause,
          }),
      });
    });

export const createAgentAssetCommandHandlers = (
  service: AgentAssetService,
  sessionMcp: Pick<SessionMcpService, "options">,
) =>
  ({
    agent_assets_list: handler(AGENT_ASSET_COMMAND_CONTRACTS.list, service.list),
    agent_assets_mcp_connections: handler(
      AGENT_ASSET_COMMAND_CONTRACTS.mcpConnections,
      service.mcpConnections,
    ),
    agent_asset_save: handler(AGENT_ASSET_COMMAND_CONTRACTS.save, service.save),
    agent_asset_delete: handler(AGENT_ASSET_COMMAND_CONTRACTS.delete, service.delete),
    agent_asset_set_enabled: handler(AGENT_ASSET_COMMAND_CONTRACTS.setEnabled, service.setEnabled),
    agent_asset_mcp_sign_in: handler(
      AGENT_ASSET_COMMAND_CONTRACTS.mcpSignIn,
      service.startMcpSignIn,
    ),
    agent_asset_mcp_sign_in_result: handler(
      AGENT_ASSET_COMMAND_CONTRACTS.mcpSignInResult,
      service.mcpSignInResult,
    ),
    session_mcp_options: handler(SESSION_MCP_COMMAND_CONTRACTS.options, sessionMcp.options),
  }) satisfies HostCommandHandlerDefinitions;
