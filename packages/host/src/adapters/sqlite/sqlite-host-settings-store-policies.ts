import {
  agentRuntimeConfigSchema,
  antigravityRuntimeConfigSchema,
  claudeRuntimeConfigSchema,
  codexPolicyFieldsSchema,
  codexRuntimeConfigSchema,
  openCodeRuntimeConfigSchema,
  type AgentRuntimeConfig,
} from "@openducktor/contracts";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";
import { validateHostSettings } from "./sqlite-host-settings-store-validation";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import * as schema from "./sqlite-host-settings-schema";
import { defaultProfileDisplayName } from "./sqlite-runtime-profiles-store";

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
const storedRuntimeSchemas = {
  codex: storedCodexRuntimeSchema,
  claude: storedClaudeRuntimeSchema,
  opencode: storedOpenCodeRuntimeSchema,
  // A row stored before the Antigravity policy has no policy, so it gets the default policy.
  antigravity: antigravityRuntimeConfigSchema,
};
const storedRuntimesSchema = z
  .object({
    ...storedRuntimeSchemas,
    // A database from before Antigravity has no row, and the settings schema gives the default.
    antigravity: storedRuntimeSchemas.antigravity.optional(),
  })
  .catchall(agentRuntimeConfigSchema);

export const readRuntimePolicies = (session: HostDatabaseSession) =>
  Effect.gen(function* () {
    const [policyRows, profileRows] = yield* Effect.all([
      session.execute((db) => db.select().from(schema.agentRuntimeSettings), operation),
      session.execute(
        (db) =>
          db
            .select({
              id: schema.runtimeProfiles.id,
              runtimeKind: schema.runtimeProfiles.runtimeKind,
              enabled: schema.runtimeProfiles.enabled,
              executablePath: schema.runtimeProfiles.executablePath,
            })
            .from(schema.runtimeProfiles)
            .where(eq(schema.runtimeProfiles.id, schema.runtimeProfiles.runtimeKind)),
        operation,
      ),
    ]);
    const defaultProfileByKind = new Map(profileRows.map((row) => [row.runtimeKind, row]));
    const policyByKind = new Map(policyRows.map((row) => [row.runtimeKind, row.policyJson]));
    const kinds = new Set([...policyByKind.keys(), ...defaultProfileByKind.keys()]);
    return yield* validateHostSettings(
      () =>
        storedRuntimesSchema.parse(
          Object.fromEntries(
            [...kinds].map((runtimeKind) => {
              const profile = defaultProfileByKind.get(runtimeKind);
              const policyJson = policyByKind.get(runtimeKind) ?? null;
              const runtime = {
                enabled: profile?.enabled ?? false,
                executablePath: profile?.executablePath ?? "",
              };
              if (policyJson === null) return [runtimeKind, runtime];
              return [
                runtimeKind,
                { ...runtime, ...storedPolicySchema.parse(JSON.parse(policyJson)) },
              ];
            }),
          ),
        ),
      "runtime settings",
    );
  });

export const replaceRuntimeSettings = (
  session: HostDatabaseSession,
  runtimeKind: string,
  value: AgentRuntimeConfig | undefined,
  options?: { readonly skipDefaultProfileMirror?: boolean },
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
      "defaults" in config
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
    if (options?.skipDefaultProfileMirror) return;
    yield* session.execute(
      (db) =>
        db
          .insert(schema.runtimeProfiles)
          .values({
            id: runtimeKind,
            runtimeKind,
            name: defaultProfileDisplayName(runtimeKind),
            enabled: config.enabled,
            executablePath: config.executablePath,
            loginFolder: null,
            argumentsJson: "[]",
            environmentJson: "[]",
            createdAt: 0,
            removedAt: null,
          })
          .onConflictDoUpdate({
            target: schema.runtimeProfiles.id,
            set: {
              enabled: config.enabled,
              executablePath: config.executablePath,
            },
          }),
      operation,
    );
  });

const parseRuntimeConfig = (runtimeKind: string, value: AgentRuntimeConfig): AgentRuntimeConfig => {
  if (!Object.hasOwn(storedRuntimeSchemas, runtimeKind))
    return agentRuntimeConfigSchema.parse(value);
  // SAFETY: The own-key check limits runtimeKind to the stored schema keys.
  return storedRuntimeSchemas[runtimeKind as keyof typeof storedRuntimeSchemas].parse(value);
};
