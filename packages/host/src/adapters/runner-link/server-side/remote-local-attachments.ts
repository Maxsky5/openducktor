import type { LocalAttachmentService } from "../../../application/attachments/local-attachment-service";
import type { RunnerPort } from "../../../ports/runner-port";
import { WORKTREE_FILE_ERRORS } from "../../../ports/worktree-file-port";
import { runnerCaller } from "../link-caller";

/** The local attachments of the runner that the server resolves. */
export type RemoteLocalAttachments = Pick<LocalAttachmentService, "resolve">;

/** The staged files of the runner. Only the runner stages files and keeps their index. */
export const createRemoteLocalAttachments = (runner: RunnerPort): RemoteLocalAttachments => {
  const call = runnerCaller(runner, WORKTREE_FILE_ERRORS);
  return {
    resolve: ({ path }) => call("attachments.resolve", { path }),
  };
};
