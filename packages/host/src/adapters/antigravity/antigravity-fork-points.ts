import type { CursorAnchor, CursorUpdate } from "@agentclientprotocol/sdk/unstable";
import { z } from "zod";
import {
  toTranscriptEvents,
  type AntigravityLivePublisher,
  type AntigravityLiveChange,
} from "./antigravity-live-change";
import type { AgentSessionLiveRef } from "@openducktor/contracts";
import type {
  AgentEvent,
  AgentModelSelection,
  AgentSessionHistoryMessage,
} from "@openducktor/core";

const entityId = z.string();

type ReplyUpdate = Extract<AgentEvent, { type: "assistant_message" }>;
type Reply = Extract<AgentSessionHistoryMessage, { role: "assistant" }>;

type NativeRow = {
  readonly index: number;
  readonly first: string | null;
  last: string | null;
};

/** ACP cursor IDs stay private to the connection. Public targets name projected final replies. */
export class AntigravityForkPoints {
  private readonly rowsByEntity = new Map<string, NativeRow>();
  private currentRow?: NativeRow;
  private readonly cursors = new Map<string, { anchor: CursorAnchor; fork: boolean }>();
  private readonly replies = new Map<string, Reply>();
  private readonly cuts = new Map<string, string>();

  constructor(
    private readonly history: AgentSessionHistoryMessage[],
    private readonly sessionId: string,
    private readonly supported: boolean,
  ) {}

  entity(type: string, id: string | null | undefined, index: number): void {
    if (!this.supported) return;
    // A row can merge several ACP messages. An unnamed chunk also moves the end of the row.
    const key = id ? `${type}:${id}` : null;
    if (this.currentRow?.index === index) this.currentRow.last = key;
    else this.currentRow = { index, first: key, last: key };
    if (key) this.rowsByEntity.set(key, this.currentRow);
  }

  update({ cursorId, anchor, capabilities }: CursorUpdate): void {
    const previous = this.cursors.get(cursorId);
    const fixed = previous?.anchor ?? anchor;
    if (!this.supported || !fixed) return;
    this.cursors.set(cursorId, {
      anchor: fixed,
      fork: capabilities === undefined ? previous?.fork === true : Boolean(capabilities?.fork),
    });
  }

  complete(
    final: { messageId: string } | null,
    completion?: {
      readonly timestamp: string;
      readonly model: AgentModelSelection | undefined;
      /** The start of the turn. A steer adds a user message, so history cannot count from it. */
      readonly startedAt: string | undefined;
    },
  ): void {
    if (!final) return;
    const message = this.history.findLast((entry) => entry.messageId === final.messageId);
    if (message?.role !== "assistant" || message.parts.some((part) => part.kind === "step")) return;
    if (completion) {
      message.timestamp = completion.timestamp;
      if (completion.model) message.model = completion.model;
      if (completion.startedAt) {
        message.durationMs = Date.parse(completion.timestamp) - Date.parse(completion.startedAt);
      }
    }
    if (this.supported) this.replies.set(message.messageId, message);
    message.parts.push({
      kind: "step",
      messageId: final.messageId,
      partId: `${final.messageId}:finish`,
      phase: "finish",
      reason: "stop",
    });
  }

  /** Re-evaluate only on a turn boundary, cursor change, or change in running state. */
  refresh(running: boolean): ReplyUpdate[] {
    if (!this.supported) return [];
    this.cuts.clear();
    for (const [id, { anchor, fork }] of this.cursors) {
      if (!fork || (anchor.position !== "after" && anchor.position !== "before")) continue;
      const entity =
        anchor.type === "tool_call"
          ? anchor.toolCallId
          : "messageId" in anchor
            ? anchor.messageId
            : undefined;
      const key = entityId.safeParse(entity);
      if (!key.success) continue;
      const entityKey = `${anchor.type}:${key.data}`;
      const row = this.rowsByEntity.get(entityKey);
      const after = anchor.position === "after";
      if (!row || entityKey !== (after ? row.last : row.first)) continue;
      const entry = this.history[after ? row.index : row.index - 1];
      if (entry) this.cuts.set(entry.messageId, id);
    }
    const updates: ReplyUpdate[] = [];
    for (const [messageId, reply] of this.replies) {
      const allowed = this.cuts.has(messageId) || (!running && this.history.at(-1) === reply);
      if (allowed === Boolean(reply.forkPoint)) continue;
      if (allowed) reply.forkPoint = { messageId };
      else delete reply.forkPoint;
      updates.push({
        type: "assistant_message",
        externalSessionId: this.sessionId,
        timestamp: reply.timestamp,
        messageId,
        message: reply.text,
        ...(reply.model && { model: reply.model }),
        ...(reply.durationMs !== undefined && { durationMs: reply.durationMs }),
        ...(reply.forkPoint && { forkPoint: reply.forkPoint }),
      });
    }
    return updates;
  }

  private running = false;

  /** Refresh old replies as baseline events so they do not count as new work. */
  async publish(
    publisher: AntigravityLivePublisher,
    ref: AgentSessionLiveRef,
    running: boolean,
    change: AntigravityLiveChange,
  ): Promise<void> {
    const { events } = change;
    if (
      !this.supported ||
      (running === this.running &&
        events.length &&
        !events.some(
          (event) => event.type === "assistant_message" || event.type === "user_message",
        ))
    )
      return publisher(change);
    this.running = running;
    const refreshed = this.refresh(running).filter((event) => {
      const final = events.find(
        (item) => item.type === "assistant_message" && item.messageId === event.messageId,
      );
      if (final?.type !== "assistant_message") return true;
      if (event.forkPoint) final.forkPoint = event.forkPoint;
      return false;
    });
    if (!refreshed.length) return publisher(change);
    await Promise.all([
      publisher({
        snapshots: [],
        removedRefs: [],
        provenance: "baseline",
        events: toTranscriptEvents(ref, refreshed),
      }),
      publisher(change),
    ]);
  }

  hasCursor(messageId: string): boolean {
    return this.cuts.has(messageId);
  }

  resolveTurnEnd(messageId: string): string {
    const cursor = this.cuts.get(messageId);
    if (!cursor)
      throw new Error("Antigravity can no longer fork at this turn. Start the side chat again.");
    return cursor;
  }

  resolve(messageId: string | undefined, running: boolean): string | undefined {
    if (messageId) {
      if (this.replies.has(messageId)) {
        if (!running && this.history.at(-1)?.messageId === messageId) return undefined;
        const cursor = this.cuts.get(messageId);
        if (cursor) return cursor;
      }
      throw new Error(
        "Antigravity cannot fork at this reply. Select an available completed reply.",
      );
    }
    if (running)
      throw new Error("Wait for the Antigravity turn to finish before forking the session.");
    return undefined;
  }
}
