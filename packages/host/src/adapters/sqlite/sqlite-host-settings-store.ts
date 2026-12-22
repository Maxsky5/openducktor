import { type GlobalConfig, jsonValuesEqual } from "@openducktor/contracts";
import { serverConfigOf, serverConfigSchema } from "../../config/server-settings";
import type { ServerConfig, ServerRepoConfig } from "../../ports/settings-config-port";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import * as schema from "./sqlite-host-settings-schema";
import { writeAutopilotRules } from "./sqlite-host-settings-store-autopilot";
import {
  promptKeyColumns,
  promptKeysMatch,
  writePromptLayerRows,
} from "./sqlite-prompt-layer-rows";
import { replaceRuntimeSettings } from "./sqlite-host-settings-store-policies";
import { writeRemoteAccessListener } from "./sqlite-host-settings-store-remote-access";
import {
  type HostSettingsChanges,
  type HostSettingsWriter,
  settingsGroupChanged,
  settingsRowBatches,
  settingsWriteOperation as operation,
  validateHostSettings,
} from "./sqlite-host-settings-store-validation";
import { saveWorkspace } from "./sqlite-host-settings-store-workspaces";
export { readHostSharedConfig } from "./sqlite-host-settings-store-reads";

const writeHostRow: HostSettingsWriter = (session, current, next) =>
  Effect.gen(function* () {
    const host = {
      singletonId: 1,
      hostId: next.hostId ?? crypto.randomUUID(),
      defaultMergeMethod: next.git.defaultMergeMethod,
      removeWorktreeOnClose: next.git.removeWorktreeOnClose,
      sessionPullRequestMergeAction: next.git.sessionPullRequestMergeAction,
      alwaysStartQaReviewsFresh: next.autopilot.alwaysStartQaReviewsFresh,
      remoteAccessEnabled: next.remoteAccess.enabled,
    };
    if (!current) {
      yield* session.execute((db) => db.insert(schema.hostSettings).values(host), operation);
      return settingsGroupChanged(true);
    }
    const hostFields = (config: ServerConfig) => [
      config.hostId,
      config.git,
      config.autopilot.alwaysStartQaReviewsFresh,
      config.remoteAccess.enabled,
    ];
    if (jsonValuesEqual(hostFields(current), hostFields(next))) return settingsGroupChanged(false);
    yield* session.execute(
      (db) =>
        db.update(schema.hostSettings).set(host).where(eq(schema.hostSettings.singletonId, 1)),
      operation,
    );
    return settingsGroupChanged(true);
  });

const writeWorkspaces: HostSettingsWriter = (session, current, next) =>
  Effect.gen(function* () {
    const changes: HostSettingsChanges = { changed: false, membershipChanged: false };
    for (const workspaceId of Object.keys(current?.workspaces ?? {})) {
      if (next.workspaces[workspaceId]) continue;
      yield* session.execute(
        (db) => db.delete(schema.workspaces).where(eq(schema.workspaces.workspaceId, workspaceId)),
        operation,
      );
      changes.changed = true;
      changes.membershipChanged = true;
    }
    for (const [workspaceId, workspace] of Object.entries(next.workspaces)) {
      const previous = current?.workspaces[workspaceId];
      if (jsonValuesEqual(previous && sharedWorkspace(previous), sharedWorkspace(workspace)))
        continue;
      yield* saveWorkspace(session, workspace, previous);
      if (!previous) changes.membershipChanged = true;
      changes.changed = true;
    }
    return changes;
  });

const writeCustomRoles: HostSettingsWriter = (session, current, next) =>
  Effect.gen(function* () {
    if (jsonValuesEqual(current?.customAgentRoles, next.customAgentRoles))
      return settingsGroupChanged(false);
    yield* session.execute((db) => db.delete(schema.customAgentRoles), operation);
    const roles = next.customAgentRoles.map((role, position) => ({
      roleId: role.id,
      position,
      name: role.name,
      nameKey: role.name.toLowerCase(),
      systemPrompt: role.systemPrompt,
    }));
    for (const rows of settingsRowBatches(roles))
      yield* session.execute((db) => db.insert(schema.customAgentRoles).values(rows), operation);
    return settingsGroupChanged(true);
  });

