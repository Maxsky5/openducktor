import {
  type AgentSessionLiveSnapshot,
  jsonValuesEqual,
  type RuntimeLifecycleEffect,
  type RuntimeLifecycleWorkspaceImpact,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { isAgentSessionWaitingOnBackground } from "@openducktor/core";
import { normalizePathForComparison } from "@openducktor/path-support";
import type { RuntimeWorkspace } from "../ports/runtime-orchestration-ports";
import { reviewedSession } from "./runtime-impact-review";

/** The change of one runtime profile that a restart or a settings change makes. */
export type RuntimeProfilePlan = {
  readonly profile: RuntimeProfileSettings;
  readonly created?: boolean;
  readonly removed: boolean;
  /** Null when only a metadata field or disabled profile changes and no lifecycle action runs. */
  readonly effect: RuntimeLifecycleEffect | null;
  readonly oldExecutablePath: string | null;
};

export type RuntimeLifecyclePlan = RuntimeProfilePlan & { readonly effect: RuntimeLifecycleEffect };

/** The runtime changes of one settings change. Unchanged profiles are left out. */
export type RuntimeSettingsChange = {
  readonly plans: ReadonlyArray<RuntimeProfilePlan>;
  /** The profile IDs whose runtime starts, stops, or restarts. */
  readonly lifecycleProfileIds: ReadonlyArray<RuntimeProfileId>;
};

const launchSettingsEqual = (
  before: RuntimeProfileSettings,
  after: RuntimeProfileSettings,
): boolean =>
  before.executablePath === after.executablePath &&
  before.loginFolder === after.loginFolder &&
  jsonValuesEqual(before.arguments, after.arguments) &&
  jsonValuesEqual(before.environment, after.environment);

const lifecycleEffectFor = (
  before: RuntimeProfileSettings,
  after: RuntimeProfileSettings,
  secretChanged: boolean,
): RuntimeLifecycleEffect | null => {
  if (before.enabled && !after.enabled) return "stop";
  if (!before.enabled && after.enabled) return "start";
  if (after.enabled && (!launchSettingsEqual(before, after) || secretChanged)) return "replace";
  return null;
};

export const hasLifecycleEffect = (plan: RuntimeProfilePlan): plan is RuntimeLifecyclePlan =>
  plan.effect !== null;

/** Compares the saved runtime profiles with the next ones. */
export const planSettingsChange = (
  current: ReadonlyArray<RuntimeProfileSettings>,
  next: ReadonlyArray<RuntimeProfileSettings>,
  secretChanges: Pick<ReadonlySet<RuntimeProfileId>, "has"> = new Set(),
): RuntimeSettingsChange => {
  const currentById = new Map(current.map((profile) => [profile.id, profile]));
  const nextById = new Map(next.map((profile) => [profile.id, profile]));
  const plans: RuntimeProfilePlan[] = [];

  for (const before of current) {
    if (nextById.has(before.id)) continue;
    plans.push({
      profile: { ...before, enabled: false },
      removed: true,
      effect: before.enabled ? "stop" : null,
      oldExecutablePath: before.executablePath,
    });
  }

  for (const after of next) {
    const before = currentById.get(after.id);
    if (!before) {
      plans.push({
        profile: after,
        created: true,
        removed: false,
        effect: after.enabled ? "start" : null,
        oldExecutablePath: null,
      });
      continue;
    }

    const secretChanged = secretChanges.has(after.id);
    if (jsonValuesEqual(before, after) && !secretChanged) {
      continue;
    }

    plans.push({
      profile: after,
      removed: false,
      effect: lifecycleEffectFor(before, after, secretChanged),
      oldExecutablePath: before.executablePath,
    });
  }

  const lifecyclePlans = plans.filter(hasLifecycleEffect);
  return {
    plans,
    lifecycleProfileIds: lifecyclePlans.map((plan) => plan.profile.id),
  };
};

/** Restarts an enabled profile. A disabled or removed profile can only finish a saved stop. */
export const planRestart = (
  saved: RuntimeProfileSettings,
  options?: { removed?: boolean },
): RuntimeLifecyclePlan => ({
  profile: saved,
  removed: options?.removed ?? false,
  effect: saved.enabled ? "restart" : "stop",
  oldExecutablePath: null,
});

/** Binds a confirmation to the exact settings change that the user reviewed. */
export const settingsActionKey = (change: RuntimeSettingsChange): string =>
  `settings:${JSON.stringify(
    change.plans.map((plan) => [
      plan.created
        ? `create:${plan.profile.runtimeKind}:${plan.profile.name.toLowerCase()}`
        : plan.profile.id,
      plan.profile.runtimeKind,
      plan.effect,
      plan.profile.enabled,
      plan.removed,
      plan.profile.executablePath,
      plan.profile.loginFolder,
      plan.profile.arguments,
      plan.profile.environment,
    ]),
  )}`;

export const stopsLiveWork = (effect: RuntimeLifecycleEffect | null): boolean =>
  effect === "stop" || effect === "replace" || effect === "restart";

/** Groups affected sessions by the configured workspace of their repository. */
export const groupSessionsByWorkspace = (
  workspaces: ReadonlyArray<RuntimeWorkspace>,
  snapshots: ReadonlyArray<AgentSessionLiveSnapshot>,
): RuntimeLifecycleWorkspaceImpact[] => {
  const byPath = new Map(
    workspaces.map((workspace) => [normalizePathForComparison(workspace.repoPath), workspace]),
  );
  const groups = new Map<string, RuntimeLifecycleWorkspaceImpact>();
  for (const snapshot of snapshots) {
    const repoPath = snapshot.ref.repoPath;
    const workspace = byPath.get(normalizePathForComparison(repoPath)) ?? null;
    const group = groups.get(repoPath) ?? {
      workspaceId: workspace?.workspaceId ?? null,
      workspaceName: workspace?.workspaceName ?? null,
      repoPath,
      sessions: [],
    };
    const reviewed = reviewedSession(snapshot);
    const session: RuntimeLifecycleWorkspaceImpact["sessions"][number] = {
      ref: snapshot.ref,
      title: reviewed.title,
      activity: reviewed.activity,
      pendingInputCount: reviewed.pendingRequestIds.length,
    };
    if (snapshot.runtimeProfileId) session.runtimeProfileId = snapshot.runtimeProfileId;
    if (isAgentSessionWaitingOnBackground(snapshot)) session.waitingOnBackground = true;
    if (reviewed.executionEpisodeId) session.executionEpisodeId = reviewed.executionEpisodeId;
    if (reviewed.parentExternalSessionId) {
      session.parentExternalSessionId = reviewed.parentExternalSessionId;
    }
    group.sessions.push(session);
    groups.set(repoPath, group);
  }
  return [...groups.values()];
};
