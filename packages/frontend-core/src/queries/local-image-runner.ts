import type { RunnerId } from "@openducktor/contracts";
import { createContext, useContext } from "react";
import { runnerBlockReason } from "../connection/runner-selection";
import { useRunners } from "./runners";

/** The session, task or file that owns the local image paths in this Markdown. */
export const LocalImageRunnerContext = createContext<RunnerId | null>(null);

export function useLocalImageRunner(sessionRunnerId?: RunnerId | null) {
  const ownerRunnerId = useContext(LocalImageRunnerContext);
  const runnerId = sessionRunnerId ?? ownerRunnerId;
  const runners = useRunners();
  if (!runnerId)
    return { runnerId: null, reason: "Image unavailable. The runner for this file is unknown." };
  if (runners.isPending) return { runnerId: null, reason: null };
  const reason = runners.error?.message ?? runnerBlockReason(runners.data, runnerId);
  return { runnerId: reason === null ? runnerId : null, reason };
}
