import { describe, expect, test } from "bun:test";
import {
  AgentSessionMessageAcceptanceUnknownError,
  AgentSessionMessageRefusedError,
  AgentSessionTurnActiveError,
} from "@openducktor/core";
import { OpenCodeOperationError, createOpenCodeRequester, operationError } from "./opencode-client";
import { nativeClient, ref, session } from "./opencode-v2.test-support";

const secret = "opencode-requester-secret-99";
const redact = (text: string) => text.replaceAll(secret, "[REDACTED]");

describe("createOpenCodeRequester", () => {
  test("redacts secrets in operationError fields and message", () => {
    const client = nativeClient(() => new Response(null, { status: 204 }));
    const requester = createOpenCodeRequester(client, redact);

    const error = requester.operationError(
      {
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        workingDirectory: "/repo",
        externalSessionId: `ses_${secret}`,
      },
      `read ${secret}`,
      "request_failed",
      `Bearer ${secret} rejected`,
      `Replace ${secret} in profile settings.`,
    );

    expect(error).toBeInstanceOf(OpenCodeOperationError);
    expect(error.message).not.toContain(secret);
    expect(error.failure.runtimeOperationFailure).toMatchObject({
      code: "request_failed",
      summary: "OpenCode could not read [REDACTED] for conversation 'ses_[REDACTED]'.",
      nativeReason: "Bearer [REDACTED] rejected",
      nextAction: "Replace [REDACTED] in profile settings.",
    });
  });

  test("redacts secrets from verifySession identity mismatches", () => {
    const client = nativeClient(() => new Response(null, { status: 204 }));
    const requester = createOpenCodeRequester(client, redact);

    let thrown: unknown;
    try {
      requester.verifySession(
        session({ id: `ses_other_${secret}`, location: { directory: `/tmp/${secret}` } }),
        ref,
      );
    } catch (cause) {
      thrown = cause;
    }

    expect(thrown).toBeInstanceOf(OpenCodeOperationError);
    if (thrown instanceof OpenCodeOperationError) {
      expect(thrown.message).toContain("[REDACTED]");
      expect(thrown.message).not.toContain(secret);
      expect(thrown.failure.runtimeOperationFailure).toMatchObject({
        code: "identity_mismatch",
        operation: "open the linked conversation",
        nativeReason:
          "The native conversation returned ID 'ses_other_[REDACTED]' in '/tmp/[REDACTED]'.",
      });
    }
  });

  test("redacts native failures and nested errors caught by request", async () => {
    const client = nativeClient(() => {
      throw new Error(`Auth failed for ${secret}`);
    });
    const requester = createOpenCodeRequester(client, redact);

    const transportFailure = await requester
      .request(ref, "read conversation", () =>
        client.session.get({ sessionID: ref.externalSessionId }),
      )
      .then(
        () => null,
        (cause: unknown) => cause,
      );
    expect(transportFailure).toBeInstanceOf(OpenCodeOperationError);
    if (transportFailure instanceof OpenCodeOperationError) {
      expect(transportFailure.message).toContain("[REDACTED]");
      expect(transportFailure.message).not.toContain(secret);
    }

    const unredactedHelperFailure = await requester
      .request(ref, "install policy", async () => {
        throw operationError(ref, "install policy", "policy_failed", `Policy leaked ${secret}`);
      })
      .then(
        () => null,
        (cause: unknown) => cause,
      );
    expect(unredactedHelperFailure).toBeInstanceOf(OpenCodeOperationError);
    if (unredactedHelperFailure instanceof OpenCodeOperationError) {
      expect(unredactedHelperFailure.failure.runtimeOperationFailure.nativeReason).toBe(
        "Policy leaked [REDACTED]",
      );
      expect(unredactedHelperFailure.message).not.toContain(secret);
    }

    const unknownAcceptanceFailure = await requester
      .request(ref, "send input", async () => {
        throw new AgentSessionMessageAcceptanceUnknownError({
          externalSessionId: ref.externalSessionId,
          messageId: "msg_1",
          cause: new Error(`Stream dropped with ${secret}`),
        });
      })
      .then(
        () => null,
        (cause: unknown) => cause,
      );
    expect(unknownAcceptanceFailure).toBeInstanceOf(AgentSessionMessageAcceptanceUnknownError);
    if (
      unknownAcceptanceFailure instanceof AgentSessionMessageAcceptanceUnknownError &&
      unknownAcceptanceFailure.cause instanceof Error
    ) {
      expect(unknownAcceptanceFailure.cause.message).toBe("Stream dropped with [REDACTED]");
    }
  });

  test("redacts secrets in readMigration running and error states", async () => {
    const runningClient = nativeClient(() =>
      Response.json({
        status: "running",
        progress: { label: `Migrating ${secret}`, numerator: 1, denominator: 2 },
      }),
    );
    const runningRequester = createOpenCodeRequester(runningClient, redact);

    const runningFailure = await runningRequester.readMigration(ref, "start the conversation").then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(runningFailure).toBeInstanceOf(OpenCodeOperationError);
    if (runningFailure instanceof OpenCodeOperationError) {
      expect(runningFailure.failure.runtimeOperationFailure).toMatchObject({
        code: "migration_blocked",
        nativeReason: "Migrating [REDACTED] (1/2)",
        migration: {
          status: "running",
          progress: { label: "Migrating [REDACTED]", numerator: 1, denominator: 2 },
        },
      });
      expect(runningFailure.message).not.toContain(secret);
    }
  });

  test("redacts wrapped errors in redactError while preserving active-turn errors", () => {
    const client = nativeClient(() => new Response(null, { status: 204 }));
    const requester = createOpenCodeRequester(client, redact);

    const refused = requester.redactError(
      new AgentSessionMessageRefusedError(new Error(`Refused ${secret}`)),
    );
    expect(refused).toBeInstanceOf(AgentSessionMessageRefusedError);
    expect(refused.cause).toBeInstanceOf(Error);
    if (refused.cause instanceof Error) {
      expect(refused.cause.message).toBe("Refused [REDACTED]");
    }

    const active = new AgentSessionTurnActiveError(ref.externalSessionId);
    expect(requester.redactError(active)).toBe(active);
  });

  test("keeps bound redactors isolated per requester even for the same client", () => {
    const client = nativeClient(() => new Response(null, { status: 204 }));
    const redactedRequester = createOpenCodeRequester(client, redact);
    const plainRequester = createOpenCodeRequester(client);

    const redactedError = redactedRequester.operationError(
      ref,
      "read status",
      "request_failed",
      `Secret ${secret}`,
    );
    const plainError = plainRequester.operationError(
      ref,
      "read status",
      "request_failed",
      `Secret ${secret}`,
    );

    expect(redactedError.failure.runtimeOperationFailure.nativeReason).toBe("Secret [REDACTED]");
    expect(plainError.failure.runtimeOperationFailure.nativeReason).toBe(`Secret ${secret}`);
  });
});
