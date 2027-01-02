import type {
  AgentAssetDefinition,
  AgentAssetDefinitionKey,
  AgentAssetDeleteInput,
  AgentAssetDeleteResult,
  AgentAssetMcpConnectionsInput,
  AgentAssetMcpSignInInput,
  AgentAssetMcpSignInResult,
  AgentAssetMcpSignInResultInput,
  AgentAssetMcpSignInStart,
  AgentAssetRuntimeInput,
  AgentAssetSaveInput,
  AgentAssetSaveResult,
  AgentAssetScope,
  AgentAssetSetEnabledInput,
  RuntimeAgentAssets,
  RuntimeKind,
  RuntimeMcpConnections,
  RepoConfig,
  RuntimeProfileId,
  WorkspaceRef,
} from "@openducktor/contracts";
import {
  AGENT_ASSET_PATH_NAME_TOKEN,
  agentAssetKindValues,
  defaultRuntimeProfileId,
  isNoProjectWorkspace,
  RESERVED_AGENT_ASSET_MCP_NAME,
} from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { type HostError, HostValidationError, errorMessage } from "../../effect/host-errors";
import { createSerialLane } from "../../effect/serial-gate";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { AgentSessionLiveAdapterScope } from "../../ports/agent-session-live-adapter-port";
import type { MachineGitPort } from "../../ports/git-port";
import type {
  AgentAssetRecord,
  AgentAssetRoots,
  RuntimeAgentAssetPort,
} from "../../ports/runtime-agent-asset-port";
import { planAgentAssetSave, GONE_DEFINITION } from "./agent-asset-save-plan";
import { redact, secretValues } from "./agent-asset-secrets";
import { resolveWorkspaceSessionDirectory, type SessionMcpGitPort } from "./session-mcp-service";

type Dependencies = {
  runtimeRegistry: {
    requireReady(profileId: RuntimeProfileId): Effect.Effect<object, HostError>;
  };
  adapterRegistry: {
    resolveForScope(
      scope: Pick<AgentSessionLiveAdapterScope, "runtimeKind" | "runtimeProfileId">,
    ): Effect.Effect<{ readonly agentAssets: RuntimeAgentAssetPort }, HostError>;
  };
  settings: {
    /** The saved workspace of a scope. It fails when the workspace no longer matches the scope. */
    getLocalRepoConfig(
      workspace: WorkspaceRef,
    ): Effect.Effect<Pick<RepoConfig, "workspaceId" | "checkouts">, HostError>;
  };
  git: Pick<MachineGitPort, "listTrackedPaths"> & SessionMcpGitPort;
  homeDirectory: () => string | null;
  runInBackground: (effect: Effect.Effect<void, HostError>) => void;
};

type SignInAttempt = {
  readonly key: string;
  readonly result: Deferred.Deferred<AgentAssetMcpSignInResult>;
};

/** How long the host keeps a finished sign-in outcome for a client that asks again. */
const SIGN_IN_RESULT_RETENTION = "60 seconds";

const REPLACED_SIGN_IN: AgentAssetMcpSignInResult = {
  outcome: "failed",
  message: "A newer sign-in of this server replaced this one.",
};

export type AgentAssetService = ReturnType<typeof createAgentAssetService>;

