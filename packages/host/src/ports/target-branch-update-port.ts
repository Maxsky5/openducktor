import type { BranchUpdateOutcome, GitTargetBranch } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

export type TargetBranchUpdateInput = { repoPath: string; targetBranch: GitTargetBranch };

/** Fetches the remote branch of a target and moves the local branch forward in its checkout. */
export type TargetBranchUpdatePort = {
  update(input: TargetBranchUpdateInput): Effect.Effect<BranchUpdateOutcome, HostError>;
};
