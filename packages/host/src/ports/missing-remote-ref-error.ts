import { HostOperationError } from "../effect/host-errors";

/** A fetch failed because a configured refspec names a ref that the remote does not have. */
export class MissingRemoteRefError extends HostOperationError<{
  repoPath: string;
  remote: string;
  /** The ref on the remote, such as `refs/heads/main`. */
  missingRef: string;
}> {}
