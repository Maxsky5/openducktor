import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { Effect } from "effect";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  toHostOperationError,
} from "../../effect/host-errors";

export type ProcessTreePlatform = NodeJS.Platform;
export type KillProcess = (pid: number, signal?: NodeJS.Signals | 0) => boolean;
type ProcessCommandResult = {
  status: number | null;
  stdout: Buffer;
  stderr: Buffer;
  error?: Error;
};

type ProcessCommandRunner = (
  command: string,
  args: string[],
) => Effect.Effect<ProcessCommandResult>;

export type InspectProcessTreeDependencies = {
  platform: ProcessTreePlatform;
  runCommand: ProcessCommandRunner;
};

export type ProcessTreeInspector = (
  pid: number,
) => Effect.Effect<boolean, HostOperationErrorAggregate>;

type SignalProcessTreeDependencies = {
  platform: ProcessTreePlatform;
  kill: KillProcess;
  runCommand: ProcessCommandRunner;
  isAlive: (pid: number) => boolean;
};

type ProcessTreeSignalTargets = {
  pid: number;
  platform: ProcessTreePlatform;
  processGroupIds: number[];
  descendantIds: number[];
};

export type TerminateProcessTreeInput = {
  pid: number;
  label: string;
  isClosed: () => boolean;
  waitForExit: (timeoutMs: number) => Effect.Effect<boolean, HostOperationErrorAggregate>;
  stopTimeoutMs: number;
  /**
   * The root process is the shell of a terminal. An interactive shell ignores SIGTERM, so it gets
   * SIGHUP, as when a terminal window closes. It gets it only when its programs have exited,
   * because its exit sends SIGHUP to them, which would cut their SIGTERM cleanup short.
   */
  hangUpShell?: boolean;
  signalDependencies?: SignalProcessTreeDependencies;
};

export type ProcessTreeTerminator = (
  input: TerminateProcessTreeInput,
) => Effect.Effect<void, HostOperationErrorAggregate>;

export type ObservedStateSubscription = (listener: () => void) => () => void;

export const waitForObservedState = ({
  isComplete,
  subscribe,
  timeoutMs,
}: {
  isComplete: () => boolean;
  subscribe: ObservedStateSubscription;
  timeoutMs: number;
}): Effect.Effect<boolean> => {
  if (isComplete()) return Effect.succeed(true);
  return Effect.callback<boolean>((resume, signal) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      resume(Effect.succeed(value));
    };
    const onObserved = () => {
      if (isComplete()) finish(true);
    };
    const onAbort = () => finish(false);
    const unsubscribe = subscribe(onObserved);
    const timeout = setTimeout(() => finish(isComplete()), timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    onObserved();
  });
};

const defaultSignalProcessTreeDependencies = (): SignalProcessTreeDependencies => {
  const kill: KillProcess = process.kill;
  return {
    platform: process.platform,
    kill,
    runCommand: runProcessCommand,
    isAlive: (pid) => processIsAlive(pid, kill),
  };
};

