import {
  OpenCode,
  ClientError,
  isSessionNotFoundError,
  type OpenCodeClient,
  type SessionInfo,
} from "@opencode/client";
import {
  openCodeMigrationObservationSchema,
  type RuntimeOperationFailure,
} from "@openducktor/contracts";
import {
  AgentSessionMessageAcceptanceUnknownError,
  AgentSessionMessageRefusedError,
  AgentSessionTurnActiveError,
} from "@openducktor/core";
import { z } from "zod";
import type { OpenCodeRuntimeConnection } from "./types";

/**
 * The target of one OpenCode operation. An operation of a workspace names its runner and
 * workspace. A runtime, executable, or folder operation has no workspace.
 */
export type OperationIdentity = {
  runnerId?: string | undefined;
  workspaceId?: string | undefined;
  workingDirectory?: string | undefined;
  externalSessionId?: string | undefined;
};

/** A runtime operation failure. The runner and workspace are absent outside a workspace. */
export type OpenCodeOperationDetail = Omit<RuntimeOperationFailure, "runnerId" | "workspaceId"> &
  Pick<OperationIdentity, "runnerId" | "workspaceId">;

export class OpenCodeOperationError extends Error {
  readonly detail: OpenCodeOperationDetail;
  /** The structured failure. Only an operation of a workspace has one. */
  readonly failure:
    | { kind: "runtime_operation"; runtimeOperationFailure: RuntimeOperationFailure }
    | undefined;

  constructor(detail: OpenCodeOperationDetail, cause?: unknown) {
    super(`${detail.summary} ${detail.nativeReason ?? ""} ${detail.nextAction}`.trim(), { cause });
    this.name = "OpenCodeOperationError";
    this.detail = detail;
    const { runnerId, workspaceId } = detail;
    this.failure =
      runnerId && workspaceId
        ? {
            kind: "runtime_operation",
            runtimeOperationFailure: { ...detail, runnerId, workspaceId },
          }
        : undefined;
  }
}

export type OpenCodeTextRedactor = (text: string) => string;

const identityRedact: OpenCodeTextRedactor = (text) => text;

const redactMigration = (
  migration: NonNullable<RuntimeOperationFailure["migration"]>,
  redact: OpenCodeTextRedactor,
): NonNullable<RuntimeOperationFailure["migration"]> => {
  if (migration.status === "error") {
    return { status: "error", error: redact(migration.error) };
  }
  if (migration.status === "running") {
    return {
      status: "running",
      progress: {
        ...migration.progress,
        label: redact(migration.progress.label),
      },
    };
  }
  return migration;
};

const redactOperationDetail = (
  detail: OpenCodeOperationDetail,
  redact: OpenCodeTextRedactor,
): OpenCodeOperationDetail => {
  const next: OpenCodeOperationDetail = {
    ...detail,
    summary: redact(detail.summary),
    nextAction: redact(detail.nextAction),
  };
  if (detail.nativeReason !== undefined) {
    next.nativeReason = redact(detail.nativeReason);
  }
  if (detail.migration !== undefined) {
    next.migration = redactMigration(detail.migration, redact);
  }
  return next;
};

const redactOpenCodeError = (cause: unknown, redact: OpenCodeTextRedactor): Error => {
  if (cause instanceof OpenCodeOperationError) {
    return new OpenCodeOperationError(redactOperationDetail(cause.detail, redact));
  }
  if (cause instanceof AgentSessionTurnActiveError) {
    return cause;
  }
  if (cause instanceof AgentSessionMessageRefusedError) {
    return new AgentSessionMessageRefusedError(redactOpenCodeError(cause.cause, redact));
  }
  if (cause instanceof AgentSessionMessageAcceptanceUnknownError) {
    return new AgentSessionMessageAcceptanceUnknownError({
      externalSessionId: cause.externalSessionId,
      messageId: cause.messageId,
      cause: redactOpenCodeError(cause.cause, redact),
    });
  }
  return new Error(redact(cause instanceof Error ? cause.message : String(cause)));
};

export const operationError = (
  identity: OperationIdentity,
  operation: string,
  code: RuntimeOperationFailure["code"],
  reason: string,
  nextAction = "Check the selected OpenCode V2 runtime and retry this action.",
  redact: OpenCodeTextRedactor = identityRedact,
): OpenCodeOperationError =>
  new OpenCodeOperationError({
    runnerId: identity.runnerId,
    workspaceId: identity.workspaceId,
    workingDirectory: identity.workingDirectory,
    externalSessionId: identity.externalSessionId,
    runtimeKind: "opencode",
    operation,
    code,
    summary: redact(
      `OpenCode could not ${operation}${identity.externalSessionId ? ` for conversation '${identity.externalSessionId}'` : ""}.`,
    ),
    nativeReason: redact(reason),
    nextAction: redact(nextAction),
  });

// The SDK accepts readonly request objects. Builders add optional fields before submission.
export type OpenCodeRequestDraft<Input> = { -readonly [Field in keyof Input]: Input[Field] };

export type OpenCodeRequester = {
  readonly client: OpenCodeClient;
  readonly redact: OpenCodeTextRedactor;
  request<A>(identity: OperationIdentity, operation: string, run: () => Promise<A>): Promise<A>;
  operationError(
    identity: OperationIdentity,
    operation: string,
    code: RuntimeOperationFailure["code"],
    reason: string,
    nextAction?: string,
  ): OpenCodeOperationError;
  redactError(cause: unknown): Error;
  readMigration(
    identity: OperationIdentity,
    operation: string,
  ): Promise<z.infer<typeof openCodeMigrationObservationSchema>>;
  verifySession(detail: SessionInfo, identity: OperationIdentity): SessionInfo;
};

