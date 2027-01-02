import type { MachineAlert, RunnerSummary } from "@openducktor/contracts";
import { machineAlertKey, machineAlertSummary } from "@openducktor/core";
import {
  AMBIENT_RESOURCES_REFRESH_MS,
  useLastRunnerAlerts,
  useRunnerResources,
} from "@openducktor/frontend-core/queries/runner-resources";
import { useEffect, useState } from "react";

/** The slow read of a covered machine for the alert mark. A visible row reads more often. */
export function AmbientResourceRead({ runnerId }: { runnerId: string }): null {
  useRunnerResources(runnerId, AMBIENT_RESOURCES_REFRESH_MS);
  return null;
}

/** The running problems of one machine that the user saw, with the start time of each episode. */
export type SeenProblems = ReadonlyMap<string, number | null>;

const NOTHING_SEEN: SeenProblems = new Map();

/**
 * The seen problems after a good read. The open view shows every problem. A problem that ended
 * leaves, so the next one is new.
 */
export const nextSeenProblems = (
  seen: SeenProblems,
  alerts: readonly MachineAlert[],
  viewOpen: boolean,
): SeenProblems => {
  const next = new Map<string, number | null>();
  for (const alert of alerts) {
    const key = machineAlertKey(alert);
    const startedAtMs = viewOpen ? alert.startedAtMs : seen.get(key);
    if (startedAtMs !== undefined) next.set(key, startedAtMs);
  }
  return next;
};

/**
 * An alert without a start time is the seen one: the runner restarted while the problem ran.
 * Another start time is a new problem.
 */
export const isSeenProblem = (seen: SeenProblems, alert: MachineAlert): boolean => {
  const startedAtMs = seen.get(machineAlertKey(alert));
  return (
    startedAtMs !== undefined && (alert.startedAtMs === null || alert.startedAtMs === startedAtMs)
  );
};

/**
 * The problems of these machines that the user did not see in the view, one sentence for each. It
 * keeps what the user saw in memory. A machine that is offline has no alerts here, so its seen
 * problems stay.
 */
export function useUnseenProblems(runners: readonly RunnerSummary[], viewOpen: boolean): string[] {
  const [seen, setSeen] = useState<ReadonlyMap<string, SeenProblems>>(new Map());
  const alerts = useLastRunnerAlerts(runners);
  useEffect(() => {
    setSeen((current) => {
      const next = new Map(current);
      for (const [runnerId, running] of alerts)
        next.set(
          runnerId,
          nextSeenProblems(current.get(runnerId) ?? NOTHING_SEEN, running, viewOpen),
        );
      return next;
    });
  }, [alerts, viewOpen]);
  if (viewOpen) return [];
  return runners.flatMap(({ runnerId, displayName }) =>
    (alerts.get(runnerId) ?? [])
      .filter((alert) => !isSeenProblem(seen.get(runnerId) ?? NOTHING_SEEN, alert))
      .map((alert) => machineAlertSummary(alert, displayName)),
  );
}
