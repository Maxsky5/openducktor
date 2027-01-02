import {
  runnerSupportsWorkspace,
  runnerIdSchema,
  type RunnerWorkspaceRef,
  type RunnerSummary,
  type RunnersListResult,
} from "@openducktor/contracts";
import { runnerCandidates } from "@openducktor/core";
import { z } from "zod";
import type { ClientStorage } from "../platform/client-storage";
import type { ClientFeedback } from "../platform/client-feedback";
import { errorMessage } from "../lib/errors";
import { hasRepository } from "../workspaces/workspace-functions";

export type RunnerScope = {
  workspaceId: string;
  checkouts: readonly { runnerId: string; checkout: object | null }[];
};
/** The checkouts that limit the runners of a workspace. Each registered runner serves No project. */
export const runnerScopeCheckouts = (
  workspace: RunnerScope | null | undefined,
): RunnerScope["checkouts"] | undefined =>
  workspace && hasRepository(workspace) ? workspace.checkouts : undefined;
export type TaskPlacement = {
  runnerId: string | null;
  pendingRunnerId?: string | null | undefined;
  startUnconfirmed?: boolean | undefined;
};
export class RunnerPreferenceError extends Error {
  static readonly description =
    "Cannot read the last runner for this workspace. Select a runner to continue.";
  constructor(cause: unknown) {
    super(RunnerPreferenceError.description, { cause });
  }
}
const preferenceSchema = z.strictObject({ version: z.literal(1), runnerId: runnerIdSchema });
const key = (serverId: string, workspaceId: string) =>
  JSON.stringify(["lastRunner", serverId, workspaceId]);

export function runnerPlatform(platform: RunnerSummary["platform"]) {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return platform;
  }
}

