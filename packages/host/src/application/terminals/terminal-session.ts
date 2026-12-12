import type { TerminalRef, TerminalSummary } from "@openducktor/contracts";
import { Deferred, Effect, type Fiber } from "effect";
import type { TerminalGrid, TerminalPtyHandle } from "../../ports/terminal-pty-port";
import type { TerminalCommandResult } from "./terminal-command";
import { TERMINAL_LIMITS } from "./terminal-limits";
import { TerminalScreenState } from "./terminal-screen-state";
import { TerminalSessionOutput } from "./terminal-session-output";
import type { TerminalTitleTracker } from "./terminal-title-tracker";
import { type SerialLane } from "../../effect/serial-gate";

/** The command of a command terminal. The result settles once, when the command ends. */
export type TerminalCommandRun = {
  phase: "command" | "shell";
  lineIndex: number;
  stopRequested: boolean;
  readonly result: Deferred.Deferred<TerminalCommandResult>;
  onResult?: (result: TerminalCommandResult) => void;
};

export type TerminalSession = {
  /** The runner and terminal that each frame of this terminal names. */
  readonly ref: TerminalRef;
  summary: TerminalSummary;
  output: TerminalSessionOutput;
  screen: TerminalScreenState;
  screenReleaseStarted: boolean;
  operations: SerialLane;
  grid: TerminalGrid;
  readonly shell: string;
  command: string | null;
  ready: Deferred.Deferred<boolean>;
  runningCommand: string | null;
  inputOwner: "action" | "restart" | null;
  readonly commandRun: TerminalCommandRun | null;
  resources: TerminalSessionResources;
};

export const createTerminalSession = (input: TerminalSessionInput): TerminalSession => {
  const screen = new TerminalScreenState(input.grid);
  const ref = { runnerId: input.runnerId, terminalId: input.summary.terminalId };
  return {
    ref,
    summary: input.summary,
    output: new TerminalSessionOutput(ref, input.replayByteLimit, () => screen.snapshot()),
    screen,
    screenReleaseStarted: false,
    operations: input.operations,
    grid: input.grid,
    shell: input.shell,
    command: input.command,
    ready: Deferred.makeUnsafe(),
    runningCommand: null,
    inputOwner: null,
    commandRun: input.commandRun,
    resources: new TerminalSessionResources(input.titleTracker),
  };
};

export const copyTerminalSummary = (session: TerminalSession): TerminalSummary => ({
  ...session.summary,
  context: { ...session.summary.context },
});

export const isLiveTerminal = (session: TerminalSession): boolean =>
  session.summary.lifecycle === "starting" ||
  session.summary.lifecycle === "running" ||
  session.summary.lifecycle === "closing" ||
  session.summary.lifecycle === "close_failed";

export const isCommandRunning = (session: TerminalSession): boolean =>
  session.commandRun?.phase === "command" && isLiveTerminal(session);

export const canRestartCommand = (session: TerminalSession): boolean =>
  session.summary.lifecycle === "running" &&
  session.runningCommand !== null &&
  !(session.summary.startedBy === "host" && isCommandRunning(session));

/** Settles the command result once. Call it after queued output is parsed, before the screen is released. */
export const settleCommandRun = (
  session: TerminalSession,
  result: (outputTail: readonly string[]) => TerminalCommandResult,
): void => {
  const run = session.commandRun;
  if (!run || Deferred.isDoneUnsafe(run.result)) return;
  const outputTail = session.screen.outputTail(TERMINAL_LIMITS.commandOutputTailLines);
  let outcome = result(outputTail);
  if (run.stopRequested && outcome.type === "exited") {
    outcome = {
      type: "failed",
      message: "The Action stopped. Run the Action again to finish it.",
      outputTail,
    };
  }
  Deferred.doneUnsafe(run.result, Effect.succeed(outcome));
  run.onResult?.(outcome);
  delete run.onResult;
};

/** Settles the command result after the screen parses the queued output. */
export const settleCommandRunAfterOutput = (
  session: TerminalSession,
  result: (outputTail: readonly string[]) => TerminalCommandResult,
): void => {
  const run = session.commandRun;
  if (!run || Deferred.isDoneUnsafe(run.result)) return;
  void session.screen.drained().then(() => settleCommandRun(session, result));
};

export const activateTerminalSession = (
  session: TerminalSession,
  handle: TerminalPtyHandle,
): boolean => {
  if (session.summary.lifecycle !== "starting" || !session.resources.activate(handle)) return false;
  session.summary.lifecycle = "running";
  return true;
};

export const beginTerminalClose = (session: TerminalSession): void => {
  session.summary.lifecycle = "closing";
};

export const markTerminalCloseFailed = (session: TerminalSession): void => {
  session.summary.lifecycle = "close_failed";
};

export const markTerminalOverflowed = (session: TerminalSession): boolean => {
  return session.output.markOverflowed();
};

export const forgetTerminalSession = (session: TerminalSession): void => {
  session.resources.dispose();
  session.inputOwner = null;
  Deferred.doneUnsafe(session.ready, Effect.succeed(false));
  if (session.screenReleaseStarted) return;
  session.screenReleaseStarted = true;
  void session.screen.drained().then(() => {
    settleCommandRun(session, closedResult);
    session.screen.dispose();
  });
};

export const exitTerminalSession = (
  session: TerminalSession,
  {
    exitCode,
    signal,
    exitedAt,
  }: { exitCode: number | null; signal: string | null; exitedAt: string },
): boolean => {
  if (session.summary.lifecycle === "exited") return false;
  session.resources.dispose();
  session.inputOwner = null;
  Deferred.doneUnsafe(session.ready, Effect.succeed(false));
  settleCommandRunAfterOutput(session, closedResult);
  session.summary.lifecycle = "exited";
  session.summary.exit = {
    exitCode,
    signal,
    finalSequence: session.output.nextSequence,
    exitedAt,
  };
  return true;
};

const closedResult = (outputTail: readonly string[]): TerminalCommandResult => ({
  type: "closed",
  outputTail,
});

class TerminalSessionResources {
  private currentHandle: TerminalPtyHandle | null = null;
  private disposed = false;
  private submission: Fiber.Fiber<void> | null = null;

  constructor(private readonly titleTracker: TerminalTitleTracker) {}

  get handle(): TerminalPtyHandle | null {
    return this.currentHandle;
  }

  activate(handle: TerminalPtyHandle): boolean {
    if (this.disposed) return false;
    this.currentHandle = handle;
    return true;
  }

  ownSubmission(fiber: Fiber.Fiber<void>): void {
    if (this.disposed) fiber.interruptUnsafe();
    else this.submission = fiber;
  }

  releaseHandle(): void {
    this.currentHandle = null;
  }

  consumeOutput(data: Uint8Array): void {
    if (!this.disposed) this.titleTracker.consume(data);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.submission?.interruptUnsafe();
    this.submission = null;
    this.titleTracker.dispose();
    this.currentHandle = null;
  }
}

type TerminalSessionInput = {
  /** The runner that runs the terminal. */
  runnerId: string;
  summary: TerminalSummary;
  titleTracker: TerminalTitleTracker;
  operations: SerialLane;
  replayByteLimit: number;
  shell: string;
  grid: TerminalGrid;
  command: string | null;
  commandRun: TerminalCommandRun | null;
};
