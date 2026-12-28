import { describe, expect, test } from "bun:test";
import { AgentRuntimeQueryError, InterruptedTurnResumeError } from "@openducktor/core";
import {
  HostOperationError,
  HostResourceError,
  HostValidationError,
} from "../../effect/host-errors";
import { createSecretRedactor, redactError } from "./secret-redaction";

describe("secret-redaction", () => {
  const secret = "sk-super-secret-value-999";
  const redact = createSecretRedactor({ API_KEY: secret });

  test("redacts the longest secret first when one secret contains another", () => {
    const redactOverlap = createSecretRedactor({ A: "abc", B: "abcdef" });
    expect(redactOverlap("token=abcdef and abc")).toBe("token=[REDACTED] and [REDACTED]");
  });

  test("preserves HostResourceError and scrubs stack, nested cause, and details even when message is clean", () => {
    const inner = new Error(`inner boom ${secret}`);
    const outer = new HostResourceError({
      resource: "agent_runtime",
      operation: "runtime.open",
      message: "Runtime failed to start.",
      cause: inner,
      details: {
        header: `Bearer ${secret}`,
        nested: { tags: ["ok", `token=${secret}`] },
      },
    });
    outer.stack = `HostResourceError: Runtime failed to start.\n    at connect (${secret})`;

    const redacted = redactError(outer, redact);

    expect(redacted).toBeInstanceOf(HostResourceError);
    if (redacted instanceof HostResourceError) {
      expect(redacted.resource).toBe("agent_runtime");
      expect(redacted.operation).toBe("runtime.open");
      expect(redacted.message).toBe("Runtime failed to start.");
      expect(redacted.stack).toContain("[REDACTED]");
      expect(redacted.stack).not.toContain(secret);
      expect(redacted.details).toEqual({
        header: "Bearer [REDACTED]",
        nested: { tags: ["ok", "token=[REDACTED]"] },
      });
      expect(redacted.cause instanceof Error ? redacted.cause.message : "").toBe(
        "inner boom [REDACTED]",
      );
    }
  });

  test("preserves AgentRuntimeQueryError code while scrubbing message, stack, and cause", () => {
    const queryError = new AgentRuntimeQueryError("request_failed", `Query rejected ${secret}`);
    queryError.stack = `AgentRuntimeQueryError: ${secret}`;
    queryError.cause = new Error(`upstream ${secret}`);

    const redacted = redactError(queryError, redact);

    expect(redacted).toBeInstanceOf(AgentRuntimeQueryError);
    if (redacted instanceof AgentRuntimeQueryError) {
      expect(redacted.code).toBe("request_failed");
      expect(redacted.message).toBe("Query rejected [REDACTED]");
      expect(redacted.stack).toContain("[REDACTED]");
      expect(redacted.stack).not.toContain(secret);
      expect(redacted.cause instanceof Error ? redacted.cause.message : "").toBe(
        "upstream [REDACTED]",
      );
    }
  });

  test("preserves HostOperationError, HostValidationError, and InterruptedTurnResumeError with redacted details", () => {
    const opError = new HostOperationError({
      operation: "test.op",
      message: `leak ${secret}`,
      details: { stderr: `Authorization: ${secret}` },
    });
    const redactedOp = redactError(opError, redact);
    expect(redactedOp).toBeInstanceOf(HostOperationError);
    if (redactedOp instanceof HostOperationError) {
      expect(redactedOp.operation).toBe("test.op");
      expect(redactedOp.message).toBe("leak [REDACTED]");
      expect(redactedOp.details).toEqual({ stderr: "Authorization: [REDACTED]" });
    }

    const validationError = new HostValidationError({
      field: "runtimeProfiles",
      message: `invalid ${secret}`,
      details: { hint: `check ${secret}` },
    });
    const redactedValidation = redactError(validationError, redact);
    expect(redactedValidation).toBeInstanceOf(HostValidationError);
    if (redactedValidation instanceof HostValidationError) {
      expect(redactedValidation.field).toBe("runtimeProfiles");
      expect(redactedValidation.message).toBe("invalid [REDACTED]");
      expect(redactedValidation.details).toEqual({ hint: "check [REDACTED]" });
    }

    const resumeError = new InterruptedTurnResumeError({
      reason: "continuation_failed",
      message: "Resume failed",
      nativeOutcome: "refused",
      cause: new Error(`token ${secret}`),
    });
    const redactedResume = redactError(resumeError, redact);
    expect(redactedResume).toBeInstanceOf(InterruptedTurnResumeError);
    if (redactedResume instanceof InterruptedTurnResumeError) {
      expect(redactedResume.reason).toBe("continuation_failed");
      expect(redactedResume.nativeOutcome).toBe("refused");
      expect(
        redactedResume.resumeCause instanceof Error ? redactedResume.resumeCause.message : "",
      ).toBe("token [REDACTED]");
    }
  });
});
