import type { AgentSessionUserMessagePart } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

type Part = AgentSessionUserMessagePart;

/** Each saved queue entry keeps its attachments in its own folder. */
export type QueueEntryRef = { workspaceId: string; submissionId: string };

export type QueueAttachments = {
  /** Copies staged attachments into the folder of the entry and returns parts that name the copies. */
  keep(entry: QueueEntryRef, parts: readonly Part[]): Effect.Effect<Part[], HostError>;
  /** Lists the attachments that cannot be read. */
  verify(parts: readonly Part[]): Effect.Effect<{ id: string; name: string }[], HostError>;
  /** Copies the attachments back to the stage folder, which a delivered message keeps using. */
  materialize(parts: Part[]): Effect.Effect<Part[], HostError>;
  /** Deletes the files of the entry that `parts` does not name, and the empty folder. */
  prune(entry: QueueEntryRef, parts: readonly Part[]): Effect.Effect<void, HostError>;
  removeWorkspace(workspaceId: string): Effect.Effect<void, HostError>;
  list(): Effect.Effect<QueueEntryRef[], HostError>;
  /** Deletes the folders and files that no saved entry names. */
  sweep(
    saved: readonly { entry: QueueEntryRef; parts: readonly Part[] }[],
  ): Effect.Effect<void, HostError>;
};
