import type { ResolvedTaskCard } from "@openducktor/workflows";
import { createContext, use } from "react";
import type { useTaskSessionGroups } from "@/features/tasks/details/use-task-session-groups";

type SessionTask = Pick<ReturnType<typeof useTaskSessionGroups>, "groups" | "summaries"> & {
  /** The loaded task of a task session, or null. */
  task: ResolvedTaskCard | null;
};

/** The task of the open session and its sessions. The header and the workflow rail share one read. */
export const SessionTaskContext = createContext<SessionTask | null>(null);

export const useSessionTask = (): SessionTask => {
  const value = use(SessionTaskContext);
  if (!value) throw new Error("The header and the workflow rail need a parent session.");
  return value;
};
