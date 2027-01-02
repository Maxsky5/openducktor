import { requireOutsideSessionFolders } from "../../ports/session-folders-port";
import { createWorkspaceSessionDiscovery } from "./workspace-session-discovery";
import {
  CurrentRunner,
  type RunnerConnection,
  selectedRunnerId,
} from "../../ports/runner-registry-port";
import { requireShared } from "./shared-repo-settings-reads";
import {
  defaultRuntimeProfileId,
  effectiveWorkspaceSessionTargetBranch,
  type WorkspaceSessionExternal,
  type WorkspaceSessionExternalListInput,
  type WorkspaceSessionExternalListResult,
  type WorkspaceSessionImportInput,
  type WorkspaceSessionImportResult,
} from "@openducktor/contracts";
import { Clock, Deferred, Effect, Exit, Fiber } from "effect";
import { causeMessage, type HostError, toHostOperationError } from "../../effect/host-errors";
import { requireCheckout } from "../../domain/workspace-checkout";
import { resolveRuntimeOwnershipScope } from "./workspace-session-import-owners";
import { invalidImport, readWorkspaceSessionImportTarget } from "./workspace-session-import-target";
import {
  LIFETIME,
  MAX_CATALOGS,
  type WorkspaceSessionImportCatalog as Catalog,
  type WorkspaceSessionImportDependencies as Dependencies,
} from "./workspace-session-import-types";
import { createSerialLane } from "../../effect/serial-gate";
import { DEFAULT_TARGET_SETTINGS } from "./shared-setting-needs";

