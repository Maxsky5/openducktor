import {
  defaultRuntimeProfileId,
  resolveRuntimeProfileId,
  type AgentSessionAuthorizedRoot,
  type AgentSessionLiveRef,
  type RunnerWorkspaceRef,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  AgentSessionLiveAdapterPort,
  AgentSessionLiveAdapterRegistryPort,
} from "../../ports/agent-session-live-adapter-port";
import type { RuntimeProfileSessionsPort } from "../../ports/runtime-profile-store-port";

export type SessionProfileLookupRef = Pick<
  AgentSessionLiveRef,
  "runnerId" | "workspaceId" | "runtimeKind" | "externalSessionId"
> & {
  readonly workingDirectory?: string | undefined;
};

export type SessionProfileIdLookup = (
  ref: SessionProfileLookupRef,
) => Effect.Effect<RuntimeProfileId | null, HostError>;

type SessionProfileLiveProbeOptions = {
  readonly adapterRegistry: AgentSessionLiveAdapterRegistryPort;
  readonly probeParents?: boolean | undefined;
};

export type CreateSessionProfileResolverInput = {
  readonly profileStore?: Pick<RuntimeProfileSessionsPort, "findSessionProfileId"> | undefined;
  readonly lookupPersisted?: SessionProfileIdLookup | undefined;
  readonly readStartedRoots?:
    | ((scope: RunnerWorkspaceRef) => readonly AgentSessionAuthorizedRoot[])
    | undefined;
  readonly normalizeSessionRef?:
    | ((ref: SessionProfileLookupRef) => SessionProfileLookupRef | null)
    | undefined;
};

export type SessionProfileResolver = {
  readonly findPersistedProfileId: SessionProfileIdLookup;
  readonly findOwnerProfileId: (
    ref: SessionProfileLookupRef,
    liveProbe?: SessionProfileLiveProbeOptions,
  ) => Effect.Effect<RuntimeProfileId | null, HostError>;
};

const findStartedRootProfileId = (
  roots: readonly AgentSessionAuthorizedRoot[],
  ref: SessionProfileLookupRef,
): RuntimeProfileId | null => {
  const started = roots.find((root) =>
    ref.workingDirectory
      ? agentSessionRefKey(root) ===
        agentSessionRefKey({
          ...ref,
          workingDirectory: ref.workingDirectory,
        })
      : root.runtimeKind === ref.runtimeKind && root.externalSessionId === ref.externalSessionId,
  );
  return started ? resolveRuntimeProfileId(started.runtimeKind, started.runtimeProfileId) : null;
};

const probeAdapterAncestors = (
  adapter: AgentSessionLiveAdapterPort,
  startRef: AgentSessionLiveRef,
  findDirect: SessionProfileIdLookup,
): Effect.Effect<
  { readonly persistedOwner: RuntimeProfileId | null; readonly liveOnStart: boolean },
  HostError
> =>
  Effect.gen(function* () {
    let ref = startRef;
    const visited = new Set([ref.externalSessionId]);
    let liveOnStart = false;
    for (let isStart = true; ; isStart = false) {
      const snapshot = yield* adapter
        .readSnapshot(ref)
        .pipe(Effect.catch(() => Effect.succeed({ type: "missing" as const, ref })));
      if (isStart) {
        liveOnStart = snapshot.type === "live";
      } else {
        const parentOwner = yield* findDirect(ref);
        if (parentOwner !== null) {
          return { persistedOwner: parentOwner, liveOnStart };
        }
      }
      const parentId =
        snapshot.type === "live" && snapshot.session.parentExternalSessionId
          ? snapshot.session.parentExternalSessionId
          : yield* adapter.queries
              .resolveSessionParent(ref)
              .pipe(Effect.catch(() => Effect.succeed(null)));
      if (parentId === null || visited.has(parentId)) {
        return { persistedOwner: null, liveOnStart };
      }
      visited.add(parentId);
      ref = { ...startRef, externalSessionId: parentId };
    }
  });

/**
 * Resolves the owning runtime profile ID of a session from started roots, persisted session
 * records, optional runtime-specific ref normalization, and optional live adapter/parent probing.
 */
export const createSessionProfileResolver = ({
  profileStore,
  lookupPersisted,
  readStartedRoots,
  normalizeSessionRef,
}: CreateSessionProfileResolverInput): SessionProfileResolver => {
  const hasPersistedSource = Boolean(lookupPersisted || profileStore);

  const lookupOne: SessionProfileIdLookup = (ref) =>
    Effect.gen(function* () {
      if (lookupPersisted) {
        const resolved = yield* lookupPersisted(ref);
        if (resolved !== null) return resolved;
      }
      if (readStartedRoots) {
        const started = findStartedRootProfileId(readStartedRoots(ref), ref);
        if (started !== null) return started;
      }
      if (profileStore) {
        return yield* profileStore.findSessionProfileId({
          runtimeKind: ref.runtimeKind,
          externalSessionId: ref.externalSessionId,
          workingDirectory: ref.workingDirectory,
        });
      }
      return null;
    });

  const findPersistedProfileId: SessionProfileIdLookup = (ref) =>
    Effect.gen(function* () {
      const direct = yield* lookupOne(ref);
      if (direct !== null) return direct;
      const normalized = normalizeSessionRef?.(ref) ?? null;
      return normalized ? yield* lookupOne(normalized) : null;
    });

  const findOwnerProfileId: SessionProfileResolver["findOwnerProfileId"] = (ref, liveProbe) =>
    Effect.gen(function* () {
      const direct = yield* findPersistedProfileId(ref);
      if (direct !== null) return direct;
      if (!liveProbe || !ref.workingDirectory) return null;

      const candidates = liveProbe.adapterRegistry
        .list()
        .filter((adapter) => adapter.binding.runtimeKind === ref.runtimeKind);
      if (candidates.length === 0) return null;

      const defaultProfileId = defaultRuntimeProfileId(ref.runtimeKind);
      const hasNonDefaultCandidate = candidates.some(
        (adapter) => adapter.binding.runtimeProfileId !== defaultProfileId,
      );
      if (!hasNonDefaultCandidate && (!liveProbe.probeParents || !hasPersistedSource)) {
        return null;
      }

      const startRef: AgentSessionLiveRef = {
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        runtimeKind: ref.runtimeKind,
        workingDirectory: ref.workingDirectory,
        externalSessionId: ref.externalSessionId,
      };

      if (!liveProbe.probeParents) {
        for (const adapter of candidates) {
          const read = yield* adapter
            .readSnapshot(startRef)
            .pipe(Effect.orElseSucceed(() => ({ type: "missing" as const })));
          if (read.type === "live") return adapter.binding.runtimeProfileId;
        }
        return null;
      }

      let liveFallback: RuntimeProfileId | null = null;
      for (const adapter of candidates) {
        const probed = yield* probeAdapterAncestors(adapter, startRef, findPersistedProfileId);
        if (probed.persistedOwner !== null) return probed.persistedOwner;
        if (probed.liveOnStart) liveFallback ??= adapter.binding.runtimeProfileId;
      }
      return liveFallback;
    });

  return {
    findPersistedProfileId,
    findOwnerProfileId,
  };
};
