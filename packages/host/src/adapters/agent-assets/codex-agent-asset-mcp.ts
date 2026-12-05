import type {
  CodexAppServerAdapter,
  CodexMcpNotification,
} from "@openducktor/adapters-codex-app-server";
import {
  type AgentAssetMcpSignInResult,
  type CodexAppServerMcpServerStatus,
  type RuntimeMcpConnection,
} from "@openducktor/contracts";
import { Deferred, Duration, Effect, Option } from "effect";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import type {
  AgentAssetMcpSignInStart,
  AgentAssetRoots,
} from "../../ports/runtime-agent-asset-port";

export type CodexAssetController = Pick<
  CodexAppServerAdapter,
  | "listAssetSkills"
  | "startAssetThread"
  | "releaseAssetThread"
  | "listMcpServerStatuses"
  | "startMcpOauthLogin"
  | "subscribeMcpNotifications"
  | "requestSkillCatalogReload"
>;

const MCP_STARTUP_WAIT = Duration.seconds(10);
const MCP_SIGN_IN_TIMEOUT_SECONDS = 300;

export const createCodexCall =
  (runtimeId: string) =>
  <A>(operation: string, run: () => Promise<A>): Effect.Effect<A, HostError> =>
    Effect.tryPromise({
      try: run,
      catch: (cause) => toHostOperationError(cause, `codexAgentAssets.${operation}`, { runtimeId }),
    });

const toConnections = (status: CodexAppServerMcpServerStatus): RuntimeMcpConnection[] => {
  const base = { name: status.name, error: null, signIn: null };
  switch (status.runtimeStatus) {
    case null:
      return [];
    case "connected":
      return [{ ...base, state: "connected" }];
    case "starting":
      return [{ ...base, state: "connecting" }];
    case "notStarted":
      return [{ ...base, state: "not_started" }];
    case "authenticationRequired":
      return [
        {
          ...base,
          state: "needs_sign_in",
          error: status.toolsError ?? null,
          signIn: { via: "runtime" },
        },
      ];
    case "failed":
    case "cancelled":
      return [
        {
          ...base,
          state: "failed",
          error: status.toolsError ?? `Codex reported the server as ${status.runtimeStatus}.`,
        },
      ];
    case "disabled":
      return [{ ...base, state: "disabled" }];
  }
};

const isStarting = (status: CodexAppServerMcpServerStatus) => status.runtimeStatus === "starting";

export const createCodexMcpOperations = (controller: CodexAssetController, runtimeId: string) => {
  const call = createCodexCall(runtimeId);
  const startThread = (cwd: string, release: () => void) =>
    call("startThread", () => controller.startAssetThread(runtimeId, cwd)).pipe(
      Effect.tapError(() => Effect.sync(release)),
    );
  const releaseThread = (threadId: string) =>
    call("releaseThread", () => controller.releaseAssetThread(runtimeId, threadId)).pipe(
      Effect.ignore,
    );

  const connections = (
    roots: AgentAssetRoots,
  ): Effect.Effect<ReadonlyArray<RuntimeMcpConnection>, HostError> => {
    const starting = new Map<string, boolean>();
    let wake: (() => void) | null = null;
    let stopped = false;
    const listener = {
      onNotification: (notification: CodexMcpNotification) => {
        if (notification.method !== "mcpServer/startupStatus/updated") return;
        starting.set(notification.params.name, notification.params.status === "starting");
        wake?.();
      },
      onRuntimeStopped: () => {
        stopped = true;
        wake?.();
      },
    };
    const read = (threadId: string) =>
      call("listMcpServers", () => controller.listMcpServerStatuses(runtimeId, threadId));
    return Effect.acquireUseRelease(
      Effect.gen(function* () {
        const unsubscribe = yield* call("subscribe", () =>
          controller.subscribeMcpNotifications(runtimeId, listener),
        );
        const threadId = yield* startThread(roots.repoRoot ?? roots.homeDir, unsubscribe);
        return { threadId, unsubscribe };
      }),
      ({ threadId }) =>
        Effect.gen(function* () {
          const first = yield* read(threadId);
          const pending = first.filter(isStarting).map((server) => server.name);
          const stillStarting = () =>
            !stopped && pending.some((name) => starting.get(name) !== false);
          if (stillStarting()) {
            yield* Effect.callback<void>((resume) => {
              wake = () => {
                if (!stillStarting()) resume(Effect.void);
              };
              return Effect.sync(() => {
                wake = null;
              });
            }).pipe(Effect.timeoutOption(MCP_STARTUP_WAIT));
          }
          const servers = pending.length > 0 ? yield* read(threadId) : first;
          return servers.flatMap(toConnections);
        }),
      ({ threadId, unsubscribe }) =>
        Effect.sync(unsubscribe).pipe(Effect.andThen(releaseThread(threadId))),
    );
  };

  const startSignIn = (
    roots: AgentAssetRoots,
    serverName: string,
  ): Effect.Effect<AgentAssetMcpSignInStart, HostError> =>
    Effect.gen(function* () {
      const outcome = Deferred.makeUnsafe<AgentAssetMcpSignInResult>();
      let loginId: string | null = null;
      const settle = (result: AgentAssetMcpSignInResult) =>
        Deferred.doneUnsafe(outcome, Effect.succeed(result));
      const unsubscribe = yield* call("subscribe", () =>
        controller.subscribeMcpNotifications(runtimeId, {
          onNotification: (notification) => {
            if (notification.method !== "mcpServer/oauthLogin/completed") return;
            const { params } = notification;
            if (params.name !== serverName) return;
            if (loginId && params.loginId && params.loginId !== loginId) return;
            settle(
              params.success
                ? { outcome: "completed" }
                : {
                    outcome: "failed",
                    message: params.error ?? "Codex reported no reason. Sign in again.",
                  },
            );
          },
          onRuntimeStopped: () =>
            settle({
              outcome: "failed",
              message: "Codex stopped before the sign-in finished. Start Codex and sign in again.",
            }),
        }),
      );
      const threadId = roots.repoRoot ? yield* startThread(roots.repoRoot, unsubscribe) : null;
      const release = Effect.sync(unsubscribe).pipe(
        Effect.andThen(threadId ? releaseThread(threadId) : Effect.void),
      );
      const login = yield* call("signIn", () =>
        controller.startMcpOauthLogin(runtimeId, {
          name: serverName,
          threadId,
          timeoutSecs: MCP_SIGN_IN_TIMEOUT_SECONDS,
        }),
      ).pipe(Effect.tapError(() => release));
      loginId = login.loginId ?? null;
      const completion = Deferred.await(outcome).pipe(
        Effect.timeoutOption(Duration.seconds(MCP_SIGN_IN_TIMEOUT_SECONDS)),
        Effect.map(
          Option.getOrElse((): AgentAssetMcpSignInResult => ({
            outcome: "failed",
            message: "The sign-in did not finish in time. Sign in again.",
          })),
        ),
        Effect.ensuring(release),
      );
      return { authorizationUrl: login.authorizationUrl, completion };
    });

  return { connections, startSignIn };
};
