import type { RunnerWorkspaceRef, WorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  type HostError,
  HostValidationError,
  isHostError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { ScopedAgentSessionRef } from "../agent-sessions/agent-session-operation-policy";
import { openWorkspacesFromSnapshot } from "./workspace-catalog-model";

export type ReadOpenSessionWorkspace = (
  scope: RunnerWorkspaceRef,
) => Effect.Effect<WorkspaceRef | null, HostError>;

/** Session ownership and journal replay need only the server's catalog and saved bindings. */
export const createOpenSessionWorkspaceReader =
  (
    settings: Pick<SettingsConfigPort, "readWorkspaceCatalogSnapshot">,
    registry: Pick<RunnerRegistryPort, "listBindings">,
  ): ReadOpenSessionWorkspace =>
  ({ workspaceId, runnerId }) =>
    Effect.gen(function* () {
      const catalog = yield* settings.readWorkspaceCatalogSnapshot();
      if (!openWorkspacesFromSnapshot(catalog).some((repo) => repo.workspaceId === workspaceId))
        return null;
      const [binding] = yield* registry.listBindings({ workspaceId, runnerId });
      return binding ? { workspaceId } : null;
    });

/** Finds the saved Workspace Session of a runtime session in its open workspace. */
export const findWorkspaceSessionOwner = (
  {
    store,
    readOpenWorkspace,
  }: {
    store: Pick<WorkspaceSessionStorePort, "findByRuntimeSession">;
    readOpenWorkspace: ReadOpenSessionWorkspace;
  },
  runtimeRef: ScopedAgentSessionRef,
) =>
  Effect.gen(function* () {
    const workspace = yield* readOpenWorkspace(runtimeRef);
    const selectedWorkspaceId =
      runtimeRef.sessionScope?.kind === "repository"
        ? runtimeRef.sessionScope.workspaceId
        : undefined;
    if (selectedWorkspaceId !== undefined && workspace?.workspaceId !== selectedWorkspaceId)
      return yield* new HostValidationError({
        field: "workspaceId",
        message:
          "The saved session workspace no longer matches this repository. Reload the workspace before continuing.",
      });
    if (!workspace) return null;
    const [match] = yield* store
      .findByRuntimeSession({
        workspaces: [workspace],
        runnerId: runtimeRef.runnerId,
        runtimeKind: runtimeRef.runtimeKind,
        externalSessionId: runtimeRef.externalSessionId,
      })
      .pipe(
        Effect.mapError((cause) =>
          isHostError(cause) ? cause : toHostOperationError(cause, "workspaceSession.persist"),
        ),
      );
    if (!match) return null;
    const { session, ...scope } = match;
    if (session.executionTarget.workingDirectory !== runtimeRef.workingDirectory)
      return yield* new HostValidationError({
        field: "workingDirectory",
        message: `Runtime directory does not match Workspace Session ${session.id}: ${runtimeRef.workingDirectory}`,
      });
    return { ref: { ...scope, sessionId: session.id }, session };
  });
