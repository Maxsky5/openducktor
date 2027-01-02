import { selectedRunnerId } from "../../ports/runner-registry-port";
import {
  textAfterLeadingGoalCommand,
  type AgentChatRef,
  type SideChat,
  visibleMessageText,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { turnMatchesMessage } from "../../domain/agent-session-message-fingerprint";
import { displayTitle } from "../../domain/workspace-sessions/workspace-session-title";
import { generateChatTitle } from "../workspaces/workspace-session-naming";
import type { SideChatCommandDependencies } from "./side-chat-commands";
import { invalidSideChat, sideChatError } from "./side-chat-context";

const missingQuestion = () =>
  invalidSideChat(
    "The first side chat message is unavailable. Reload the session or rename it manually.",
  );

const readQuestion = (deps: SideChatCommandDependencies, child: AgentChatRef) =>
  Effect.gen(function* () {
    const row = yield* deps.store.find(child);
    if (!row?.firstMessageId) return yield* missingQuestion();
    const owner = yield* deps.resolveOwner(child);
    yield* owner.requireWritable;
    const { firstMessageId } = row;
    // The first send can itself hand off an empty side chat to a new runtime.
    const handoff = owner.links.find((link) => link.firstMessageId === firstMessageId);
    const member = handoff?.to ?? owner.links[0]?.from ?? owner.active;
    const target = {
      ...member,
      runnerId: yield* selectedRunnerId,
      workspaceId: child.workspaceId,
      sessionScope: owner.scope,
    };
    const copy = row.copy?.context;
    const inherited =
      copy && "member" in copy
        ? yield* deps.readInheritedHistory(target, {
            firstMessageId,
            prefix: copy.prefix,
            digest: deps.digestPrefix,
          })
        : undefined;
    if (inherited === null) return yield* missingQuestion();
    const history = inherited?.messages ?? (yield* deps.readHistory(target));
    const users = history.filter((message) => message.role === "user" && message.state === "read");
    let message = users.find((item) => item.messageId === (inherited?.messageId ?? firstMessageId));
    if (!message) {
      // A native fork also contains parent messages. A runtime may replace its live ID on replay.
      const turn = (yield* deps.turns.listTurns(target)).find(
        (item) => item.userMessageId === firstMessageId,
      );
      if (turn) message = users.find((item) => turnMatchesMessage(turn, item.text));
    }
    if (!message || message.role !== "user") return yield* missingQuestion();
    const visible = visibleMessageText(
      message.displayParts.length ? message.displayParts : [{ kind: "text", text: message.text }],
    );
    if (!visible) return yield* missingQuestion();
    return textAfterLeadingGoalCommand(visible) ?? visible;
  }).pipe(Effect.mapError(sideChatError));

export const regenerateSideChatTitle = (
  deps: SideChatCommandDependencies,
  chat: SideChat,
  child: AgentChatRef,
) =>
  Effect.gen(function* () {
    const { workspaceId } = child;
    const expectedTitle = chat.kind === "task_session" ? chat.title : displayTitle(chat.record);
    const outcome = yield* generateChatTitle(
      deps.naming,
      {
        workspaceId,
        workingDirectory:
          chat.kind === "task_session" ? null : chat.record.executionTarget.workingDirectory,
      },
      readQuestion(deps, child),
    );
    switch (outcome.status) {
      case "disabled":
        return yield* invalidSideChat(
          "Select a naming model in Settings > Models or Settings > Repositories > Agents before regenerating a name.",
        );
      case "timed_out":
        return yield* invalidSideChat(
          "The naming model timed out. Try again or rename the side chat manually.",
        );
      case "failed":
        return yield* invalidSideChat(
          `Could not regenerate the side chat name. ${outcome.message}`,
        );
      case "generated":
        return yield* deps.store.setTitle({
          workspaceId,
          id: chat.id,
          action: "regenerate",
          expectedTitle,
          title: outcome.answer.title,
        });
    }
  });
