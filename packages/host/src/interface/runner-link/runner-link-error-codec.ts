import type { HostErrorResponse } from "@openducktor/contracts";
import { runnerLinkErrorSchema } from "@openducktor/contracts/runner-link";
import { readWire } from "@openducktor/contracts/wire-reader";
import { z, type JSONType } from "zod";
import {
  HostDependencyError,
  HostInvariantError,
  HostOperationError,
  HostPathAccessError,
  HostPathNotFoundError,
  HostResourceError,
  HostValidationError,
  errorMessage,
  runnerOperationError,
  SettingsFileError,
} from "../../effect/host-errors";
import { TaskAssetError } from "../../effect/task-asset-error";
import { LocalImageUnavailableError } from "../../application/attachments/local-image-reader";
import {
  WorktreeActionExitError,
  WorktreeActionStartError,
  WorktreeActionTerminalClosedError,
  WorktreeActionTerminalFailedError,
  WorktreeActionTimeoutError,
  WorktreeKeptForRunningActionsError,
} from "../../application/actions/worktree-action-runner";
import { RepoActionHasNoCommandError } from "../../application/actions/repo-action-command";
import { TerminalServiceError } from "../../application/terminals/terminal-service-error";
import {
  AgentSessionAcceptanceUnknownError,
  AgentSessionBusyError,
  AgentSessionCommandAcceptedError,
  AgentSessionMessageAcceptedError,
  AgentSessionMessageRejectedError,
} from "../../ports/agent-session-send-error";
import { AgentSessionResumeError } from "../../ports/agent-session-resume-error";
import { FilesystemFileOperationError } from "../../ports/filesystem-port";
import {
  RepositoryFileConflictError,
  RepositoryFileError,
} from "../../ports/repository-files-port";
import { RuntimeQueryError } from "../../ports/runtime-query-error";
import { BrowserServiceError } from "../../application/browser/browser-service-error";
import { SessionOperationError } from "../../ports/session-operation-error";
import { hostErrorResponse } from "../router/host-invoke-failure";

/**
 * The typed errors that keep their class across the runner link, by class name. The calling end
 * rebuilds an error from the prototype of its class and its JSON fields, so no constructor runs.
 * A subclass that is not in the list arrives as the class of its tag. An error of another tag
 * arrives as `RunnerOperationError`, which a port wraps in a `HostOperationError`.
 */
const LINK_ERROR_CLASS_BY_NAME = {
  HostValidationError,
  LocalImageUnavailableError,
  HostDependencyError,
  HostOperationError,
  HostResourceError,
  HostPathAccessError,
  HostPathNotFoundError,
  HostInvariantError,
  SettingsFileError,
  TaskAssetError,
  FilesystemFileOperationError,
  RepositoryFileError,
  RepositoryFileConflictError,
  RuntimeQueryError,
  BrowserServiceError,
  TerminalServiceError,
  RepoActionHasNoCommandError,
  WorktreeActionExitError,
  WorktreeActionStartError,
  WorktreeActionTimeoutError,
  WorktreeActionTerminalClosedError,
  WorktreeActionTerminalFailedError,
  WorktreeKeptForRunningActionsError,
  // The subclasses of `HostOperationError` that the server matches by class.
  AgentSessionMessageAcceptedError,
  AgentSessionCommandAcceptedError,
  AgentSessionMessageRejectedError,
  AgentSessionBusyError,
  AgentSessionAcceptanceUnknownError,
  AgentSessionResumeError,
  SessionOperationError,
};

/** A typed error class that keeps its fields across the runner link. */
export type LinkErrorClass =
  (typeof LINK_ERROR_CLASS_BY_NAME)[keyof typeof LINK_ERROR_CLASS_BY_NAME];

const LINK_ERROR_CLASSES = new Map<string, abstract new (...args: never[]) => Error>(
  Object.entries(LINK_ERROR_CLASS_BY_NAME),
);

const taggedErrorSchema = z.object({ _tag: z.string().min(1) });
const nodeErrorCodeSchema = z.object({ code: z.string() });
const typedFieldsSchema = z.looseObject({ message: z.string(), cause: z.json().optional() });
const causeChainSchema = z.object({
  message: z.string(),
  code: z.string().optional(),
  cause: z.json().optional(),
});

/** The JSON form of a field, or nothing when the field does not cross the link. */
const jsonFieldOf = ([key, value]: [string, unknown]): [string, JSONType][] => {
  if (key === "_tag" || key === "cause" || key === "stack" || value === undefined) return [];
  try {
    const text = JSON.stringify(value);
    return text === undefined ? [] : [[key, JSON.parse(text)]];
  } catch {
    return [];
  }
};