const writeGlobalPrompts: HostSettingsWriter = (session, current, next) =>
  Effect.gen(function* () {
    const overrides = yield* writePromptLayerRows(
      session,
      operation,
      current?.globalPromptOverrides,
      next.globalPromptOverrides,
      {
        remove: (keys) => (db) =>
          db
            .delete(schema.globalPromptOverrides)
            .where(promptKeysMatch(schema.globalPromptOverrides, keys)),
        row: (key, prompt) => ({
          ...promptKeyColumns(key),
          ...prompt,
          enabled: prompt.enabled ?? null,
        }),
        upsert: (rows) => (db) =>
          db
            .insert(schema.globalPromptOverrides)
            .values(rows)
            .onConflictDoUpdate({
              target: [
                schema.globalPromptOverrides.ownerKind,
                schema.globalPromptOverrides.ownerId,
                schema.globalPromptOverrides.promptId,
              ],
              set: {
                template: sql`excluded.template`,
                baseVersion: sql`excluded.base_version`,
                enabled: sql`excluded.enabled`,
              },
            }),
      },
    );
    const appends = yield* writePromptLayerRows(
      session,
      operation,
      current?.globalPromptAppends,
      next.globalPromptAppends,
      {
        remove: (keys) => (db) =>
          db
            .delete(schema.globalPromptAppends)
            .where(promptKeysMatch(schema.globalPromptAppends, keys)),
        row: (key, append) => ({ ...promptKeyColumns(key), ...append }),
        upsert: (rows) => (db) =>
          db
            .insert(schema.globalPromptAppends)
            .values(rows)
            .onConflictDoUpdate({
              target: [
                schema.globalPromptAppends.ownerKind,
                schema.globalPromptAppends.ownerId,
                schema.globalPromptAppends.promptId,
              ],
              set: { text: sql`excluded.text`, enabled: sql`excluded.enabled` },
            }),
      },
    );
    return settingsGroupChanged(overrides || appends);
  });

const writeRuntimes = (
  session: HostDatabaseSession,
  current: ServerConfig | null,
  next: ServerConfig,
) =>
  Effect.gen(function* () {
    let changed = false;
    for (const kind of new Set([
      ...Object.keys(current?.agentRuntimes ?? {}),
      ...Object.keys(next.agentRuntimes),
    ]))
      if (!jsonValuesEqual(current?.agentRuntimes[kind], next.agentRuntimes[kind])) {
        yield* replaceRuntimeSettings(session, kind, next.agentRuntimes[kind]);
        changed = true;
      }
    return settingsGroupChanged(changed);
  });

const writers: readonly HostSettingsWriter[] = [
  writeHostRow,
  writeWorkspaces,
  writeCustomRoles,
  writeGlobalPrompts,
  writeAutopilotRules,
  writeRemoteAccessListener,
];

/** The caller supplies current values read under the same write transaction. */
export const applyHostSharedConfigEdits = (
  session: HostDatabaseSession,
  current: ServerConfig | null,
  nextInput: ServerConfig,
) =>
  Effect.gen(function* () {
    const next = yield* validateHostSettings(
      () => serverConfigSchema.parse(nextInput),
      "settings write",
    );
    const changes: HostSettingsChanges = { changed: false, membershipChanged: false };
    const runtimeChanges = yield* writeRuntimes(session, current, next);
    changes.changed ||= runtimeChanges.changed;
    for (const write of writers) {
      const group = yield* write(session, current, next);
      changes.changed ||= group.changed;
      changes.membershipChanged ||= group.membershipChanged;
    }
    return changes;
  });

/** Writes the server values of `legacy`. The runner store keeps its checkouts and runtimes. */
export const importHostSharedConfig = (session: HostDatabaseSession, legacy: GlobalConfig) =>
  applyHostSharedConfigEdits(session, null, serverConfigOf(legacy)).pipe(Effect.asVoid);

/** The workspace values of the server, without the UI state of the preferences file. */
const sharedWorkspace = ({ agentStudioState: _ui, closed, ...value }: ServerRepoConfig) => ({
  ...value,
  closed: closed ?? false,
});
