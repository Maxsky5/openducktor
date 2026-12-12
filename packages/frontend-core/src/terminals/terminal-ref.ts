import type { TerminalRef } from "@openducktor/contracts";

/** The key of a terminal in client maps. Terminal IDs are local to their runner. */
export const terminalRefKey = ({ runnerId, terminalId }: TerminalRef): string =>
  JSON.stringify([runnerId, terminalId]);
