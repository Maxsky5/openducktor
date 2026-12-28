import { MAX_OWNER_TERMINALS } from "@openducktor/contracts";

export const TERMINAL_LIMITS = {
  livePerHost: 32,
  livePerTask: MAX_OWNER_TERMINALS,
  livePerWorkspaceSession: MAX_OWNER_TERMINALS,
  liveUnassociated: 8,
  listSubscriptionsPerClient: 32,
  inputBytes: 64 * 1024,
  columns: 500,
  rows: 300,
  replayBytes: 2 * 1024 * 1024,
  pendingOutputBytes: 512 * 1024,
  resumeOutputBytes: 256 * 1024,
  retainedExited: 64,
  exitedRetentionMs: 24 * 60 * 60 * 1000,
  commandOutputTailLines: 20,
  activityCommandLength: 1024,
} as const;
