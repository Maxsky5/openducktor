import {
  antigravityRuntimeConfigSchema,
  claudeRuntimeConfigSchema,
  codexPolicyFieldsSchema,
  codexRuntimeConfigSchema,
  openCodeRuntimeConfigSchema,
} from "@openducktor/contracts";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";
import { validateHostSettings } from "./sqlite-host-settings-store-validation";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import * as schema from "./sqlite-host-settings-schema";
import { serverAgentRuntimesSchema } from "../../config/server-settings";
import type { ServerAgentRuntimes } from "../../ports/settings-config-port";

/** The policy of one runtime kind, without the machine settings of the runner. */
type RuntimePolicy = ServerAgentRuntimes[string];

const operation = "hostSettings.runtimePolicies";
const storedCodexRuntimeSchema = codexRuntimeConfigSchema.extend({
  defaults: codexPolicyFieldsSchema.extend({
    sandboxMode: codexPolicyFieldsSchema.shape.sandboxMode.removeDefault(),
    approvalPolicy: codexPolicyFieldsSchema.shape.approvalPolicy.removeDefault(),
    approvalsReviewer: codexPolicyFieldsSchema.shape.approvalsReviewer.removeDefault(),
    commandNetworkAccess: codexPolicyFieldsSchema.shape.commandNetworkAccess.removeDefault(),
  }),
  roleOverrides: codexRuntimeConfigSchema.shape.roleOverrides.removeDefault(),
});
const storedClaudeRuntimeSchema = claudeRuntimeConfigSchema.extend({
  defaults: claudeRuntimeConfigSchema.shape.defaults.removeDefault(),
  roleOverrides: claudeRuntimeConfigSchema.shape.roleOverrides.removeDefault(),
});
const openCodePolicySchema = openCodeRuntimeConfigSchema.shape.defaults.removeDefault();
const storedOpenCodePolicySchema = openCodePolicySchema.extend({
  rules: openCodePolicySchema.shape.rules.removeDefault(),
});
const storedOpenCodeRuntimeSchema = openCodeRuntimeConfigSchema.extend({
  defaults: storedOpenCodePolicySchema,
  roleOverrides: z.partialRecord(
    openCodeRuntimeConfigSchema.shape.roleOverrides.removeDefault().keyType,
    storedOpenCodePolicySchema,
  ),
});
const storedPolicySchema = z.strictObject({ defaults: z.unknown(), roleOverrides: z.unknown() });
const machineKeys = { enabled: true, executablePath: true } as const;
const storedRuntimeSchemas = {
  codex: storedCodexRuntimeSchema.omit(machineKeys),
  claude: storedClaudeRuntimeSchema.omit(machineKeys),
  opencode: storedOpenCodeRuntimeSchema.omit(machineKeys),
  // A row stored before the Antigravity policy has no policy, so it gets the default policy.
  antigravity: antigravityRuntimeConfigSchema.omit(machineKeys),
};
const storedRuntimesSchema = z
  .object({
    ...storedRuntimeSchemas,
    // A database from before Antigravity has no row, and the settings schema gives the default.
    antigravity: storedRuntimeSchemas.antigravity.optional(),
  })
  .catchall(z.strictObject({}));

/**
 * The runtime policies of the server. The runner keeps the enabled state and the executable of
 * each runtime kind.
 */
export const readRuntimePolicies = (session: HostDatabaseSession) =>
  Effect.gen(function* () {
    const policyRows = yield* session.execute(
      (db) => db.select().from(schema.agentRuntimeSettings),
      operation,
    );
    return yield* validateHostSettings(
      () =>
        serverAgentRuntimesSchema.parse(
          storedRuntimesSchema.parse(
            Object.fromEntries(
              policyRows.map(({ runtimeKind, policyJson }) => [
                runtimeKind,
                policyJson === null ? {} : storedPolicySchema.parse(JSON.parse(policyJson)),
              ]),
            ),
          ),
        ),
      "runtime settings",
    );
  });

/** Saves the policy of a runtime kind. The runner keeps its enabled state and executable. */
export const replaceRuntimeSettings = (
  session: HostDatabaseSession,
  runtimeKind: string,
  value: RuntimePolicy | undefined,
) =>
  Effect.gen(function* () {
    if (!value) {
      yield* session.execute(
        (db) =>
          db
            .delete(schema.agentRuntimeSettings)
            .where(eq(schema.agentRuntimeSettings.runtimeKind, runtimeKind)),
        operation,
      );
      return;
    }
    const config = yield* validateHostSettings(
      () => parseRuntimeConfig(runtimeKind, value),
      `${runtimeKind} runtime settings`,
    );
    const policyJson =
      "defaults" in config && "roleOverrides" in config
        ? JSON.stringify({ defaults: config.defaults, roleOverrides: config.roleOverrides })
        : null;
    yield* session.execute(
      (db) =>
        db
          .insert(schema.agentRuntimeSettings)
          .values({ runtimeKind, policyJson })
          .onConflictDoUpdate({
            target: schema.agentRuntimeSettings.runtimeKind,
            set: { policyJson },
          }),
      operation,
    );
  });

const parseRuntimeConfig = (runtimeKind: string, value: RuntimePolicy): RuntimePolicy => {
  if (!Object.hasOwn(storedRuntimeSchemas, runtimeKind)) return z.strictObject({}).parse(value);
  // SAFETY: The own-key check limits runtimeKind to the stored schema keys.
  return storedRuntimeSchemas[runtimeKind as keyof typeof storedRuntimeSchemas].parse(value);
};
