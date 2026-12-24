import type { ComponentProps, ReactElement } from "react";
import { GitNotice } from "./git-notice";
import { readFailureId, useReadFailureDismissalStore } from "./read-failure-dismissals";

/**
 * A failed read that the user can dismiss. `useEndReadFailureDismissal` ends the dismissal, so the
 * owner of the read must call it. Dismiss the failure of an action at its source instead.
 */
export function ReadFailureNotice({
  scope,
  read,
  text,
  ...notice
}: {
  scope: string;
  read: string;
  text: string;
} & Pick<
  ComponentProps<typeof GitNotice>,
  "id" | "testId" | "className" | "actions"
>): ReactElement | null {
  const id = readFailureId(scope, read);
  const dismissedText = useReadFailureDismissalStore((store) => store.texts[id]);
  const setDismissed = useReadFailureDismissalStore((store) => store.setDismissed);
  if (text === dismissedText) return null;
  return (
    <GitNotice tone="error" text={text} onDismiss={() => setDismissed(id, text)} {...notice} />
  );
}
