import type { CloneRepositoryEntry, CloneRepositoryListInput } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

/** Reads the repositories that a provider account of the server can clone. */
export type CloneRepositoryListPort = {
  list(input: CloneRepositoryListInput): Effect.Effect<CloneRepositoryEntry[], HostError>;
};
