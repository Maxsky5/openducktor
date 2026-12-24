import { useCallback, useState } from "react";
import type { GitActionErrorKind } from "@openducktor/frontend-core/git/contracts";

/** Sets the last failure of an action, or clears it with null. */
export type SetGitActionError = (action: GitActionErrorKind, message: string | null) => void;

type ActionErrors = Partial<Record<GitActionErrorKind, { scopeKey: string; message: string }>>;

export function useAgentStudioGitActionErrors(scopeKey: string) {
  const [errors, setErrors] = useState<ActionErrors>({});
  // Action callbacks keep this setter, so late errors stay in their original scope.
  const setActionError = useCallback<SetGitActionError>(
    (action, message) =>
      setErrors((current) => {
        if (message !== null) return { ...current, [action]: { scopeKey, message } };
        if (current[action]?.scopeKey !== scopeKey) return current;
        return { ...current, [action]: undefined };
      }),
    [scopeKey],
  );
  const clearActionErrors = useCallback(() => {
    for (const action of ["commit", "push", "rebase", "change"] as const) {
      setActionError(action, null);
    }
  }, [setActionError]);
  const messageOf = (action: GitActionErrorKind): string | null => {
    const error = errors[action];
    return error?.scopeKey === scopeKey ? error.message : null;
  };

  return {
    commitError: messageOf("commit"),
    pushError: messageOf("push"),
    rebaseError: messageOf("rebase"),
    changeError: messageOf("change"),
    setActionError,
    clearActionErrors,
  };
}