export const processIsAlive = (pid: number, kill: KillProcess = process.kill): boolean => {
  try {
    kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const processTreeIsAlive = (
  pid: number,
  platform: ProcessTreePlatform = process.platform,
  kill: KillProcess = process.kill,
): boolean => processIsAlive(platform === "win32" ? pid : -pid, kill);

const runProcessCommand: ProcessCommandRunner = (command, args) =>
  Effect.callback<ProcessCommandResult>((resume, signal) => {
    // Shutdown inspects process trees after a terminal signal. In its own process group, a
    // repeated Ctrl+C cannot kill the inspection and make the runtime stop fail. `execFile`
    // ignores `detached`, so this runner uses `spawn`.
    const child = spawn(command, args, {
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    let settled = false;
    const finish = (status: number, error?: Error): void => {
      if (settled) return;
      settled = true;
      const result: ProcessCommandResult = {
        status,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      };
      if (error) {
        result.error = error;
      }
      resume(Effect.succeed(result));
    };
    child.once("error", (error) => finish(1, error));
    child.once("close", (code, exitSignal) => {
      if (code === 0) {
        finish(0);
        return;
      }
      const reason = exitSignal ? `signal ${exitSignal}` : `exit code ${code}`;
      finish(code ?? 1, new Error(`Command failed with ${reason}: ${command} ${args.join(" ")}`));
    });
    const abort = (): void => {
      child.kill();
    };
    signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });

export const processTreeHasChildren = (
  pid: number,
  dependencies: InspectProcessTreeDependencies = {
    platform: process.platform,
    runCommand: runProcessCommand,
  },
): Effect.Effect<boolean, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    yield* Effect.try({
      try: () => assertValidPid(pid, "process tree"),
      catch: (cause) => toHostOperationError(cause, "process-tree.inspect", { pid }),
    });
    const { platform, runCommand } = dependencies;
    const result = yield* runCommand(
      platform === "win32" ? "powershell.exe" : "ps",
      platform === "win32"
        ? [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `(Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${pid}' | Select-Object -First 1 -ExpandProperty ProcessId)`,
          ]
        : ["-Ao", "ppid="],
    );
    if (result.error || result.status !== 0) {
      const fields = {
        message: `Failed to inspect child processes for process ${pid}.`,
        operation: "process-tree.inspect",
        details: {
          pid,
          platform,
          status: result.status,
          stderr: result.stderr.toString("utf8").trim(),
        },
      };
      return yield* Effect.fail(
        result.error
          ? new HostOperationError({ ...fields, cause: result.error })
          : new HostOperationError(fields),
      );
    }
    if (platform === "win32") return result.stdout.toString("utf8").trim().length > 0;
    return result.stdout
      .toString("utf8")
      .split(/\s+/)
      .some((parentPid) => Number(parentPid) === pid);
  });

const isAlreadyExitedError = (cause: unknown): boolean =>
  cause instanceof Error && "code" in cause && cause.code === "ESRCH";

const assertValidPid = (pid: number, label: string): void => {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new HostOperationError({
      message: `Cannot stop ${label}: invalid process pid ${pid}.`,
      operation: "process-tree.stop",
      details: { pid, label },
    });
  }
};

const inspectProcessTreeSignalTargets = (
  pid: number,
  dependencies: SignalProcessTreeDependencies,
): Effect.Effect<ProcessTreeSignalTargets, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    if (dependencies.platform === "win32") {
      return { pid, platform: dependencies.platform, processGroupIds: [], descendantIds: [] };
    }

    const result = yield* dependencies.runCommand("ps", ["-Ao", "pid=,ppid=,pgid="]);
    if (result.error || result.status !== 0) {
      const fields = {
        message: `Failed to inspect Unix process groups for process ${pid}.`,
        operation: "process-tree.stop",
        details: {
          pid,
          platform: dependencies.platform,
          status: result.status,
          stderr: result.stderr.toString("utf8").trim(),
        },
      };
      return yield* Effect.fail(
        result.error
          ? new HostOperationError({ ...fields, cause: result.error })
          : new HostOperationError(fields),
      );
    }

    const processes = result.stdout
      .toString("utf8")
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter(
        (entry): entry is [number, number, number] =>
          entry.length === 3 && entry.every((value) => Number.isInteger(value) && value >= 0),
      );
    const childrenByParent = new Map<number, Array<[number, number]>>();
    let rootProcessGroupId = pid;
    for (const [processId, parentProcessId, processGroupId] of processes) {
      if (processId === pid && processGroupId > 0) rootProcessGroupId = processGroupId;
      const children = childrenByParent.get(parentProcessId) ?? [];
      children.push([processId, processGroupId]);
      childrenByParent.set(parentProcessId, children);
    }

    const descendants = [...(childrenByParent.get(pid) ?? [])];
    const descendantGroupIds = new Set<number>();
    for (let index = 0; index < descendants.length; index += 1) {
      const [processId, processGroupId] = descendants[index] ?? [];
      if (processId === undefined || processGroupId === undefined) continue;
      if (processGroupId > 0 && processGroupId !== rootProcessGroupId) {
        descendantGroupIds.add(processGroupId);
      }
      descendants.push(...(childrenByParent.get(processId) ?? []));
    }

    return {
      pid,
      platform: dependencies.platform,
      processGroupIds: [...descendantGroupIds, rootProcessGroupId],
      descendantIds: descendants.map(([processId]) => processId),
    };
  });

const signalUnlessExited = (
  target: number,
  signal: NodeJS.Signals,
  { kill, isAlive }: Pick<SignalProcessTreeDependencies, "kill" | "isAlive">,
): void => {
  try {
    kill(target, signal);
  } catch (cause) {
    if (isAlreadyExitedError(cause) || !isAlive(target)) return;
    throw cause;
  }
};

const signalProcessTree = (
  targets: ProcessTreeSignalTargets,
  signal: NodeJS.Signals,
  dependencies: SignalProcessTreeDependencies = defaultSignalProcessTreeDependencies(),
): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const { pid, processGroupIds } = targets;
    const { platform, kill, runCommand, isAlive } = dependencies;

    if (platform === "win32") {
      const result = yield* runCommand("taskkill", ["/pid", String(pid), "/t", "/f"]);
      if (result.status === 0 || !isAlive(pid)) {
        return;
      }
      throw new HostOperationError({
        message: `Failed to stop Windows process tree ${pid} with taskkill for ${signal}.`,
        operation: "process-tree.stop",
        details: { pid, signal },
      });
    }

    for (const processGroupId of processGroupIds) {
      yield* Effect.try({
        try: () => signalUnlessExited(-processGroupId, signal, { kill, isAlive }),
        catch: (cause) =>
          toHostOperationError(cause, "process-tree.signal", { pid, processGroupId, signal }),
      });
    }
  });

const signalProcessTreeEffect = (
  targets: ProcessTreeSignalTargets,
  signal: NodeJS.Signals,
  dependencies: SignalProcessTreeDependencies,
) =>
  signalProcessTree(targets, signal, dependencies).pipe(
    Effect.mapError((cause) =>
      toHostOperationError(cause, "process-tree.signal", { pid: targets.pid, signal }),
    ),
  );

