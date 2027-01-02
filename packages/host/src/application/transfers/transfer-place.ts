import type { TransferReview } from "@openducktor/contracts";
import type {
  RunnerOperationInput,
  TransferInspection,
  TransferNative,
} from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { RunnerConnection } from "../../ports/runner-registry-port";
import type { TransferFamily } from "../../ports/transfer-store-port";
import type { TransferDependencies } from "./transfer-dependencies";

/** The two runners of a move, and the task or chat that moves with its sessions. */
export type TransferPlaceInput = {
  family: TransferFamily;
  source: RunnerConnection;
  target: RunnerConnection;
  targetLabel: string;
};

export type PlaceReviewInput = {
  /** The review that gets the folders, the blockers, and the warnings of the place. */
  review: TransferReview;
  inspection: TransferInspection;
  /** The folder that the target prepared, for the last review before the copy. */
  prepared: string | undefined;
};

export type PlaceCopyInput = Pick<TransferPlaceInput, "source" | "target"> & { moveId: string };

type ReviewedPlace = {
  /** What the target found at the destination. */
  destination: TransferInspection;
  /** Captures the source and creates the destination with its files. The sessions come later. */
  copy: (move: PlaceCopyInput) => Effect.Effect<void, HostError | Error>;
};

/**
 * The working folder that moves between runners: a Git worktree, or the folder of a No project
 * session. The review and the copy of a move use it without a check of its kind.
 */
type TransferPlace = {
  /** What the source needs for the inspection, besides the sessions. */
  sourceInspection: Pick<
    RunnerOperationInput<"transfer.inspect">,
    "branchPrefix" | "protectedBranch"
  >;
  /** An existing folder of the target for the model catalog, before the destination exists. */
  catalogDirectory: string | undefined;
  /** A digest input of the settings that the move uses. A change of one makes the review stale. */
  settingsKey: string;
  review: (input: PlaceReviewInput) => Effect.Effect<ReviewedPlace, HostError | Error>;
};

export type OpenTransferPlace = (
  services: TransferDependencies,
  input: TransferPlaceInput,
) => Effect.Effect<TransferPlace, HostError | Error>;

export const nativeOf = ({ id, kind, profileId, parentId }: TransferNative) => ({
  id,
  kind,
  profileId,
  parentId,
});

/** The profile mapping of a review without blockers. */
export const profilesOf = (review: TransferReview) =>
  review.choices.map((choice) => ({
    kind: choice.kind,
    sourceProfileId: choice.sourceProfileId,
    targetProfileId: choice.selectedId!,
  }));

/** The folders of a review without blockers, which has a worktree or a session folder. */
const foldersOf = (review: TransferReview) => (review.folder ?? review.worktree)!;
export const sourceDirectoryOf = (review: TransferReview) => foldersOf(review).sourceDirectory;
export const targetDirectoryOf = (review: TransferReview) => foldersOf(review).targetDirectory;