export const createWorkspaceSessionImportService = (dependencies: Dependencies) => {
  const {
    settings,
    runtime,
    git,
    checkoutReads,
    sessionFolders,
    registry,
    publishUpdated,
    lifecycle,
    runtimeAdmission,
  } = dependencies;
  const store = {
    findByRuntimeSession: (input: Parameters<Dependencies["store"]["findByRuntimeSession"]>[0]) =>
      dependencies.store
        .findByRuntimeSession(input)
        .pipe(
          Effect.mapError((cause) => toHostOperationError(cause, "workspaceSessionImport.find")),
        ),
    importSession: (input: Parameters<Dependencies["store"]["importSession"]>[0]) =>
      dependencies.store
        .importSession(input)
        .pipe(
          Effect.mapError((cause) => toHostOperationError(cause, "workspaceSessionImport.save")),
        ),
  };
  const catalogs = new Map<string, Catalog>();
  const importGate = createSerialLane();
  /** The current runtime adapter of a catalog. */
  const adapterFor = ({ runnerId, workspaceId, runtimeKind, runtimeProfileId }: Catalog) =>
    registry.resolveForScope({ runnerId, workspaceId, runtimeKind, runtimeProfileId });
  const repoFor = (workspaceId: string) =>
    Effect.gen(function* () {
      const config = yield* settings.readRepoSettings(workspaceId).pipe(
        Effect.flatMap((read) => requireShared(read, DEFAULT_TARGET_SETTINGS)),
        Effect.mapError((cause) => toHostOperationError(cause, "workspaceSessionImport.scope")),
      );
      return {
        scope: {
          runnerId: yield* selectedRunnerId,
          workspaceId,
          repoPath: yield* git.canonicalizePath((yield* requireCheckout(config)).repoPath),
        },
        defaultTargetBranch: config.defaultTargetBranch,
      };
    });
  const release = (
    input: { runnerId: string; workspaceId: string; catalogRequestId: string },
    disconnected = false,
  ) =>
    Effect.gen(function* () {
      const entry = catalogs.get(input.catalogRequestId);
      if (!entry || entry.workspaceId !== input.workspaceId || entry.runnerId !== input.runnerId)
        return;
      catalogs.delete(input.catalogRequestId);
      entry.controller.abort();
      if (!disconnected && entry.discovery?.reader.close) yield* entry.discovery.reader.close();
      yield* Deferred.fail(
        entry.result,
        invalidImport("Session discovery was closed. Reopen Import session."),
      );
      // Signal the fibers without waiting. The expiry fiber runs this release itself.
      yield* Effect.sync(() => {
        for (const fiber of [entry.fiber, ...entry.readers, entry.expiry]) fiber?.interruptUnsafe();
      });
    });
  const { collect, listRuntimeOwners } = createWorkspaceSessionDiscovery(dependencies);
  const list = (
    input: WorkspaceSessionExternalListInput,
  ): Effect.Effect<WorkspaceSessionExternalListResult, HostError> =>
    Effect.gen(function* () {
      const runtimeProfileId = input.runtimeProfileId ?? defaultRuntimeProfileId(input.runtimeKind);
      const connection = yield* CurrentRunner;
      const runnerId = yield* selectedRunnerId;
      if (input.runnerId !== runnerId)
        return yield* invalidImport("Select the runner of this session catalog.");
      let entry = catalogs.get(input.catalogRequestId);
      if (!entry) {
        if (input.cursor)
          return yield* invalidImport("This session catalog expired. Reload sessions.");
        if (catalogs.size >= MAX_CATALOGS)
          return yield* invalidImport(
            "Too many session catalogs are open. Close another import dialog and retry.",
          );
        entry = {
          runnerId,
          connection,
          workspaceId: input.workspaceId,
          repoPath: "",
          runtimeKind: input.runtimeKind,
          runtimeProfileId,
          runtimeId: "",
          controller: new AbortController(),
          result: Deferred.makeUnsafe<WorkspaceSessionExternal[], HostError>(),
          cursors: new Map(),
          gate: createSerialLane(),
          readers: new Set(),
        };
        catalogs.set(input.catalogRequestId, entry);
        const selected = entry;
        const discover = Effect.gen(function* () {
          const { scope } = yield* repoFor(input.workspaceId);
          selected.repoPath = scope.repoPath;
          yield* runtime.requireReady(runtimeProfileId);
          const adapter = yield* adapterFor(selected);
          selected.runtimeId = adapter.binding.runtimeId;
          return yield* collect(selected, adapter, input.search.toLowerCase(), input.pageSize);
        });
        selected.fiber = yield* Effect.forkDetach(
          discover.pipe(
            Effect.exit,
            Effect.flatMap((exit) => Deferred.done(selected.result, exit)),
            Effect.asVoid,
          ),
        );
        selected.expiry = yield* Effect.forkDetach(
          Effect.sleep(LIFETIME).pipe(Effect.andThen(release(input))),
        );
      }
      if (
        entry.connection !== connection ||
        entry.runnerId !== runnerId ||
        entry.workspaceId !== input.workspaceId ||
        entry.runtimeKind !== input.runtimeKind ||
        entry.runtimeProfileId !== runtimeProfileId
      )
        return yield* invalidImport("Workspace or runtime changed. Reload sessions.");
      yield* Deferred.await(entry.result);
      const current = yield* adapterFor(entry);
      if (current.binding.runtimeId !== entry.runtimeId)
        return yield* invalidImport("The runtime restarted. Reload sessions.");
      const search = input.search.toLowerCase();
      const page = input.cursor
        ? entry.cursors.get(input.cursor)
        : { search, offset: 0, pageSize: input.pageSize };
      if (!page || page.search !== search || page.pageSize !== input.pageSize)
        return yield* invalidImport("The search cursor is invalid. Reload sessions.");
      const selected = entry;
      const reader = yield* Effect.forkDetach(
        entry.gate.run(
          collect(entry, current, search, page.offset + input.pageSize).pipe(
            Effect.tapError((error) =>
              Effect.sync(() => {
                selected.failure = error;
              }),
            ),
          ),
        ),
      );
      entry.readers.add(reader);
      const matches = yield* Fiber.join(reader).pipe(
        Effect.ensuring(
          Fiber.interrupt(reader).pipe(
            Effect.andThen(Effect.sync(() => selected.readers.delete(reader))),
          ),
        ),
      );
      const end = page.offset + input.pageSize;
      const nextCursor =
        end < matches.length || !entry.discovery?.done ? crypto.randomUUID() : null;
      if (entry.cursors.size >= 2000)
        return yield* invalidImport("The search catalog reached its page limit. Reload sessions.");
      if (nextCursor)
        entry.cursors.set(nextCursor, { search, offset: end, pageSize: input.pageSize });
      return {
        catalogId: input.catalogRequestId,
        sessions: matches.slice(page.offset, end),
        nextCursor,
      };
    });
  const importSession = (
    input: WorkspaceSessionImportInput,
  ): Effect.Effect<WorkspaceSessionImportResult, HostError> =>
    Effect.suspend(() => {
      return importGate.run(
        Effect.gen(function* () {
          const { scope, defaultTargetBranch } = yield* repoFor(input.workspaceId);
          if (scope.runnerId !== input.runnerId)
            return yield* invalidImport("Select the runner of this conversation.");
          const [match] = yield* store.findByRuntimeSession({
            runnerId: scope.runnerId,
            workspaces: [{ workspaceId: scope.workspaceId }],
            runtimeKind: input.runtimeKind,
            externalSessionId: input.externalSessionId,
          });
          const existing = match?.session;
          if (existing) {
            if (existing.archivedAt !== null)
              return yield* invalidImport(
                "This conversation belongs to an archived session. Restore it from archived sessions.",
              );
            return { session: existing, created: false, openError: null };
          }
          const ownershipScope = yield* resolveRuntimeOwnershipScope(
            { settings, checkoutReads },
            scope,
          );
          const owners = yield* listRuntimeOwners({
            workspaceId: scope.workspaceId,
            ownershipScope,
            filter: {
              runnerId: scope.runnerId,
              runtimeKind: input.runtimeKind,
              externalSessionIds: [input.externalSessionId],
            },
          });
          const task = owners.find(
            (owner) => owner.workspaceId === scope.workspaceId && owner.kind === "task",
          );
          if (task?.kind === "task")
            return yield* invalidImport(
              `This conversation belongs to task ${task.taskId} (${task.role}).`,
            );
          const foreign = ownershipScope.workspaces.find(
            (workspace) =>
              workspace.workspaceId !== scope.workspaceId &&
              owners.some((owner) => owner.workspaceId === workspace.workspaceId),
          );
          if (foreign)
            return yield* invalidImport(
              `This conversation belongs to workspace ${foreign.workspaceName}. Open it from that workspace.`,
            );
          const runtimeProfileId =
            input.runtimeProfileId ?? defaultRuntimeProfileId(input.runtimeKind);
          // The import runs as one admitted control. A restart or disable waits for it, then
          // reviews its session, so the runtime generation cannot change inside the import.
          return yield* runtimeAdmission.admit(
            runtimeProfileId,
            Effect.gen(function* () {
              // Import only from the live discovery of the current runtime generation.
              const catalog = catalogs.get(input.catalogRequestId);
              if (
                !catalog ||
                catalog.runnerId !== scope.runnerId ||
                catalog.connection !== (yield* CurrentRunner) ||
                catalog.workspaceId !== input.workspaceId ||
                catalog.runtimeKind !== input.runtimeKind ||
                catalog.runtimeProfileId !== runtimeProfileId ||
                !catalog.discovery?.records.has(input.externalSessionId)
              )
                return yield* invalidImport(
                  "This session list is no longer current. Reload sessions.",
                );
              const adapter = yield* registry.resolveForScope({
                runnerId: scope.runnerId,
                workspaceId: scope.workspaceId,
                runtimeKind: input.runtimeKind,
                runtimeProfileId,
              });
              if (adapter.binding.runtimeId !== catalog.runtimeId)
                return yield* invalidImport("The runtime restarted. Reload sessions.");
              const canonical = yield* git.canonicalizePath(input.workingDirectory);
              const request = {
                runnerId: scope.runnerId,
                workspaceId: scope.workspaceId,
                sessionScope: { kind: "repository", workspaceId: scope.workspaceId } as const,
                runtimeKind: input.runtimeKind,
                externalSessionId: input.externalSessionId,
                workingDirectory: input.workingDirectory,
              };
              const { source, saved } = yield* lifecycle.runWorktreeRead(
                canonical,
                Effect.gen(function* () {
                  const source = yield* Effect.acquireRelease(
                    adapter.sessionImport.inspectSession(request),
                    (prepared) => prepared.dispose ?? Effect.void,
                  );
                  if (
                    source.metadata.externalSessionId !== input.externalSessionId ||
                    source.metadata.workingDirectory !== input.workingDirectory ||
                    source.metadata.runtimeKind !== input.runtimeKind
                  )
                    return yield* invalidImport(
                      "The source conversation changed. Reload sessions.",
                    );
                  const target = yield* readWorkspaceSessionImportTarget(
                    git,
                    scope.repoPath,
                    input.workingDirectory,
                  );
                  yield* requireOutsideSessionFolders(sessionFolders, target.workingDirectory);
                  const now = yield* Clock.currentTimeMillis;
                  // The claim checks that the catalog revision of this scope is still current.
                  const saved = yield* store.importSession({
                    workspaceId: scope.workspaceId,
                    ownershipScope,
                    session: {
                      id: crypto.randomUUID(),
                      runnerId: scope.runnerId,
                      runtimeKind: input.runtimeKind,
                      runtimeProfileId,
                      externalSessionId: input.externalSessionId,
                      executionTarget: target,
                      manualTitle: source.metadata.title || null,
                      generatedTitle: null,
                      targetBranch: effectiveWorkspaceSessionTargetBranch(
                        target.kind,
                        null,
                        defaultTargetBranch,
                      ),
                      roleSnapshot: null,
                      selectedModel: source.selectedModel
                        ? { ...source.selectedModel, runtimeProfileId }
                        : null,
                      createdAt: now,
                      updatedAt: now,
                      archivedAt: null,
                    },
                  });
                  return { source, saved };
                }),
              );
              if (!saved.created) return { ...saved, openError: null };
              const opened = yield* Effect.exit(
                source.attach.pipe(
                  Effect.andThen(publishUpdated(input.workspaceId, saved.session)),
                ),
              );
              return {
                ...saved,
                openError: Exit.isFailure(opened)
                  ? `The session was saved, but opening failed: ${causeMessage(opened.cause)}. Open the saved session to retry.`
                  : null,
              };
            }).pipe(Effect.scoped),
          );
        }),
      );
    });
  return {
    list,
    release,
    releaseRunner: (connection: RunnerConnection) =>
      Effect.forEach(
        [...catalogs.entries()].filter(([, entry]) => entry.connection === connection),
        ([catalogRequestId, entry]) => release({ ...entry, catalogRequestId }, true),
        { discard: true },
      ),
    /**
     * Drops the discovery catalogs of `runtimeProfileId` that a runtime other than `runtimeId`
     * made. A catalog with no runtime yet stays. A null `runtimeId` drops every catalog of the
     * profile.
     */
    releaseRuntime: (runtimeProfileId: string, runtimeId: string | null, runnerId: string) =>
      Effect.forEach(
        [...catalogs.entries()].filter(
          ([, entry]) =>
            entry.runnerId === runnerId &&
            entry.runtimeProfileId === runtimeProfileId &&
            (runtimeId === null || (entry.runtimeId !== "" && entry.runtimeId !== runtimeId)),
        ),
        ([catalogRequestId, entry]) => release({ ...entry, catalogRequestId }),
        { discard: true },
      ),
    importSession,
    shutdown: () =>
      Effect.forEach(
        [...catalogs.entries()],
        ([catalogRequestId, entry]) => release({ ...entry, catalogRequestId }),
        { discard: true },
      ),
  };
};