export function runnerDetails({ kind, platform, appVersion }: RunnerSummary) {
  return [
    kind === "remote" ? "Remote" : "Host computer",
    runnerPlatform(platform),
    appVersion && `v${appVersion}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function runnerAvailabilitySummary(runners: readonly RunnerSummary[]) {
  if (!runners.length) return null;
  // Revocation is deliberate. A revoked runner is not an outage.
  const active = runners.filter((runner) => runner.status !== "revoked");
  const total = active.length;
  if (!total) return { indicator: "revoked", label: "No active runners" } as const;
  const count = active.filter((runner) => runner.status === "online").length;
  const allOnline = count === total;
  return {
    indicator: allOnline ? "online" : "offline",
    label: allOnline ? `${count} online` : `${count} of ${total} online`,
  } as const;
}

export const runnerStatusLabel = (runner: RunnerSummary) =>
  ({
    online: "Online",
    offline: "Offline",
    recovering: "Recovering",
    revoked: "Revoked",
  })[runner.status];

export const runnerCaption = (runner: RunnerSummary) =>
  `${runner.displayName} · ${runnerStatusLabel(runner)}`;

export const runnerUnavailable = (runner: RunnerSummary): string | null => {
  const name = runner.displayName;
  switch (runner.status) {
    case "online":
      return null;
    case "offline":
      return `Runner offline. ${runner.reason ?? `Reconnect ${name} to continue.`}`;
    case "recovering":
      return `${name} is recovering. ${runner.reason ?? "Wait for session recovery to finish."}`;
    case "revoked":
      return `Access revoked for ${name}. In Runners, reconnect it with a recovery token, or forget it if the computer is lost.`;
  }
};

const selectionRequired = "Select a runner.";

/** The runner inside the host process. It uses the files and apps of the host machine. */
export const embeddedRunner = <Runner extends Pick<RunnerSummary, "kind">>(
  list: { runners: readonly Runner[] } | undefined,
): Runner | undefined => list?.runners.find((runner) => runner.kind === "embedded");

/** An empty picker already prompts for selection. Keep the reason for commands and validation. */
export const runnerPickerHint = (reason: string | null) =>
  reason === selectionRequired ? null : reason;

export const runnerBlockReason = (
  list: RunnersListResult | undefined,
  runnerId: string | null,
  workspace?: RunnerScope | null,
): string | null => {
  if (!list) return "Loading runners…";
  const checkouts = runnerScopeCheckouts(workspace);
  if (!runnerId) {
    if (list.runners.length === 0) return "Register a runner under Runners to start work.";
    if (checkouts?.length === 0)
      return "Open Runners, choose a computer and set up this repository.";
    if (runnerCandidates(list.runners, checkouts).length === 0)
      return checkouts
        ? "In Runners, reconnect with a recovery token or set up this repository on another computer."
        : "In Runners, reconnect with a recovery token or connect a new computer.";
    return selectionRequired;
  }
  const runner = list.runners.find((row) => row.runnerId === runnerId);
  if (!runner) return "This runner is no longer registered. Select another runner.";
  const unavailable = runnerUnavailable(runner);
  if (unavailable) return unavailable;
  if (workspace && !runnerSupportsWorkspace(runner, workspace.workspaceId))
    return `Update OpenDucktor on ${runner.displayName} to use No project there.`;
  if (checkouts && !checkouts.some((row) => row.runnerId === runnerId && row.checkout))
    return `Check the repository folder on ${runner.displayName} under Runners.`;
  return null;
};

/** Choices are transient. Only a completed manual launch updates the device preference. */
export const createRunnerSelection = (preferences: ClientStorage, feedback: ClientFeedback) => {
  const choices = new Map<string | null, string>();
  let launch: RunnerWorkspaceRef | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const select = (workspaceId: string | null, runnerId: string | null) => {
    if (runnerId === null) choices.delete(workspaceId);
    else choices.set(workspaceId, runnerId);
    emit();
  };
  const last = (serverId: string, workspaceId: string) => {
    try {
      const raw = preferences.getItem(key(serverId, workspaceId));
      return raw === null ? null : preferenceSchema.parse(JSON.parse(raw)).runnerId;
    } catch (cause) {
      throw new RunnerPreferenceError(cause);
    }
  };
  const chosen = (
    list: RunnersListResult | undefined,
    workspace?: RunnerScope | null,
    task?: TaskPlacement | null,
    explicit?: string | null,
  ): string | null => {
    const owner = task?.runnerId ?? task?.pendingRunnerId ?? explicit;
    if (owner) return owner;
    const choice = choices.get(workspace?.workspaceId ?? null);
    // A choice ends when its runner leaves the list.
    if (choice && (!list || list.runners.some((row) => row.runnerId === choice))) return choice;
    if (workspace && list?.serverId) {
      const remembered = last(list.serverId, workspace.workspaceId);
      const runners = runnerScopeCheckouts(workspace) ?? list.runners;
      if (remembered && runners.some((item) => item.runnerId === remembered)) return remembered;
    }
    if (!list) return workspace?.checkouts.length === 1 ? workspace.checkouts[0]!.runnerId : null;
    const candidates = runnerCandidates(list.runners, runnerScopeCheckouts(workspace));
    const online = candidates.filter((row) => row.status === "online");
    const initial = embeddedRunner({ runners: online }) ?? online[0] ?? candidates[0];
    return initial?.runnerId ?? null;
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    select,
    /**
     * Keeps a displayed default through runner status changes. Its views already show it. It
     * replaces the choice of a runner that left the list, and never a newer pick.
     */
    keep: (list: RunnersListResult, workspaceId: string | null, runnerId: string) => {
      const choice = choices.get(workspaceId);
      if (!list.runners.some((row) => row.runnerId === choice)) choices.set(workspaceId, runnerId);
    },
    chosen,
    /** The runner of the open launch dialog of a workspace. The workspace keeps its own choice. */
    launching: (workspaceId: string | undefined) =>
      launch?.workspaceId === workspaceId ? (launch?.runnerId ?? null) : null,
    /** Names the checkout of an open launch dialog until the returned function runs. */
    openLaunch: (target: RunnerWorkspaceRef) => {
      launch = target;
      emit();
      return () => {
        if (launch !== target) return;
        launch = null;
        emit();
      };
    },
    launched: (serverId: string | undefined, { runnerId, workspaceId }: RunnerWorkspaceRef) => {
      try {
        if (!serverId) throw new Error("Update the host to save preferences for this server.");
        preferences.setItem(key(serverId, workspaceId), JSON.stringify({ version: 1, runnerId }));
      } catch (cause) {
        feedback.show("warning", "Could not save your last runner", {
          description: errorMessage(cause),
        });
      }
      select(workspaceId, runnerId);
    },
    removed: (serverId: string, workspaceId: string) => {
      select(workspaceId, null);
      try {
        preferences.removeItem(key(serverId, workspaceId));
      } catch (cause) {
        feedback.show("warning", "Could not remove your last runner choice", {
          description: errorMessage(cause),
        });
      }
    },
    prune: (serverId: string, known: ReadonlySet<string>) => {
      for (const id of choices.keys()) if (id !== null && !known.has(id)) select(id, null);
      const prefix = JSON.stringify(["lastRunner", serverId]).slice(0, -1) + ",";
      const keep = new Set([...known].map((id) => key(serverId, id)));
      try {
        for (let index = preferences.length - 1; index >= 0; index--) {
          const name = preferences.key(index);
          if (name?.startsWith(prefix) && !keep.has(name)) preferences.removeItem(name);
        }
      } catch (cause) {
        feedback.show("warning", "Could not clear obsolete runner choices", {
          description: errorMessage(cause),
        });
      }
    },
  };
};
