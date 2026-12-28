import type {
  AgentSessionHistoryMessage,
  AcceptedAgentUserMessage,
  AgentMessageTarget,
  AgentSessionLiveRef,
  AgentSessionUserMessagePart,
} from "@openducktor/contracts";
import { agentSessionRefKey, agentSessionRefsEqual } from "@openducktor/core";
import { Effect, Equal } from "effect";
import { turnMatchesMessage } from "../../domain/agent-session-message-fingerprint";
import type { HostError } from "../../effect/host-errors";
import { afterFactCommit } from "./session-fact-commit";
import type { SideChatCopy, SideChatRow } from "../../ports/side-chat-store-port";
import type { AcceptanceFact } from "./agent-session-turn-recorder";
import type { SideChatCommandDependencies } from "./side-chat-commands";
import {
  type createSideChatContext,
  invalidSideChat,
  nativeMember,
  sideChatError,
} from "./side-chat-context";
import {
  readAntigravityHandoffFrame,
  readFramedHandoffReceipt,
  readInheritedItems,
  readOriginalHandoffText,
} from "./runtime-handoff-history";

type Dependencies = Pick<
  SideChatCommandDependencies,
  "store" | "admission" | "digestPrefix" | "resolveOwner" | "delivery" | "readVerificationHistory"
>;
type Context = ReturnType<typeof createSideChatContext>;
type Name = (
  row: SideChatRow,
  ref: AgentSessionLiveRef,
  parts: readonly AgentSessionUserMessagePart[],
) => Effect.Effect<void, HostError>;
const missing = (id: string) =>
  invalidSideChat(
    `Cannot verify the first question of side chat ${id}. Restore its native history on the original runner and reconnect.`,
  );

/** Match the exact framed bytes to an ordered subset of the frozen source, including truncated copies. */
const verifyCopy = (
  deps: Dependencies,
  context: Context,
  row: SideChatRow,
  target: AgentMessageTarget,
  submissionId: string | undefined,
  history: Effect.Success<ReturnType<Dependencies["readVerificationHistory"]>>,
  messageId: string,
  text: string,
) =>
  Effect.gen(function* () {
    if (!row.copy || !submissionId) return yield* missing(row.id);
    const admission =
      target.runtimeKind === "antigravity"
        ? readAntigravityHandoffFrame(text)?.admissionId
        : messageId;
    if (
      !admission ||
      !deps.admission.matches(target.runtimeKind, JSON.stringify([row.id, submissionId]), admission)
    )
      return yield* missing(row.id);
    const receipt = readFramedHandoffReceipt(text, deps.digestPrefix);
    if (!receipt) return yield* missing(row.id);
    const question = readOriginalHandoffText(text, receipt, deps.digestPrefix);
    const copied = yield* Effect.try({
      try: () => readInheritedItems(history, messageId, receipt, deps.digestPrefix),
      catch: () => missing(row.id),
    });
    const { inherited } = yield* context.inherit(row, [target]);
    if (question === null || !inherited || !copied?.items.length) return yield* missing(row.id);
    let next = 0;
    for (const item of copied.items) {
      while (next < inherited.items.length) {
        const source = inherited.items[next];
        if (source?.author === item.author && source.text === item.text) break;
        next++;
      }
      if (next === inherited.items.length) return yield* missing(row.id);
      next++;
    }
    const copy: SideChatCopy = {
      partialHistory: inherited.partialHistory || copied.items.length !== inherited.items.length,
      context: { member: nativeMember(target), prefix: receipt },
    };
    return { copy, question };
  });

/** Read any missing native evidence before the cursor transaction. The returned write rechecks ownership. */
export const prepareSideChatAcceptance = (
  deps: Dependencies,
  context: Context,
  name: Name,
  fact: AcceptanceFact,
  live?: AcceptedAgentUserMessage,
) =>
  Effect.gen(function* () {
    const { ref, userMessageId } = fact;
    const row = yield* deps.store.findBySession(ref);
    if (!row || row.firstMessageId) return Effect.void;
    const key = agentSessionRefKey(ref);
    const pending = context.pending.get(key);
    const match = deps.delivery.matchingSubmission(ref, {
      messageId: userMessageId,
      submissionId: fact.submissionId,
    });
    const submissionId = fact.submissionId ?? match?.submissionId;
    const staged =
      pending &&
      ((submissionId && submissionId === pending.request.submissionId) ||
        pending.transfer?.admissionId === userMessageId)
        ? pending
        : undefined;
    let copy = staged?.transfer?.copy;
    let parts = staged?.request.parts;
    if (!parts) {
      const owner = yield* deps.resolveOwner(row.child);
      const target = { ...ref, ...owner.active, sessionScope: owner.scope };
      if (!agentSessionRefsEqual(target, ref) || owner.record?.runnerId !== ref.runnerId)
        return yield* missing(row.id);
      const history: AgentSessionHistoryMessage[] = live
        ? [
            {
              role: "user",
              messageId: live.messageId,
              text: live.message,
              state: live.state,
              timestamp: live.timestamp,
              displayParts: live.parts,
              parts: [],
            },
          ]
        : yield* deps.readVerificationHistory(target, owner.active.runtimeProfileId);
      const message = history.find(
        (item) =>
          item.role === "user" && item.state !== "pending" && item.messageId === userMessageId,
      );
      if (!message) return yield* missing(row.id);
      let question = message.text;
      if (row.copy) {
        const verified = yield* verifyCopy(
          deps,
          context,
          row,
          target,
          submissionId,
          history,
          userMessageId,
          message.text,
        );
        copy = verified.copy;
        question = verified.question;
      } else if (!submissionId) {
        const parent = yield* deps.resolveOwner(row.parent);
        const inherited = yield* context.readSegments(row.parent, parent);
        if (
          inherited.some((segment) =>
            segment.messages.some(
              (item) => item.role === "user" && item.messageId === userMessageId,
            ),
          )
        )
          return Effect.void;
      }
      if (!turnMatchesMessage(fact, message.text) && !turnMatchesMessage(fact, question))
        return yield* missing(row.id);
      parts = match?.parts ?? [{ kind: "text" as const, text: question }];
    }
    const question = parts;
    return Effect.gen(function* () {
      const current = yield* deps.store.findBySession(ref);
      if (current?.id !== row.id) return yield* missing(row.id);
      if (current.firstMessageId) return;
      if (!Equal.equals(row.copy, current.copy)) return yield* missing(row.id);
      if (
        yield* deps.store.accept({
          workspaceId: ref.workspaceId,
          id: row.id,
          firstMessageId: userMessageId,
          copy,
        })
      ) {
        yield* name(row, ref, question);
        yield* afterFactCommit(
          Effect.sync(() => {
            context.pending.delete(key);
          }),
        );
      }
    }).pipe(Effect.mapError(sideChatError));
  }).pipe(Effect.mapError(sideChatError));