/**
 * The JSON form of a cause: a typed error of the list, a list of causes, or the message and the
 * Node error code of an error and of its causes. Code of the calling end reads these codes, for
 * example `ENOENT` with `hasNestedNodeErrorCode`.
 */
const encodeCause = (cause: unknown, seen: Set<unknown>): JSONType | undefined => {
  if (cause === undefined || cause === null || seen.has(cause)) return undefined;
  if (Array.isArray(cause)) return cause.map((item) => encodeCause(item, seen) ?? null);
  const typed = encodeTyped(cause, seen);
  if (typed !== null) return typed;
  seen.add(cause);
  const code = nodeErrorCodeSchema.safeParse(cause);
  const next = cause instanceof Error ? encodeCause(cause.cause, seen) : undefined;
  return Object.fromEntries([
    ["message", errorMessage(cause)],
    ...(code.success ? [["code", code.data.code]] : []),
    ...(next === undefined ? [] : [["cause", next]]),
  ]);
};

/** The JSON form of a typed error of the list, or null for another error. */
const encodeTyped = (cause: unknown, seen: Set<unknown>) => {
  if (!(cause instanceof Error)) return null;
  const tagged = taggedErrorSchema.safeParse(cause);
  if (!tagged.success || !LINK_ERROR_CLASSES.has(tagged.data._tag)) return null;
  seen.add(cause);
  const hostErrorTag = tagged.data._tag;
  const nested = encodeCause(cause.cause, seen);
  const hostErrorFields: Record<string, JSONType> = Object.fromEntries([
    ["message", cause.message],
    ...(nested === undefined ? [] : [["cause", nested]]),
    ...Object.entries(cause).flatMap(jsonFieldOf),
  ]);
  // A subclass that shares its tag with its base class crosses with its own class name.
  const hostErrorClass = [...LINK_ERROR_CLASSES].find(
    ([, ErrorClass]) => ErrorClass.prototype === Object.getPrototypeOf(cause),
  )?.[0];
  return hostErrorClass === undefined || hostErrorClass === hostErrorTag
    ? { hostErrorTag, hostErrorFields }
    : { hostErrorTag, hostErrorClass, hostErrorFields };
};

/** A cause that the calling end rebuilt: an error, a list of causes, or none. */
type DecodedCause = Error | DecodedCause[] | undefined;

const decodeCause = (value: JSONType): DecodedCause => {
  if (Array.isArray(value)) return value.map(decodeCause);
  const typed = decodeTyped(value);
  if (typed !== null) return typed;
  const chain = causeChainSchema.safeParse(value);
  if (!chain.success) return undefined;
  const { message, code, cause } = chain.data;
  const error = new Error(message, cause === undefined ? undefined : { cause: decodeCause(cause) });
  return code === undefined ? error : Object.assign(error, { code });
};

const decodeTyped = (value: JSONType): Error | null => {
  const typed = readWire(runnerLinkErrorSchema, value);
  if (typed.status !== "read") return null;
  const { hostErrorTag, hostErrorClass, hostErrorFields } = typed.data;
  // A class that this build does not know arrives as the class of its tag.
  const ErrorClass =
    LINK_ERROR_CLASSES.get(hostErrorClass ?? hostErrorTag) ?? LINK_ERROR_CLASSES.get(hostErrorTag);
  const read = typedFieldsSchema.safeParse(hostErrorFields);
  if (ErrorClass === undefined || !read.success) return null;
  const { message, cause, ...fields } = read.data;
  // The `Error` constructor makes the error with the prototype of the class and a stack.
  const error: Error = Reflect.construct(
    Error,
    [message, cause === undefined ? undefined : { cause: decodeCause(cause) }],
    ErrorClass,
  );
  return Object.assign(error, { _tag: hostErrorTag, ...fields });
};

/** The error response of a failed operation, with the fields that rebuild its typed error. */
export const encodeRunnerLinkError = (cause: unknown): HostErrorResponse =>
  Object.assign({}, hostErrorResponse(cause), encodeTyped(cause, new Set()));

/** Relayed commands keep the client response unless the host needs the type for logging. */
export const encodeRunnerCommandError = (cause: unknown): HostErrorResponse =>
  cause instanceof LocalImageUnavailableError
    ? encodeRunnerLinkError(cause)
    : hostErrorResponse(cause);

/**
 * The error of a failed `operation` of the other end, from its error response: the typed error
 * when this build knows its class, else `RunnerOperationError` with the response unchanged.
 */
export const decodeRunnerLinkError = (operation: string, response: HostErrorResponse): Error =>
  decodeTyped(response) ?? runnerOperationError(operation, response);
