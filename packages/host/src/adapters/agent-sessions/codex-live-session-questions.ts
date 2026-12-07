import type { CodexLiveSessionMutation } from "@openducktor/adapters-codex-app-server";
import {
  type AgentSessionAuthorizedRoot,
  type AgentSessionLiveRef,
  acceptedAgentUserMessageSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  type HostError,
  type HostOperationErrorAggregate,
  HostValidationError,
} from "../../effect/host-errors";
import { parseAdapterOutput as parseCodexLiveSessionOutput } from "../../effect/zod-output";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import type { createCodexControlPolicyBinder } from "./codex-control-policy";
import { refreshAfterAcceptedCodexMessage } from "./codex-live-session-acceptance";
import type { CodexSessionController } from "./codex-live-session-adapter-contract";
import { toLiveSessionRef } from "./live-session-ref";

export const createCodexQuestionControls = ({
  runtimeId,
  controller,
  bindControlPolicy,
  refreshProjection,
  sessionError,
  messageError,
}: {
  runtimeId: string;
  controller: CodexSessionController;
  bindControlPolicy: ReturnType<typeof createCodexControlPolicyBinder>;
  refreshProjection: (
    transcriptEvents?: CodexLiveSessionMutation["transcriptEvents"],
    admittedRoot?: AgentSessionAuthorizedRoot,
  ) => Effect.Effect<void, HostError>;
  sessionError: (
    operation: string,
    externalSessionId: string,
  ) => (cause: unknown) => HostOperationErrorAggregate;
  messageError: (operation: string, input: AgentSessionLiveRef) => (cause: unknown) => HostError;
}): Pick<AgentSessionRuntimeAdapterPort, "replyQuestion"> => ({
  replyQuestion: (input) =>
    input.blocking === false
      ? (input.sessionScope === undefined
          ? Effect.fail(
              new HostValidationError({
                field: "sessionScope",
                message: "A background Codex question reply requires session scope.",
              }),
            )
          : bindControlPolicy(
              { ...input, sessionScope: input.sessionScope, runtimeKind: "codex" as const },
              "reply-background-question",
              input.externalSessionId,
            )
        ).pipe(
          Effect.flatMap((boundInput) =>
            Effect.tryPromise({
              try: () => controller.replyQuestion(boundInput),
              catch: messageError("codex-live-session.reply-background-question", input),
            }),
          ),
          Effect.flatMap((event) =>
            parseCodexLiveSessionOutput(
              acceptedAgentUserMessageSchema,
              event,
              "codex-live-session.normalize-background-question-reply",
            ),
          ),
          Effect.flatMap((event) =>
            refreshAfterAcceptedCodexMessage(
              event,
              toLiveSessionRef(input),
              refreshProjection,
            ).pipe(Effect.asVoid),
          ),
        )
      : Effect.tryPromise({
          try: () =>
            controller.replyLiveQuestion({
              runtimeId,
              externalSessionId: input.externalSessionId,
              requestId: input.requestId,
              answers: input.answers,
            }),
          catch: sessionError("codex-live-session.reply-question", input.externalSessionId),
        }).pipe(
          Effect.flatMap((event) =>
            refreshProjection([{ ...event, sessionRef: toLiveSessionRef(input) }]),
          ),
        ),
});
