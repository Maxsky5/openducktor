import type { WorkspaceCatalog } from "@openducktor/contracts";
import { Context, Effect } from "effect";
import { type WorkspaceAccess, workspaceAccessBlock } from "../../domain/workspace-access";
import {
  HostOperationError,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { WorkspaceSettingsService } from "./workspace-settings-model";

type WorkspaceBlockReason = "closed" | "removal";

type WorkspaceReservationOperation = "close" | "reopen" | "remove";

type BlockedWorkspace = {
  reason: WorkspaceBlockReason;
  workspaceId: string;
};

type WorkspaceReservation = {
  operation: WorkspaceReservationOperation;
  workspaceId: string;
};

export type WorkspaceAdmissionService = {
  initialize(): Effect.Effect<WorkspaceCatalog, HostOperationError>;
  isWorkspaceBlocked(workspaceId: string): boolean;
  reserveWorkspace(input: {
    operation: WorkspaceReservationOperation;
    workspaceId: string;
  }): Effect.Effect<void, HostValidationErrorAggregate>;
  releaseReservation(workspaceId: string): void;
  /**
   * Decides the lifecycle access of one task store operation on this host. It rejects a workspace
   * with a lifecycle reservation, and grants administrative access inside
   * `withAdministrativeAccess`. The store checks the result against the current workspace state
   * in the transaction of the operation.
   */
  resolveTaskStoreAccess(input: {
    access: WorkspaceAccess;
    operation: string;
    workspaceId: string;
  }): Effect.Effect<WorkspaceAccess, HostValidationErrorAggregate>;
  /**
   * Admits a process start in a workspace that no lifecycle action holds. The start counts until
   * `releaseProcessStart`, so a reservation waits for it.
   */
  acquireProcessStart(workspaceId: string): Effect.Effect<void, HostValidationErrorAggregate>;
  releaseProcessStart(workspaceId: string): void;
  /**
   * Applies the rule of `acquireProcessStart` and counts no start. Input to a running process,
   * such as a terminal write, ends at once, so it holds no start.
   */
  checkProcessStart(workspaceId: string): Effect.Effect<void, HostValidationErrorAggregate>;
  blockWorkspace(input: { reason: WorkspaceBlockReason; workspaceId: string }): void;
  unblockWorkspace(workspaceId: string): void;
  forgetWorkspace(workspaceId: string): void;
  withAdministrativeAccess<A, E, R>(
    workspaceId: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R>;
};

// Each service instance gets its own reference key, so administrative access never crosses
// to another instance.
let nextAdministrativeAccessId = 0;

export const createWorkspaceAdmissionService = ({
  settingsConfig,
  workspaceSettingsService,
}: {
  /** The closed and removed workspaces are server data, so an admission never waits for a runner. */
  settingsConfig: Pick<SettingsConfigPort, "readWorkspaceCatalogSnapshot">;
  workspaceSettingsService: Pick<WorkspaceSettingsService, "getWorkspaceCatalog">;
}): WorkspaceAdmissionService => {
  const blockedByWorkspaceId = new Map<string, BlockedWorkspace>();
  const reservationsByWorkspaceId = new Map<string, WorkspaceReservation>();
  const activeProcessStartsByWorkspaceId = new Map<string, number>();
  nextAdministrativeAccessId += 1;
  const AdministrativeWorkspaceIds = Context.Reference<ReadonlySet<string>>(
    `@openducktor/host/WorkspaceAdministrativeAccess/${nextAdministrativeAccessId}`,
    { defaultValue: () => new Set() },
  );

  const readBlockedWorkspaces = () =>
    settingsConfig.readWorkspaceCatalogSnapshot().pipe(
      Effect.map(({ workspaces }) => {
        blockedByWorkspaceId.clear();
        for (const { workspaceId, closed, removal } of workspaces) {
          if (removal) blockedByWorkspaceId.set(workspaceId, { reason: "removal", workspaceId });
          else if (closed) blockedByWorkspaceId.set(workspaceId, { reason: "closed", workspaceId });
        }
      }),
    );

  const initialize: WorkspaceAdmissionService["initialize"] = () =>
    readBlockedWorkspaces().pipe(
      Effect.andThen(workspaceSettingsService.getWorkspaceCatalog()),
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: "workspaceAdmission.initialize",
            message: cause.message,
            cause,
          }),
      ),
    );

  const refreshBlockedWorkspaces = (): Effect.Effect<void, HostValidationErrorAggregate> =>
    readBlockedWorkspaces().pipe(
      Effect.mapError(
        (cause) =>
          new HostValidationError({
            message: cause.message,
            cause,
          }),
      ),
    );

  const resolveTaskStoreAccess: WorkspaceAdmissionService["resolveTaskStoreAccess"] = (input) =>
    AdministrativeWorkspaceIds.pipe(
      Effect.flatMap((administrativeAccess) => {
        if (administrativeAccess.has(input.workspaceId)) return Effect.succeed("administrative");
        const reservation = reservationsByWorkspaceId.get(input.workspaceId);
        if (reservation) return Effect.fail(reservedWorkspaceError(reservation));
        return Effect.succeed(input.access);
      }),
    );

  const processStartError = (workspaceId: string): HostValidationError | null => {
    const reservation = reservationsByWorkspaceId.get(workspaceId);
    if (reservation) {
      return reservedWorkspaceError(reservation);
    }
    const blocked = blockedByWorkspaceId.get(workspaceId);
    if (!blocked) return null;
    const message = workspaceAccessBlock(
      blocked.workspaceId,
      { closed: blocked.reason === "closed", removal: blocked.reason === "removal" },
      "open",
    );
    return message === null ? null : new HostValidationError({ message, field: "workspaceId" });
  };

  // The check and the count run in one step, so a reservation cannot start between them.
  const admitProcessStart = (workspaceId: string, count: boolean) =>
    refreshBlockedWorkspaces().pipe(
      Effect.flatMap(() =>
        Effect.suspend(() => {
          const error = processStartError(workspaceId);
          if (error) {
            return Effect.fail(error);
          }
          if (count) {
            activeProcessStartsByWorkspaceId.set(
              workspaceId,
              (activeProcessStartsByWorkspaceId.get(workspaceId) ?? 0) + 1,
            );
          }
          return Effect.void;
        }),
      ),
    );
  const acquireProcessStart = (workspaceId: string) => admitProcessStart(workspaceId, true);
  const checkProcessStart = (workspaceId: string) => admitProcessStart(workspaceId, false);
  const releaseProcessStart = (workspaceId: string) => {
    const remaining = (activeProcessStartsByWorkspaceId.get(workspaceId) ?? 1) - 1;
    if (remaining === 0) {
      activeProcessStartsByWorkspaceId.delete(workspaceId);
    } else {
      activeProcessStartsByWorkspaceId.set(workspaceId, remaining);
    }
  };

  return {
    initialize,
    isWorkspaceBlocked: (workspaceId) => blockedByWorkspaceId.has(workspaceId),
    reserveWorkspace: (input) =>
      Effect.suspend(() => {
        const existing = reservationsByWorkspaceId.get(input.workspaceId);
        if (existing) {
          return Effect.fail(reservedWorkspaceError(existing));
        }
        if ((activeProcessStartsByWorkspaceId.get(input.workspaceId) ?? 0) > 0) {
          return Effect.fail(
            new HostValidationError({
              message: `A process is starting for ${input.workspaceId}. Wait for it to finish and retry.`,
              field: "workspaceId",
            }),
          );
        }
        reservationsByWorkspaceId.set(input.workspaceId, input);
        return Effect.void;
      }),
    releaseReservation: (workspaceId) => {
      reservationsByWorkspaceId.delete(workspaceId);
    },
    resolveTaskStoreAccess,
    acquireProcessStart,
    releaseProcessStart,
    checkProcessStart,
    blockWorkspace: (input) => {
      blockedByWorkspaceId.set(input.workspaceId, input);
    },
    unblockWorkspace: (workspaceId) => {
      blockedByWorkspaceId.delete(workspaceId);
      reservationsByWorkspaceId.delete(workspaceId);
    },
    forgetWorkspace: (workspaceId) => {
      blockedByWorkspaceId.delete(workspaceId);
      reservationsByWorkspaceId.delete(workspaceId);
    },
    withAdministrativeAccess: (workspaceId, effect) =>
      Effect.updateService(
        effect,
        AdministrativeWorkspaceIds,
        (current) => new Set([...current, workspaceId]),
      ),
  };
};

const reservedWorkspaceError = (reservation: WorkspaceReservation): HostValidationError =>
  new HostValidationError({
    message: `A workspace ${reservation.operation} operation is already in progress for ${reservation.workspaceId}. Wait for it to finish and retry.`,
    field: "workspaceId",
  });
