import {
  workspaceSessionExternalSchema,
  type WorkspaceSessionExternal,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  toHostOperationError,
  HostOperationError,
  hasNestedNodeErrorCode,
} from "../../effect/host-errors";
import { resolveRuntimeOwnershipScope } from "./workspace-session-import-owners";
import { invalidImport } from "./workspace-session-import-target";
import {
  MAX_BYTES,
  MAX_RECORDS,
  type WorkspaceSessionImportAdapter,
  type WorkspaceSessionImportCatalog as Catalog,
  type WorkspaceSessionImportDependencies as Dependencies,
} from "./workspace-session-import-types";

export const matchesSessionSearch = (row: WorkspaceSessionExternal, search: string) =>
  [row.title, row.externalSessionId, row.workingDirectory].some((value) =>
    value?.toLowerCase().includes(search),
  );

export const createWorkspaceSessionDiscovery = ({
  git,
  registry,
  settings,
  checkoutReads,
  store: original,
}: Dependencies) => {
  const listRuntimeOwners = (input: Parameters<Dependencies["store"]["listRuntimeOwners"]>[0]) =>
    original
      .listRuntimeOwners(input)
      .pipe(
        Effect.mapError((cause) => toHostOperationError(cause, "workspaceSessionImport.owners")),
      );
  const candidateDirectory = (directory: string) =>
    git.canonicalizePath(directory).pipe(
      Effect.catch((cause) => {
        if (hasNestedNodeErrorCode(cause, "ENOENT") || hasNestedNodeErrorCode(cause, "ENOTDIR"))
          return Effect.succeed(null);
        return Effect.fail(
          new HostOperationError({
            operation: "workspaceSessionImport.directory",
            message: `Cannot check session directory '${directory}': ${cause.message}. Check directory access and retry discovery.`,
            cause,
          }),
        );
      }),
    );
  const collect = (
    entry: Catalog,
    adapter: WorkspaceSessionImportAdapter,
    search: string,
    count: number,
  ) =>
    Effect.gen(function* () {
      if (entry.failure) return yield* entry.failure;
      if (!entry.discovery) {
        const scope = {
          runnerId: entry.runnerId,
          workspaceId: entry.workspaceId,
          repoPath: entry.repoPath,
        };
        // One read lists the owners of every workspace of the same Git repository.
        const owners = yield* listRuntimeOwners({
          workspaceId: scope.workspaceId,
          ownershipScope: yield* resolveRuntimeOwnershipScope({ settings, checkoutReads }, scope),
          filter: { runnerId: scope.runnerId },
        });
        const owned = new Set(
          owners
            .filter((owner) => owner.runtimeKind === entry.runtimeKind)
            .map((owner) => owner.externalSessionId),
        );
        const worktrees = yield* git.listWorktrees(entry.repoPath);
        const allowed = new Set([entry.repoPath]);
        for (const tree of worktrees) {
          const directory = yield* candidateDirectory(tree.worktreePath);
          if (directory !== null) allowed.add(directory);
        }
        entry.discovery = {
          owned,
          allowed,
          eligibleDirectories: new Map(),
          records: new Map(),
          reader: adapter.sessionImport.scanSessions({
            runnerId: entry.runnerId,
            workspaceId: entry.workspaceId,
            signal: entry.controller.signal,
          }),
          done: false,
          bytes: 0,
          scanned: 0,
        };
      }
      const state = entry.discovery;
      const { owned, allowed, eligibleDirectories, records } = state;
      const matches = () =>
        [...records.values()].filter((row) => matchesSessionSearch(row, search));
      while (!state.done && matches().length < count) {
        const batch = yield* state.reader.next();
        state.done = batch.done === true;
        if (batch.done) break;
        for (const raw of batch.value) {
          state.bytes += JSON.stringify(raw).length * 2;
          if (++state.scanned > MAX_RECORDS || state.bytes > MAX_BYTES)
            return yield* invalidImport(
              "Session discovery exceeds the metadata capacity. Reduce native history and retry.",
            );
          const row = yield* Effect.try({
            try: () => workspaceSessionExternalSchema.parse(raw),
            catch: () =>
              invalidImport(
                "The runtime returned invalid session metadata. Update the runtime and retry.",
              ),
          });
          if (row.runtimeKind !== entry.runtimeKind)
            return yield* invalidImport("The runtime returned a different session kind.");
          if (owned.has(row.externalSessionId)) continue;
          let eligible = eligibleDirectories.get(row.workingDirectory);
          if (eligible === undefined) {
            const path = yield* candidateDirectory(row.workingDirectory);
            eligible = path !== null && allowed.has(path);
            eligibleDirectories.set(row.workingDirectory, eligible);
          }
          if (!eligible || records.has(row.externalSessionId)) continue;

          records.set(row.externalSessionId, row);
        }
      }
      const current = yield* registry.resolveForScope({
        runnerId: entry.runnerId,
        workspaceId: entry.workspaceId,
        runtimeKind: adapter.binding.runtimeKind,
        runtimeProfileId: entry.runtimeProfileId,
      });
      if (current.binding.runtimeId !== adapter.binding.runtimeId)
        return yield* invalidImport("The selected runtime restarted. Reload sessions.");
      return [...records.values()];
    });
  return { collect, listRuntimeOwners };
};
