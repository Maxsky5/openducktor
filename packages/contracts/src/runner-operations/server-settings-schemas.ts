import { z } from "zod";
import {
  antigravityRuntimeConfigSchema,
  claudeRuntimeConfigSchema,
  codexRuntimeConfigSchema,
  globalConfigSchema,
  openCodeRuntimeConfigSchema,
  repoConfigSchema,
  type AgentRuntimes,
} from "../config-schemas";
import { workspaceIdSchema } from "../workspace-id-schemas";

// The settings that the server keeps. The runner keeps the checkout of each workspace and the
// machine settings of each runtime kind, so a runner joins its own values with these settings.

const machineKeys = { enabled: true, executablePath: true } as const;

/** The settings of the runtime kinds that the server keeps: their policies. */
export type ServerAgentRuntimes = {
  [Kind in keyof AgentRuntimes]: Omit<AgentRuntimes[Kind], keyof typeof machineKeys>;
};

const runtimePolicySchemas = {
  opencode: openCodeRuntimeConfigSchema.omit(machineKeys),
  codex: codexRuntimeConfigSchema.omit(machineKeys),
  claude: claudeRuntimeConfigSchema.omit(machineKeys),
  antigravity: antigravityRuntimeConfigSchema.omit(machineKeys),
};

/** The runtime policies of the server. A known runtime kind without a policy gets the default. */
export const serverAgentRuntimesSchema = z
  .object({
    opencode: runtimePolicySchemas.opencode.optional(),
    codex: runtimePolicySchemas.codex.optional(),
    claude: runtimePolicySchemas.claude.optional(),
    antigravity: runtimePolicySchemas.antigravity.optional(),
  })
  .catchall(z.strictObject({}))
  .transform((value): ServerAgentRuntimes => ({
    ...value,
    opencode: value.opencode ?? runtimePolicySchemas.opencode.parse({}),
    codex: value.codex ?? runtimePolicySchemas.codex.parse({}),
    claude: value.claude ?? runtimePolicySchemas.claude.parse({}),
    antigravity: value.antigravity ?? runtimePolicySchemas.antigravity.parse({}),
  }));

export const serverRepoConfigSchema = repoConfigSchema.omit({ checkouts: true });

/** The settings that the server keeps. */
export const serverConfigSchema = globalConfigSchema
  .omit({ workspaces: true, agentRuntimes: true })
  .extend({
    agentRuntimes: serverAgentRuntimesSchema,
    workspaces: z.record(workspaceIdSchema, serverRepoConfigSchema).default({}),
  });
