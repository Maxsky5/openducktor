import type {
  TransferReviewInput,
  TransferStartInput,
  TransferControlInput,
  TransferReview,
  TransferMove,
  TransferSnapshot,
  WorkspaceRef,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
export interface RunnerTransferPort {
  review(input: TransferReviewInput): Effect.Effect<TransferReview, HostError>;
  start(input: TransferStartInput): Effect.Effect<TransferMove, HostError>;
  control(input: TransferControlInput): Effect.Effect<TransferMove, HostError>;
  read(input: WorkspaceRef): Effect.Effect<TransferSnapshot, HostError>;
}
