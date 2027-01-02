import {
  type Routine,
  type RoutineRun,
  routineRunReasonSchema,
  type RoutineState,
} from "@openducktor/contracts";
import { z } from "zod";

/** The reason as the host saves it. Clients get `blockingSession` of the run instead of the ID. */
export const savedRoutineRunReasonSchema = routineRunReasonSchema.extend({
  /** The session of an earlier run that still works or waits. */
  blockingSessionId: z.string().min(1).optional(),
});
export type SavedRoutineRunReason = z.infer<typeof savedRoutineRunReasonSchema>;

export type SavedRoutine = {
  id: string;
  workspaceId: string;
  /** False while the workspace is closed or its removal runs. Its Routines then do not run. */
  workspaceOpen: boolean;
  settings: Routine["settings"];
  state: RoutineState;
  /** The earliest due time without a result. It is in the past while a run waits. */
  nextRunAt: number | null;
  cleanupFailure: string | null;
};

export type SavedRoutineRun = {
  id: string;
  routineId: string;
  trigger: RoutineRun["trigger"];
  dueAt: number | null;
  createdAt: number;
  result: RoutineRun["result"];
  reason: SavedRoutineRunReason | null;
  /** The session that the claim of the run reserved. It can be missing. */
  sessionId: string | null;
  startedAt: number | null;
  cleanedUpAt: number | null;
  /** The saved session. Null: it does not exist. */
  session: { archived: boolean } | null;
  /** The saved session that `reason` names as the blocking one. Null: it does not exist. */
  blockingSession: { id: string; archived: boolean } | null;
};

export type NewRoutineRun = Omit<
  SavedRoutineRun,
  "routineId" | "createdAt" | "session" | "blockingSession" | "cleanedUpAt"
>;

/** What one write transaction changes. Omitted parts stay. */
export type RoutineChange = {
  routine?: Partial<Pick<SavedRoutine, "settings" | "state" | "nextRunAt" | "cleanupFailure">>;
  /** New runs, oldest due time first. */
  runs?: readonly NewRoutineRun[];
};