export const createAgentAssetService = (dependencies: Dependencies) => {
  const writeLane = createSerialLane();
  const attempts = new Map<string, SignInAttempt>();

  const resolveRoots = (scope: AgentAssetScope): Effect.Effect<AgentAssetRoots, HostError> =>
    Effect.gen(function* () {
      const homeDir = dependencies.homeDirectory();
      if (!homeDir) {
        return yield* new HostValidationError({
          field: "home",
          message: "The host has no home folder, so it cannot read user-level agent assets.",
        });
      }
      if (!scope.workspace || isNoProjectWorkspace(scope.workspace.workspaceId))
        return { homeDir, repoRoot: null };
      const config = yield* dependencies.settings.getLocalRepoConfig(scope.workspace);
      const checkout = yield* requireCheckout(config);
      return { homeDir, repoRoot: checkout.repoPath };
    });

  const runtimeAssets = (
    runtimeKind: RuntimeKind,
  ): Effect.Effect<RuntimeAgentAssetPort, HostError> =>
    Effect.gen(function* () {
      // Agent assets live in the runtime's own config, so the default profile of the kind reads them.
      const runtimeProfileId = defaultRuntimeProfileId(runtimeKind);
      yield* dependencies.runtimeRegistry.requireReady(runtimeProfileId);
      const adapter = yield* dependencies.adapterRegistry.resolveForScope({
        runtimeKind,
        runtimeProfileId,
      });
      return adapter.agentAssets;
    });

  const listRecords = (
    assets: RuntimeAgentAssetPort,
    roots: AgentAssetRoots,
    options: { filesOnly: boolean },
  ) =>
    assets
      .list(roots, options)
      .pipe(Effect.map((records) => records.filter((record) => !isReservedMcp(record))));

  const notifyChanged = (
    roots: AgentAssetRoots,
    readers: ReadonlyArray<RuntimeKind>,
    kind: AgentAssetRecord["kind"],
  ) =>
    Effect.forEach(
      readers,
      (runtimeKind) =>
        Effect.result(runtimeAssets(runtimeKind)).pipe(
          Effect.map((assets) => {
            if (assets._tag === "Success") assets.success.assetsChanged(kind);
          }),
        ),
      { discard: true },
    );

  const trackedPaths = (roots: AgentAssetRoots, paths: ReadonlyArray<string | null>) =>
    Effect.gen(function* () {
      const candidates = [...new Set(paths.filter((path): path is string => path !== null))];
      if (!roots.repoRoot || candidates.length === 0) return () => false;
      const tracked = new Set(yield* dependencies.git.listTrackedPaths(roots.repoRoot, candidates));
      return (path: string | null) => path !== null && tracked.has(path);
    });

  const toDefinition = (
    record: AgentAssetRecord,
    isTracked: (path: string | null) => boolean,
  ): AgentAssetDefinition => {
    const { content, actions } = record;
    return {
      id: record.id,
      kind: record.kind,
      name: record.name,
      description: record.description,
      level: record.level,
      source: record.source,
      sourceLabel: record.sourceLabel,
      path: record.path,
      readers: record.readers,
      active: record.active,
      enabled: record.enabled,
      stateReason: record.stateReason,
      revision: record.revision,
      gitTracked: isTracked(record.path),
      actions,
      content:
        content === null
          ? null
          : content.kind === "mcp_server"
            ? {
                ...content,
                args: [...content.args],
                env: content.env.map(({ key }) => ({ key })),
                headers: content.headers.map(({ key }) => ({ key })),
              }
            : content,
    };
  };

  const currentRecord = (
    records: ReadonlyArray<AgentAssetRecord>,
    ref: AgentAssetDefinitionKey & { readonly revision?: string },
  ) =>
    records.find(
      (record) =>
        record.id === ref.id && (ref.revision === undefined || record.revision === ref.revision),
    ) ?? null;

  const planSave = (input: AgentAssetSaveInput) =>
    planAgentAssetSave({ resolveRoots, runtimeAssets, listRecords }, input);

  return {
    list: (input: AgentAssetRuntimeInput): Effect.Effect<RuntimeAgentAssets, HostError> =>
      Effect.gen(function* () {
        const roots = yield* resolveRoots(input);
        const assets = yield* runtimeAssets(input.runtimeKind);
        const [records, stores] = yield* Effect.all(
          [listRecords(assets, roots, { filesOnly: false }), assets.stores(roots)],
          { concurrency: "unbounded" },
        );
        const isTracked = yield* trackedPaths(
          roots,
          records.map((record) => record.path),
        );
        const levels = roots.repoRoot ? (["user", "repository"] as const) : (["user"] as const);
        // Every location, in the order of preference of the runtime for a new definition.
        const creatable = agentAssetKindValues.flatMap((kind) =>
          levels.flatMap((level) =>
            stores
              .filter((store) => store.kind === kind && store.level === level)
              .map((store) => ({
                kind,
                level,
                location: store.id,
                readers: [...store.readers],
                nativeFormat: store.nativeFormat,
                pathTemplate: store.targetPath(null, AGENT_ASSET_PATH_NAME_TOKEN),
              })),
          ),
        );
        return {
          runtimeKind: input.runtimeKind,
          definitions: records.map((record) => toDefinition(record, isTracked)),
          nativeFields: assets.nativeFields,
          creatable,
        };
      }),

    mcpConnections: (
      input: AgentAssetMcpConnectionsInput,
    ): Effect.Effect<RuntimeMcpConnections, HostError> =>
      Effect.gen(function* () {
        const roots = yield* resolveRoots(input);
        let effectiveRoots = roots;
        if (input.workingDirectory !== undefined) {
          if (!roots.repoRoot) {
            return yield* new HostValidationError({
              field: "workingDirectory",
              message: "Select a workspace to inspect MCP connections for a working directory.",
            });
          }
          const resolved = yield* resolveWorkspaceSessionDirectory(
            dependencies.git,
            roots.repoRoot,
            input.workingDirectory,
          );
          effectiveRoots = {
            homeDir: roots.homeDir,
            repoRoot: resolved.canonicalRepoPath,
            sessionDirectory: resolved.sessionDirectory,
          };
        }
        const assets = yield* runtimeAssets(input.runtimeKind);
        const servers = yield* assets.mcpConnections(effectiveRoots);
        return {
          runtimeKind: input.runtimeKind,
          servers: servers
            .filter((server) => server.name !== RESERVED_AGENT_ASSET_MCP_NAME)
            .map((server) =>
              server.error === null
                ? server
                : { ...server, error: connectionDiagnostic(server.error) },
            ),
        };
      }),

    save: (input: AgentAssetSaveInput): Effect.Effect<AgentAssetSaveResult, HostError> =>
      writeLane.run(
        Effect.gen(function* () {
          const plan = yield* planSave(input);
          if (plan.status === "rejected") {
            return { status: "rejected", issues: [...plan.issues] } as const;
          }
          const { kind, name } = input.draft;
          const secrets = plan.writes.flatMap((write) => secretValues(write.draft));
          const saveWrite = (write: (typeof plan.writes)[number]) =>
            Effect.gen(function* () {
              const runtimeKinds = [...write.runtimeKinds];
              let effect = write.store.write({
                previous: write.previous,
                draft: write.draft,
                nativeText: write.nativeText,
                options: write.options,
                model: write.model,
                sourceFile: write.sourceFile,
              });
              if (write.previous && write.previous.name !== name) {
                for (const { runtimeKind, record } of write.copies) {
                  const assets = yield* runtimeAssets(runtimeKind);
                  effect = assets.keepOffState(plan.roots, record, name, effect);
                }
              }
              const outcome = yield* Effect.result(effect);
              yield* notifyChanged(plan.roots, write.store.readers, kind);
              return outcome._tag === "Failure"
                ? ({
                    outcome: "failed",
                    runtimeKinds,
                    path: write.store.targetPath(write.previous, name),
                    message: redact(errorMessage(outcome.failure), secrets),
                  } as const)
                : ({ outcome: "saved", runtimeKinds, path: outcome.success.path } as const);
            });
          // A new skill copy reads the folder of its source, which an update can rename. So the new
          // copies come first, and the results keep the order of the plan.
          const isNew = (write: (typeof plan.writes)[number]) => write.previous === null;
          const created = yield* Effect.forEach(plan.writes.filter(isNew), saveWrite, {
            concurrency: "unbounded",
          });
          const updated = yield* Effect.forEach(
            plan.writes.filter((write) => !isNew(write)),
            saveWrite,
            { concurrency: "unbounded" },
          );
          const results = plan.writes.map((write) => {
            const result = isNew(write) ? created.shift() : updated.shift();
            if (!result) throw new Error("Each write gives one result.");
            return result;
          });
          return { status: "applied", results } as const;
        }),
      ),

    delete: (input: AgentAssetDeleteInput): Effect.Effect<AgentAssetDeleteResult, HostError> =>
      writeLane.run(
        Effect.gen(function* () {
          const roots = yield* resolveRoots(input);
          const assets = yield* runtimeAssets(input.definition.runtimeKind);
          const records = yield* listRecords(assets, roots, { filesOnly: true });
          const record = currentRecord(records, input.definition);
          if (!record) return { status: "conflict", message: GONE_DEFINITION } as const;
          if (record.origin !== "file" || !record.actions.delete) {
            return yield* new HostValidationError({
              field: "definition",
              message: "This definition is read-only. Remove it from its source instead.",
            });
          }
          yield* record.store.remove(record.entry);
          yield* notifyChanged(roots, record.readers, record.kind);
          return { status: "deleted" } as const;
        }),
      ),

    setEnabled: (input: AgentAssetSetEnabledInput) =>
      writeLane.run(
        Effect.gen(function* () {
          const roots = yield* resolveRoots(input);
          const assets = yield* runtimeAssets(input.definition.runtimeKind);
          const records = yield* listRecords(assets, roots, { filesOnly: false });
          const record = currentRecord(records, input.definition);
          if (!record) {
            return yield* new HostValidationError({
              field: "definition",
              message: GONE_DEFINITION,
            });
          }
          yield* assets.setEnabled(roots, record, input.enabled);
          yield* notifyChanged(roots, record.readers, record.kind);
          return { ok: true } as const;
        }),
      ),

    startMcpSignIn: (
      input: AgentAssetMcpSignInInput,
    ): Effect.Effect<AgentAssetMcpSignInStart, HostError> =>
      Effect.gen(function* () {
        const roots = yield* resolveRoots(input);
        const assets = yield* runtimeAssets(input.runtimeKind);
        const started = yield* assets.startMcpSignIn(roots, input.serverName);
        const key = `${input.runtimeKind}\u0000${roots.repoRoot ?? ""}\u0000${input.serverName}`;
        for (const attempt of attempts.values()) {
          if (attempt.key === key) yield* Deferred.succeed(attempt.result, REPLACED_SIGN_IN);
        }
        const attemptId = globalThis.crypto.randomUUID();
        const result = Deferred.makeUnsafe<AgentAssetMcpSignInResult>();
        attempts.set(attemptId, { key, result });
        // A finished outcome stays readable for a while, so a client that lost the reply can ask
        // again.
        dependencies.runInBackground(
          Effect.raceFirst(
            started.completion.pipe(Effect.flatMap((outcome) => Deferred.succeed(result, outcome))),
            Deferred.await(result),
          ).pipe(
            Effect.andThen(Effect.sleep(SIGN_IN_RESULT_RETENTION)),
            Effect.andThen(
              Effect.sync(() => {
                attempts.delete(attemptId);
              }),
            ),
          ),
        );
        return { attemptId, authorizationUrl: started.authorizationUrl };
      }),

    mcpSignInResult: (input: AgentAssetMcpSignInResultInput) =>
      Effect.gen(function* () {
        const attempt = attempts.get(input.attemptId);
        if (!attempt) {
          return yield* new HostValidationError({
            field: "attemptId",
            message:
              "The host does not know this sign-in, for example after a restart. Read the MCP connection state again.",
          });
        }
        return yield* Deferred.await(attempt.result);
      }),
  };
};

const HTTP_STATUS = /\b(?:HTTP|status)\D{0,4}([1-5]\d\d)\b/i;

const connectionDiagnostic = (nativeError: string) => {
  const status = HTTP_STATUS.exec(nativeError)?.[1];
  return `The runtime could not connect to this server${status ? ` (HTTP ${status})` : ""}. The runtime log has the full error.`;
};

const isReservedMcp = (record: AgentAssetRecord) =>
  record.kind === "mcp_server" && record.name === RESERVED_AGENT_ASSET_MCP_NAME;