export const createOpenCodeRequester = (
  client: OpenCodeClient,
  redact?: OpenCodeTextRedactor,
): OpenCodeRequester => {
  const boundRedact = redact ?? identityRedact;
  const boundOperationError: OpenCodeRequester["operationError"] = (
    identity,
    operation,
    code,
    reason,
    nextAction,
  ) => operationError(identity, operation, code, reason, nextAction, boundRedact);
  const redactError: OpenCodeRequester["redactError"] = (cause) =>
    redactOpenCodeError(cause, boundRedact);
  const request: OpenCodeRequester["request"] = async (identity, operation, run) => {
    try {
      return await run();
    } catch (cause) {
      if (
        cause instanceof OpenCodeOperationError ||
        cause instanceof AgentSessionMessageAcceptanceUnknownError
      ) {
        throw boundRedact === identityRedact ? cause : redactError(cause);
      }
      const code = isSessionNotFoundError(cause)
        ? "session_not_found"
        : cause instanceof z.ZodError ||
            (cause instanceof ClientError && cause.reason === "MalformedResponse")
          ? "invalid_runtime_response"
          : "request_failed";
      const reason =
        cause instanceof Error
          ? cause.message
          : (z.object({ message: z.string() }).safeParse(cause).data?.message ??
            "The native request failed.");
      throw boundOperationError(
        identity,
        operation,
        code,
        reason,
        code === "session_not_found"
          ? "Check native migration and the exact conversation in OpenCode, then retry. The saved link is unchanged."
          : "Check OpenCode's reported error and retry this action. Saved links and input are unchanged.",
      );
    }
  };
  const readMigration: OpenCodeRequester["readMigration"] = async (identity, operation) => {
    const migration = openCodeMigrationObservationSchema.parse(
      await client.experimental.migration.v1.status(),
    );
    if (migration.status !== "completed") {
      const redactedMigration = redactMigration(migration, boundRedact);
      throw new OpenCodeOperationError({
        runnerId: identity.runnerId,
        workspaceId: identity.workspaceId,
        workingDirectory: identity.workingDirectory,
        externalSessionId: identity.externalSessionId,
        runtimeKind: "opencode",
        operation,
        code: "migration_blocked",
        summary: boundRedact(`OpenCode native migration prevents '${operation}'.`),
        migration: redactedMigration,
        nativeReason:
          redactedMigration.status === "error"
            ? redactedMigration.error
            : redactedMigration.status === "running"
              ? `${redactedMigration.progress.label}${redactedMigration.progress.numerator !== undefined ? ` (${redactedMigration.progress.numerator}${redactedMigration.progress.denominator !== undefined ? `/${redactedMigration.progress.denominator}` : ""})` : ""}`
              : "Native V1 migration is required.",
        nextAction:
          redactedMigration.status === "error"
            ? "Resolve the native migration error in OpenCode, then retry this action."
            : "Finish native migration in OpenCode, then retry this action.",
      });
    }
    return migration;
  };
  const verifySession: OpenCodeRequester["verifySession"] = (detail, identity) => {
    const parsed = z
      .object({
        id: z.string().min(1),
        location: z.object({ directory: z.string().min(1) }),
        time: z.object({ created: z.number().finite(), updated: z.number().finite() }),
      })
      .parse(detail);
    if (
      (identity.externalSessionId && parsed.id !== identity.externalSessionId) ||
      (identity.workingDirectory && parsed.location.directory !== identity.workingDirectory)
    )
      throw boundOperationError(
        identity,
        "open the linked conversation",
        "identity_mismatch",
        `The native conversation returned ID '${parsed.id}' in '${parsed.location.directory}'.`,
        "Check the linked conversation and its directory in OpenCode, then retry. The saved association is unchanged.",
      );
    return detail;
  };

  return {
    client,
    redact: boundRedact,
    request,
    operationError: boundOperationError,
    redactError,
    readMigration,
    verifySession,
  };
};

export const createOpenCodeClient = (
  connection: OpenCodeRuntimeConnection,
  signal?: AbortSignal,
): OpenCodeClient => {
  const config = {
    baseUrl: connection.endpoint,
    headers: {
      Authorization: `Basic ${Buffer.from(`${connection.authentication.username}:${connection.authentication.password}`).toString("base64")}`,
    },
  };
  if (!signal) return OpenCode.make(config);
  const fetchWithAbort = Object.assign(
    (resource: Parameters<typeof fetch>[0], init?: RequestInit) =>
      fetch(resource, {
        ...init,
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      }),
    fetch,
  );
  return OpenCode.make({ ...config, fetch: fetchWithAbort });
};

export const assertOpenCodeV2Connection = async (
  connection: OpenCodeRuntimeConnection,
  signal?: AbortSignal,
): Promise<void> => {
  const client = createOpenCodeClient(connection);
  try {
    z.object({ version: z.string().regex(/^2\./), pid: z.number().int().positive() }).parse(
      await client.server.info(signal ? { signal } : undefined),
    );
  } catch {
    throw operationError(
      {},
      "connect to the V2 server",
      "runtime_unavailable",
      "The selected executable did not provide an authenticated OpenCode V2 server.",
      "Install OpenCode V2 or select its executable in runtime settings.",
    );
  }
};
