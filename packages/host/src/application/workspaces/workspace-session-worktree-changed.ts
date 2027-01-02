import { HostValidationError } from "../../effect/host-errors";

/** The removal input that holds the proof. The runner link keeps the field of an error. */
const PROOF_FIELD = "provedHeadOid";

/** The refusal of a removal that no user confirmed, after the worktree or its branch changed. */
export const worktreeChanged = () =>
  new HostValidationError({
    field: PROOF_FIELD,
    message:
      "The worktree or its branch changed during the cleanup, so OpenDucktor deleted neither the changed files nor the new commits. The next cleanup checks the session again.",
  });

export const isWorktreeChanged = ({ field }: { field?: string | undefined }): boolean =>
  field === PROOF_FIELD;