const signalTargetsAreClosed = (
  targets: ProcessTreeSignalTargets,
  dependencies: SignalProcessTreeDependencies,
): boolean => {
  if (targets.platform === "win32") return !dependencies.isAlive(targets.pid);
  return targets.processGroupIds.every((processGroupId) => !dependencies.isAlive(-processGroupId));
};

/** Checks `isComplete` each 10 ms, because the exit of another process gives no event. */
const pollUntil = (isComplete: () => boolean, timeoutMs: number): Effect.Effect<boolean> => {
  if (isComplete()) return Effect.succeed(true);
  return Effect.callback<boolean>((resume, signal) => {
    const deadline = Date.now() + timeoutMs;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const finish = (closed: boolean): void => {
      if (timeout) clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      resume(Effect.succeed(closed));
    };
    const check = (): void => {
      if (isComplete()) {
        finish(true);
        return;
      }
      if (Date.now() >= deadline) {
        finish(false);
        return;
      }
      timeout = setTimeout(check, Math.min(10, Math.max(1, deadline - Date.now())));
    };
    const onAbort = (): void => finish(false);
    signal.addEventListener("abort", onAbort, { once: true });
    check();
    return Effect.sync(() => {
      if (timeout) clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
    });
  });
};

const waitForProcessTreeExit = (
  targets: ProcessTreeSignalTargets,
  dependencies: SignalProcessTreeDependencies,
  waitForExit: TerminateProcessTreeInput["waitForExit"],
  timeoutMs: number,
): Effect.Effect<boolean, HostOperationErrorAggregate> =>
  Effect.all(
    [
      waitForExit(timeoutMs),
      pollUntil(() => signalTargetsAreClosed(targets, dependencies), timeoutMs),
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.map(([ownerClosed, targetsClosed]) => ownerClosed && targetsClosed));

/** Sends SIGHUP to the shell when it is the last process of its terminal. */
const hangUpShellWhenAlone = (
  targets: ProcessTreeSignalTargets,
  dependencies: SignalProcessTreeDependencies,
  timeoutMs: number,
): Effect.Effect<void, HostOperationErrorAggregate> => {
  const { pid, processGroupIds, descendantIds } = targets;
  // The root group comes last.
  const programs = [...processGroupIds.slice(0, -1).map((groupId) => -groupId), ...descendantIds];
  return pollUntil(() => !programs.some(dependencies.isAlive), timeoutMs).pipe(
    Effect.flatMap((alone) =>
      Effect.try({
        try: () => {
          if (alone && !signalTargetsAreClosed(targets, dependencies))
            signalUnlessExited(pid, "SIGHUP", dependencies);
        },
        catch: (cause) =>
          toHostOperationError(cause, "process-tree.signal", { pid, signal: "SIGHUP" }),
      }),
    ),
  );
};

export const terminateProcessTree = ({
  pid,
  label,
  isClosed,
  waitForExit,
  stopTimeoutMs,
  hangUpShell = false,
  signalDependencies,
}: TerminateProcessTreeInput): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    yield* Effect.try({
      try: () => assertValidPid(pid, label),
      catch: (cause) => toHostOperationError(cause, "process-tree.stop", { pid, label }),
    });
    if (isClosed()) {
      return;
    }

    const dependencies = signalDependencies ?? defaultSignalProcessTreeDependencies();
    const targets = yield* inspectProcessTreeSignalTargets(pid, dependencies);

    yield* signalProcessTreeEffect(targets, "SIGTERM", dependencies);
    const [stopped] = yield* Effect.all(
      [
        waitForProcessTreeExit(targets, dependencies, waitForExit, stopTimeoutMs),
        hangUpShell && dependencies.platform !== "win32"
          ? hangUpShellWhenAlone(targets, dependencies, stopTimeoutMs)
          : Effect.void,
      ],
      { concurrency: "unbounded" },
    );
    if (stopped) return;

    yield* signalProcessTreeEffect(targets, "SIGKILL", dependencies);
    if (yield* waitForProcessTreeExit(targets, dependencies, waitForExit, stopTimeoutMs)) {
      return;
    }

    return yield* Effect.fail(
      new HostOperationError({
        message: `Timed out waiting ${stopTimeoutMs}ms per signal for ${label} process tree ${pid} to stop after SIGTERM and SIGKILL.`,
        operation: "process-tree.stop",
        details: { pid, label, stopTimeoutMs },
      }),
    );
  });

export const waitForChildProcessClose = (
  child: Pick<EventEmitter, "once" | "off">,
  isClosed: () => boolean,
  timeoutMs: number,
): Effect.Effect<boolean> =>
  waitForObservedState({
    isComplete: isClosed,
    timeoutMs,
    subscribe: (listener) => {
      child.once("close", listener);
      return () => child.off("close", listener);
    },
  });

export const shouldStartDetachedProcessGroup = (
  platform: ProcessTreePlatform = process.platform,
): boolean => platform !== "win32";
