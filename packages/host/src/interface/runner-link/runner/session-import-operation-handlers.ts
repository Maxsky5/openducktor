import type {
  RuntimeQueryAdapterBinding,
  SESSION_IMPORT_OPERATIONS,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { SubagentActivations } from "../../../application/subagents/subagent-activation";
import { invalidImport } from "../../../application/workspaces/workspace-session-import-target";
import { HostInvariantError, type HostError } from "../../../effect/host-errors";
import type { OperationHandlers } from "../runner-link-operations";
import type {
  AgentSessionLiveAdapterPort,
  AgentSessionLiveAdapterRegistryPort,
} from "../../../ports/agent-session-live-adapter-port";
import type { RuntimeSessionImportPort } from "../../../ports/runtime-session-import-port";
import type { TransferCleanupStore } from "../../../ports/transfer-cleanup";

type Scan = {
  readonly binding: RuntimeQueryAdapterBinding;
  readonly reader: ReturnType<RuntimeSessionImportPort["scanSessions"]>;
  readonly controller: AbortController;
};

const closedScan = () =>
  new HostInvariantError({
    invariant: "session_import_scan_open",
    message: "The server read a session import scan that the runner closed.",
  });

/**
 * Runs the native session reads of the Workspace Session imports of the server: the scans of the
 * root conversations and the read and attach of one conversation. The server keeps the catalogs,
 * the owner checks, and the saved sessions.
 */
export const createSessionImportOperationHandlers = (
  adapters: Pick<AgentSessionLiveAdapterRegistryPort, "resolveForScope">,
  activations: Pick<SubagentActivations, "attachImport">,
  transfers: Pick<TransferCleanupStore, "reservedSessionIds">,
) => {
  const scans = new Map<string, Scan>();
  // The server runs one import at a time, so the runner keeps only the source of the last read.
  let inspected: {
    inspectionId: string;
    attach: Effect.Effect<void, HostError>;
    dispose: Effect.Effect<void>;
  } | null = null;
  const release = Effect.suspend(() => {
    const source = inspected;
    inspected = null;
    return source?.dispose ?? Effect.void;
  });
  /** The adapter of the runtime of `binding`. A restarted runtime has another adapter. */
  const adapterOf = (
    binding: RuntimeQueryAdapterBinding,
    scope: { runnerId: string; workspaceId: string },
  ): Effect.Effect<AgentSessionLiveAdapterPort, HostError> =>
    adapters
      .resolveForScope({
        runnerId: scope.runnerId,
        workspaceId: scope.workspaceId,
        runtimeKind: binding.runtimeKind,
        runtimeProfileId: binding.runtimeProfileId,
      })
      .pipe(
        Effect.filterOrFail(
          (adapter) => adapter.binding.runtimeId === binding.runtimeId,
          () => invalidImport("The runtime restarted. Reload sessions."),
        ),
      );
  let generation = 0;
  const disconnect = () =>
    Effect.suspend(() => {
      generation++;
      for (const scan of scans.values()) scan.controller.abort();
      scans.clear();
      return release;
    });
  const operations: OperationHandlers<typeof SESSION_IMPORT_OPERATIONS> = {
    "sessionImport.openScan": ({ adapter, runnerId, workspaceId }) =>
      adapterOf(adapter, { runnerId, workspaceId }).pipe(
        Effect.map((current) => {
          const controller = new AbortController();
          const reader = current.sessionImport.scanSessions({
            runnerId,
            workspaceId,
            signal: controller.signal,
          });
          const scanId = crypto.randomUUID();
          scans.set(scanId, { reader, controller, binding: adapter });
          return { scanId };
        }),
      ),
    "sessionImport.readScan": ({ scanId }) =>
      Effect.suspend(() => {
        const scan = scans.get(scanId);
        if (scan === undefined) return Effect.fail(closedScan());
        return Effect.gen(function* () {
          const batch = yield* scan.reader.next();
          if (batch.done) return { done: true, sessions: [] };
          if (scan.binding.runtimeKind !== "opencode")
            return { done: false, sessions: batch.value };
          const reserved = yield* transfers.reservedSessionIds();
          return {
            done: false,
            sessions: batch.value.filter((row) => !reserved.has(row.externalSessionId)),
          };
        });
      }),
    "sessionImport.closeScan": ({ scanId }) =>
      Effect.sync(() => {
        scans.get(scanId)?.controller.abort();
        scans.delete(scanId);
        return null;
      }),
    "sessionImport.inspect": ({ adapter, request }) => {
      const currentGeneration = generation;
      return adapterOf(adapter, request).pipe(
        Effect.tap(() => release),
        Effect.tap(() =>
          Effect.gen(function* () {
            if (
              adapter.runtimeKind === "opencode" &&
              (yield* transfers.reservedSessionIds()).has(request.externalSessionId)
            )
              return yield* invalidImport(
                "This conversation is moving. Wait for cleanup and reload sessions.",
              );
          }),
        ),
        Effect.flatMap((current) => current.sessionImport.inspectSession(request)),
        Effect.flatMap((source) => {
          if (generation !== currentGeneration)
            return (source.dispose ?? Effect.void).pipe(Effect.andThen(Effect.fail(closedScan())));
          const inspectionId = crypto.randomUUID();
          inspected = {
            inspectionId,
            attach: activations.attachImport(
              { ...request, runtimeProfileId: adapter.runtimeProfileId },
              source.attach,
            ),
            dispose: source.dispose ?? Effect.void,
          };
          return Effect.succeed({
            inspectionId,
            canDispose: true,
            metadata: source.metadata,
            selectedModel: source.selectedModel,
          });
        }),
      );
    },
    "sessionImport.attach": ({ inspectionId }) =>
      Effect.suspend(() => {
        const source = inspected;
        if (source?.inspectionId !== inspectionId)
          return Effect.fail(invalidImport("The source conversation changed. Reload sessions."));
        inspected = null;
        return source.attach.pipe(Effect.ensuring(source.dispose));
      }),
    "sessionImport.dispose": ({ inspectionId }) =>
      Effect.suspend(() => (inspected?.inspectionId === inspectionId ? release : Effect.void)).pipe(
        Effect.as(null),
      ),
  };
  return { operations, disconnect };
};
