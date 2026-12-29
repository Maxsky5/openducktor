import {
  TERMINAL_PROTOCOL_VERSION as version,
  type TerminalActivityMessage,
} from "@openducktor/contracts";

/** The client consumes one snapshot. Each runner publishes an independent snapshot. */
export const createTerminalActivityRelay = (send: (message: TerminalActivityMessage) => void) => {
  const commands = new Map<string, Set<string>>();
  let observing = false;
  let pending: Set<string> | null = null;
  const finish = (runnerId?: string) => {
    if (!pending) return;
    if (runnerId) pending.delete(runnerId);
    if (pending.size) return;
    pending = null;
    send({ version, type: "activity_snapshot_end" });
  };
  return {
    observing: () => observing,
    start(runnerIds: string[]) {
      commands.clear();
      observing = true;
      pending = new Set(runnerIds);
      send({ version, type: "activity_snapshot_start" });
      finish();
    },
    stop() {
      commands.clear();
      observing = false;
      pending = null;
    },
    disconnect(runnerId: string) {
      for (const terminalId of commands.get(runnerId) ?? [])
        send({ version, type: "activity_removed", runnerId, terminalId });
      commands.delete(runnerId);
      finish(runnerId);
    },
    receive(runnerId: string, message: TerminalActivityMessage) {
      if (!observing || message.type === "activity_snapshot_start") return;
      if (message.type === "activity_snapshot_end") return finish(runnerId);
      const records = commands.get(runnerId) ?? new Set<string>();
      if (message.type === "activity_updated") records.add(message.activity.summary.terminalId);
      else records.delete(message.terminalId);
      commands.set(runnerId, records);
      send(message);
    },
  };
};
