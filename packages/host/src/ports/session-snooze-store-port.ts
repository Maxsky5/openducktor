import type { AgentChatRef, SessionSnooze, WorkspaceRef } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { TaskStoreError } from "./task-repository-ports";

type Result<A> = Effect.Effect<A, TaskStoreError>;

/** Saves the snoozes of conversations. A task delete, a chat delete, or a workspace removal deletes them. */
export type SessionSnoozeStorePort = {
  /**
   * Saves the snooze and replaces an earlier snooze of the conversation. Fails when the
   * conversation is not in the session list: an archived or unknown chat, or a closed or unknown
   * task whose saved sessions do not start the conversation.
   */
  set(snooze: SessionSnooze): Result<void>;
  /** Deletes the snooze of the conversation and returns it, or null when it had none. */
  remove(chat: AgentChatRef): Result<SessionSnooze | null>;
  list(scope: WorkspaceRef): Result<SessionSnooze[]>;
  /** Reads the snoozes of every workspace, also of closed workspaces. */
  listAll(): Result<SessionSnooze[]>;
  /** Deletes every snooze whose wake time is at or before `now`. */
  removeDue(now: number): Result<void>;
};
