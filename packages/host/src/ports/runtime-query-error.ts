import type { RuntimeQueryFailure } from "@openducktor/contracts";
import { Data } from "effect";

export type RuntimeQueryIdentity = Pick<
  RuntimeQueryFailure,
  "runnerId" | "workspaceId" | "runtimeKind" | "workingDirectory" | "externalSessionId"
>;

export class RuntimeQueryError extends Data.TaggedError("RuntimeQueryError")<{
  readonly message: string;
  readonly failure: RuntimeQueryFailure;
  readonly cause?: unknown;
}> {}

export const runtimeQueryError = (
  operation: string,
  input: RuntimeQueryIdentity,
  code: RuntimeQueryFailure["code"],
  detail: string,
  cause?: unknown,
): RuntimeQueryError =>
  new RuntimeQueryError({
    message: detail,
    failure: {
      code,
      operation,
      runnerId: input.runnerId,
      workspaceId: input.workspaceId,
      runtimeKind: input.runtimeKind,
      workingDirectory: input.workingDirectory,
      externalSessionId: input.externalSessionId,
      summary:
        code === "runtime_unavailable" || code === "scope_mismatch"
          ? detail
          : `Could not ${operation}.`,
      detail,
    },
    cause,
  });
