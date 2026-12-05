import { Worker } from "node:worker_threads";
import {
  deleteEnvironmentVariable,
  sanitizeChildProcessEnvironment,
  setEnvironmentVariable,
} from "../../domain/runtimes/child-process-environment";
import { readClaudeConfigDirOverride } from "../../domain/runtimes/runtime-directories";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { siblingWorkerUrl } from "../../infrastructure/sibling-worker-url";
import {
  invokeDirectClaudeSdkHelper,
  type ClaudeSdkHelperMethod,
  type ClaudeSdkHelperReply,
  type ClaudeSdkHelperRequest,
  type ClaudeSdkHelperResult,
  type ClaudeSdkHelpers,
  type ClaudeSdkHelperSuccessReply,
} from "./claude-sdk-helper-worker-protocol";

export type { ClaudeSdkHelpers };

export type ManagedClaudeSdkHelpers = ClaudeSdkHelpers & {
  readonly dispose: () => Promise<void>;
};

const HELPER_METHODS = [
  "listSessions",
  "getSessionInfo",
  "getSessionMessages",
  "forkSession",
  "deleteSession",
  "renameSession",
  "resolveSettings",
] as const satisfies readonly ClaudeSdkHelperMethod[];

const mapHelpers = (
  invoke: (
    method: ClaudeSdkHelperMethod,
    args: ClaudeSdkHelperRequest["args"],
  ) => Promise<ClaudeSdkHelperResult>,
): ClaudeSdkHelpers => {
  const entries = HELPER_METHODS.map(
    (method) =>
      [method, (...args: ClaudeSdkHelperRequest["args"]) => invoke(method, args)] as const,
  );
  // SAFETY: `HELPER_METHODS` covers every key of `ClaudeSdkHelpers`, and each wrapper forwards exact method arguments and return types.
  return Object.fromEntries(entries) as ClaudeSdkHelpers;
};

export const defaultDirectClaudeSdkHelpers: ClaudeSdkHelpers = mapHelpers(
  invokeDirectClaudeSdkHelper,
);

const buildHelperWorkerEnv = (
  hostEnv: NodeJS.ProcessEnv,
  profileEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
  const env = sanitizeChildProcessEnvironment(hostEnv);
  const configDir = readClaudeConfigDirOverride(profileEnv);
  if (configDir) {
    setEnvironmentVariable(env, "CLAUDE_CONFIG_DIR", configDir);
  } else {
    deleteEnvironmentVariable(env, "CLAUDE_CONFIG_DIR");
  }
  return env;
};

type PendingHelperRequest = {
  readonly resolve: (reply: ClaudeSdkHelperSuccessReply) => void;
  readonly reject: (reason: Error) => void;
};

const createDirectRedactedHelpers = (
  redact: (text: string) => string,
): ManagedClaudeSdkHelpers => ({
  ...mapHelpers((method, args) =>
    invokeDirectClaudeSdkHelper(method, args).catch((cause: unknown) => {
      throw new Error(redact(cause instanceof Error ? cause.message : String(cause)));
    }),
  ),
  dispose: () => Promise.resolve(),
});

type HelperWorker = {
  on(event: "message", listener: (reply: ClaudeSdkHelperReply) => void): void;
  on(event: "error", listener: (cause: Error) => void): void;
  on(event: "exit", listener: (code: number) => void): void;
  postMessage(request: ClaudeSdkHelperRequest): void;
  terminate(): Promise<number>;
};
type HelperWorkerFactory = (url: URL, options: { readonly env: NodeJS.ProcessEnv }) => HelperWorker;

/**
 * Runs host-side Claude Agent SDK helpers directly when the profile uses the host process's
 * `CLAUDE_CONFIG_DIR`, or in one dedicated Worker thread when the profile overrides it.
 */
export const createClaudeSdkHelperClient = (options: {
  readonly env: NodeJS.ProcessEnv;
  readonly hostEnv?: NodeJS.ProcessEnv | undefined;
  readonly redact?: ((text: string) => string) | undefined;
  readonly createWorker?: HelperWorkerFactory | undefined;
}): ManagedClaudeSdkHelpers => {
  const redact = options.redact ?? ((text: string) => text);
  const hostEnv = options.hostEnv ?? process.env;
  const desiredConfigDir = readClaudeConfigDirOverride(options.env) ?? undefined;
  const hostConfigDir = readClaudeConfigDirOverride(hostEnv) ?? undefined;
  if (desiredConfigDir === hostConfigDir) {
    return createDirectRedactedHelpers(redact);
  }
  const workerEnv = buildHelperWorkerEnv(hostEnv, options.env);
  const spawnWorker: HelperWorkerFactory =
    options.createWorker ?? ((url, workerOptions) => new Worker(url, workerOptions));
  let worker: HelperWorker | null = null;
  let disposed = false;
  let nextId = 1;
  const pending = new Map<number, PendingHelperRequest>();

  const rejectAll = (cause: Error): void => {
    for (const entry of pending.values()) {
      entry.reject(cause);
    }
    pending.clear();
  };

  const ensureWorker = (): HelperWorker => {
    if (disposed) {
      throw new Error("Claude SDK helper worker was already stopped.");
    }
    if (worker) return worker;
    const nextWorker = spawnWorker(siblingWorkerUrl(import.meta.url, "claude-sdk-helper-worker"), {
      env: workerEnv,
    });
    nextWorker.on("message", (reply: ClaudeSdkHelperReply) => {
      const entry = pending.get(reply.id);
      if (!entry) return;
      pending.delete(reply.id);
      if (reply.ok) {
        entry.resolve(reply);
      } else {
        entry.reject(new Error(redact(reply.error)));
      }
    });
    nextWorker.on("error", (cause) => {
      const redactedCause = redactError(cause, redact);
      const error = new Error(`Claude SDK helper worker failed: ${redactedCause.message}`, {
        cause: redactedCause,
      });
      if (worker === nextWorker) worker = null;
      rejectAll(error);
    });
    nextWorker.on("exit", (code) => {
      if (worker === nextWorker) worker = null;
      if (pending.size > 0) {
        rejectAll(new Error(`Claude SDK helper worker exited with code ${code}.`));
      }
    });
    worker = nextWorker;
    return nextWorker;
  };

  const invoke = (
    method: ClaudeSdkHelperMethod,
    args: ClaudeSdkHelperRequest["args"],
  ): Promise<ClaudeSdkHelperResult> =>
    new Promise((resolve, reject) => {
      let activeWorker: HelperWorker;
      try {
        activeWorker = ensureWorker();
      } catch (cause) {
        reject(cause instanceof Error ? cause : new Error(String(cause)));
        return;
      }
      const id = nextId++;
      pending.set(id, {
        resolve: (reply) => resolve(reply.result),
        reject,
      });
      // SAFETY: Each wrapper created by `mapHelpers` pairs `method` with its exact `args` tuple.
      const request = { id, method, args } as ClaudeSdkHelperRequest;
      try {
        activeWorker.postMessage(request);
      } catch (cause) {
        pending.delete(id);
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    });

  return {
    ...mapHelpers(invoke),
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      const active = worker;
      worker = null;
      rejectAll(new Error("Claude SDK helper worker stopped."));
      if (active) {
        await active.terminate();
      }
    },
  };
};
