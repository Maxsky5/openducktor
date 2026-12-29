import { Effect } from "effect";
import type { QueueAttachments } from "../../../ports/queue-attachment-port";
import type { RunnerPort } from "../../../ports/runner-port";
import {
  createRemoteLocalAttachments,
  type RemoteLocalAttachments,
} from "./remote-local-attachments";
import { createRemoteTerminalPort, type RemoteTerminalPort } from "./remote-terminal-port";
import { runnerCaller } from "../link-caller";

/** The terminals and the local attachments of the runner for the server. */
export type ServerWorkspaceToolLink = {
  readonly terminals: RemoteTerminalPort;
  readonly attachments: RemoteLocalAttachments;
  readonly queueAttachments: QueueAttachments;
};

/** The attachment files of the saved message queues, which the runner keeps with its staged files. */
const createRemoteQueueAttachments = (runner: RunnerPort): QueueAttachments => {
  const call = runnerCaller(runner, []);
  return {
    keep: (entry, parts) => call("queueAttachments.keep", { entry, parts }),
    verify: (parts) => call("queueAttachments.verify", { parts }),
    materialize: (parts) => call("queueAttachments.materialize", { parts }),
    prune: ({ workspaceId, submissionId }, parts) =>
      call("queueAttachments.prune", { entry: { workspaceId, submissionId }, parts }).pipe(
        Effect.asVoid,
      ),
    removeWorkspace: (workspaceId) =>
      call("queueAttachments.removeWorkspace", { workspaceId }).pipe(Effect.asVoid),
    list: () => call("queueAttachments.list", {}),
    sweep: (saved) =>
      call("queueAttachments.sweep", {
        saved,
      }).pipe(Effect.asVoid),
  };
};

export const createServerWorkspaceToolLink = (runner: RunnerPort): ServerWorkspaceToolLink => ({
  terminals: createRemoteTerminalPort(runner),
  attachments: createRemoteLocalAttachments(runner),
  queueAttachments: createRemoteQueueAttachments(runner),
});
