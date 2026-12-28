import {
  createOpenDucktorDailyLogWriter,
  formatLogTimestamp,
  logStreamSupportsColor,
  type OpenDucktorConfigDirScope,
  type OpenDucktorDailyLogWriter,
  type OpenDucktorLogPersistenceError,
} from "@openducktor/host";
import { Effect, Exit, Inspectable } from "effect";
import { causeToElectronBoundaryError } from "../effect/electron-errors";

const ANSI_RESET = "\u001b[0m";
const ANSI_DIM = "\u001b[2m";
const ANSI_BLUE = "\u001b[34m";
const ANSI_GREEN = "\u001b[32m";
const ANSI_ORANGE = "\u001b[33m";
const ANSI_RED = "\u001b[31m";

type LogLevel = "INFO" | "WARN" | "ERROR";

type LogStream = {
  isTTY?: boolean;
  write(chunk: string): void;
};

type ElectronMainLoggerInput = {
  configDirScope?: OpenDucktorConfigDirScope;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  stream?: LogStream;
  writer?: OpenDucktorDailyLogWriter;
};

export type ElectronMainLogger = {
  error(message: string, cause?: unknown): Effect.Effect<void, OpenDucktorLogPersistenceError>;
  info(message: string): Effect.Effect<void, OpenDucktorLogPersistenceError>;
  warn(message: string): Effect.Effect<void, OpenDucktorLogPersistenceError>;
};

type InitializeElectronMainLoggerOptions<Failure> = {
  exitProcess(exitCode: number): never;
  loggerEffect: Effect.Effect<ElectronMainLogger, Failure>;
  reportFailure(cause: unknown): void;
};

const colorize = (useAnsi: boolean, color: string, value: string): string =>
  useAnsi ? `${color}${value}${ANSI_RESET}` : value;

const colorForLevel = (level: LogLevel): string => {
  if (level === "ERROR") {
    return ANSI_RED;
  }
  if (level === "WARN") {
    return ANSI_ORANGE;
  }
  return ANSI_BLUE;
};

const isSuccessLogMessage = (message: string): boolean => {
  const normalized = message.toLowerCase();
  return (
    normalized.includes(" is ready") ||
    normalized.includes(" is listening") ||
    normalized.includes(" stopped") ||
    normalized.includes("shutdown complete") ||
    normalized.includes("web is ready")
  );
};

const colorMessage = (useAnsi: boolean, level: LogLevel, message: string): string => {
  if (!useAnsi) {
    return message;
  }

  if (level === "ERROR") {
    return colorize(true, ANSI_RED, message);
  }
  if (level === "WARN") {
    return colorize(true, ANSI_ORANGE, message);
  }
  if (isSuccessLogMessage(message)) {
    return colorize(true, ANSI_GREEN, message);
  }
  return message;
};

const formatError = (cause: unknown): string => {
  if (cause instanceof Error) {
    const stack = cause.stack ?? cause.message;
    return Object.keys(cause).length > 0
      ? `${stack}\n${Inspectable.toStringUnknown(cause)}`
      : stack;
  }
  return Inspectable.toStringUnknown(cause);
};

export const createElectronMainLogger = ({
  configDirScope = "production",
  env = process.env,
  now = () => new Date(),
  stream = process.stderr,
  writer,
}: ElectronMainLoggerInput = {}) =>
  (writer
    ? Effect.succeed(writer)
    : createOpenDucktorDailyLogWriter({
        surface: "electron",
        configDirScope,
        environment: env,
        clock: now,
      })
  ).pipe(
    Effect.map((resolvedWriter): ElectronMainLogger => {
      const log = (
        level: LogLevel,
        message: string,
      ): Effect.Effect<void, OpenDucktorLogPersistenceError> =>
        Effect.gen(function* () {
          const recordedAt = now();
          const useAnsi = logStreamSupportsColor(env, stream);
          const plainTimestamp = formatLogTimestamp(recordedAt);
          const renderedTimestamp = colorize(useAnsi, ANSI_DIM, plainTimestamp);
          const renderedLevel = colorize(useAnsi, colorForLevel(level), level);
          const renderedMessage = colorMessage(useAnsi, level, message);
          stream.write(`${renderedTimestamp}  ${renderedLevel} ${renderedMessage}\n`);
          yield* resolvedWriter.append(recordedAt, `${plainTimestamp}  ${level} ${message}`);
        });

      return {
        error(message, cause) {
          return log("ERROR", cause === undefined ? message : `${message}: ${formatError(cause)}`);
        },
        info(message) {
          return log("INFO", message);
        },
        warn(message) {
          return log("WARN", message);
        },
      };
    }),
  );

export const initializeElectronMainLogger = async <Failure>({
  exitProcess,
  loggerEffect,
  reportFailure,
}: InitializeElectronMainLoggerOptions<Failure>): Promise<ElectronMainLogger> => {
  const exit = await Effect.runPromiseExit(loggerEffect);
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  reportFailure(causeToElectronBoundaryError(exit.cause));
  return exitProcess(1);
};
