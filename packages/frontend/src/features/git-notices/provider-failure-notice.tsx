import { Settings } from "lucide-react";
import type { ReactElement } from "react";
import { useSettingsModal } from "@/components/features/settings/settings-modal-context";
import { GitNoticeButton } from "./git-notice";
import { GIT_PROVIDER_READ } from "./read-failure-dismissals";
import { ReadFailureNotice } from "./read-failure-notice";

/**
 * Why the Git provider of a workspace is unavailable, with a link to its settings. Each view of the
 * workspace shows the same failure, so one dismissal hides it in all of them.
 */
export function ProviderFailureNotice({
  workspaceId,
  text,
  id,
  className,
}: {
  workspaceId: string;
  text: string;
  /** The ID of the text, which describes the disabled action. */
  id: string;
  className?: string;
}): ReactElement {
  const { openSettings } = useSettingsModal();
  return (
    <ReadFailureNotice
      scope={workspaceId}
      read={GIT_PROVIDER_READ}
      text={text}
      id={id}
      testId={id}
      className={className}
      actions={
        <GitNoticeButton
          icon={Settings}
          label="Open Git settings"
          onClick={() => openSettings({ deepLink: { kind: "repository-git", workspaceId } })}
        />
      }
    />
  );
}
