import type { ReactElement } from "react";
import type { GitActionErrorKind } from "@openducktor/frontend-core/git/contracts";
import type { GitHeaderNotice } from "@openducktor/frontend-core/git/model/git-panel-header";
import { GitNotice } from "@/features/git-notices/git-notice";
import { ProviderFailureNotice } from "@/features/git-notices/provider-failure-notice";
import { useEndReadFailureDismissal } from "@/features/git-notices/read-failure-dismissals";
import { ReadFailureNotice } from "@/features/git-notices/read-failure-notice";
import { DETECT_PR_ERROR_ID } from "./constants";

type NoticeOwners = {
  contextKey: string;
  /** The workspace that owns the Git provider. */
  workspaceId: string | null;
  onDismissActionError: (action: GitActionErrorKind) => void;
};

/** The notices under the action row, in the order of the shared model. */
export function GitHeaderNotices({
  notices,
  upstreamKnown,
  ...owners
}: NoticeOwners & {
  notices: readonly GitHeaderNotice[];
  /** False until the local changes load. They hold the upstream status. */
  upstreamKnown: boolean;
}): ReactElement {
  const textOf = (key: GitHeaderNotice["key"]) =>
    notices.find((notice) => notice.key === key)?.text ?? null;
  const scope = owners.contextKey;
  // A Refresh clears its failure when it starts, so an equal next failure shows again.
  useEndReadFailureDismissal({ scope, read: "refresh", text: textOf("refresh"), isReading: false });
  useEndReadFailureDismissal({
    scope,
    read: "upstream",
    text: textOf("upstream"),
    isReading: !upstreamKnown,
  });
  return (
    <>
      {notices.map((notice) => (
        <HeaderNotice key={notice.key} notice={notice} {...owners} />
      ))}
    </>
  );
}

/** A notice that explains a state has no dismiss action. */
function HeaderNotice({
  notice: { key, tone, text },
  contextKey,
  workspaceId,
  onDismissActionError,
}: NoticeOwners & { notice: GitHeaderNotice }): ReactElement {
  switch (key) {
    case "detect-pr":
      return workspaceId === null ? (
        <GitNotice tone={tone} text={text} id={DETECT_PR_ERROR_ID} testId={DETECT_PR_ERROR_ID} />
      ) : (
        <ProviderFailureNotice workspaceId={workspaceId} text={text} id={DETECT_PR_ERROR_ID} />
      );
    case "lock":
      return <GitNotice tone={tone} text={text} testId="agent-studio-git-lock-reason" />;
    case "comparison":
      return <GitNotice tone={tone} text={text} testId="agent-studio-git-comparison-unavailable" />;
    case "refresh":
    case "upstream":
      return (
        <ReadFailureNotice
          scope={contextKey}
          read={key}
          text={text}
          testId={`agent-studio-git-${key}-error`}
        />
      );
    case "rebase":
    case "push":
      return (
        <GitNotice
          tone={tone}
          text={text}
          testId={`agent-studio-git-${key}-error`}
          onDismiss={() => onDismissActionError(key)}
        />
      );
  }
}
