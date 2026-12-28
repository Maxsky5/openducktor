import {
  sideChatDraftScope,
  useSavedChatDraft,
  type SavedChatDraftScope,
} from "@openducktor/frontend-core/drafts/use-saved-chat-draft";
import { formatSessionLink } from "@openducktor/contracts";
import { sideChatAddress, type SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import { useChildTabs } from "@/features/session-panels/session-child-tabs";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { RunnerIcon } from "./runner-owner";
import type { AgentChatDraftIdentity } from "@openducktor/frontend-core/drafts/agent-chat-draft-storage";
import {
  draftToSerializedText,
  draftHasMeaningfulContent,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { runnerHistoryNotice, type RunnerChoice } from "@openducktor/frontend-core/queries/runners";

export function RunnerHistoryUnavailable({
  owner,
  identity,
  taskId = null,
}: {
  owner: RunnerChoice;
  identity?: AgentChatDraftIdentity | null;
  taskId?: string | null;
}) {
  const tabs = useChildTabs();
  const { title, message } = runnerHistoryNotice(owner);
  return (
    <section className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto p-6 text-center">
      <div
        role="status"
        className="grid max-w-sm justify-items-center gap-2 text-sm text-muted-foreground"
      >
        {owner.isPending ? (
          "Loading runners…"
        ) : (
          <>
            <RunnerIcon status={owner.runner?.status} className="mb-1 size-6" />
            <h2 className="break-words text-base font-semibold text-foreground">{title}</h2>
            <p className="break-words">{message}</p>
          </>
        )}
      </div>
      {identity && !owner.isPending ? <UnsentDraft identity={identity} taskId={taskId} /> : null}
      {tabs && tabs.sideChats.all.length > 0 ? (
        <div className="grid w-full max-w-2xl gap-2 text-left">
          <h3 className="text-sm font-medium">Side chats</h3>
          {tabs.sideChats.all.map((row) => (
            <SavedChild key={row.sideChat.id} row={row} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function SavedChild({ row }: { row: SideChatRow }) {
  const { sideChat, title } = row;
  const { copyToClipboard, copied } = useCopyToClipboard({ successMessage: "Session link copied" });
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="break-words text-sm">{title || "Side chat draft"}</span>
        <CopyIconButton
          copied={copied}
          ariaLabel="Copy side chat link"
          tooltipLabel="Copy link"
          className="border-0 bg-transparent shadow-none"
          onClick={() => void copyToClipboard(formatSessionLink(sideChatAddress(sideChat)))}
        />
      </div>
      <UnsentDraft {...sideChatDraftScope(row)} />
    </div>
  );
}

function UnsentDraft(scope: SavedChatDraftScope) {
  const draft = useSavedChatDraft(scope);
  if (!draftHasMeaningfulContent(draft)) return null;
  return (
    <div className="mt-4 w-full max-w-2xl rounded-xl border border-border bg-chat-surface p-4 text-left text-sm">
      <h3 className="mb-2 text-xs font-medium text-muted-foreground">Unsent draft</h3>
      <p className="whitespace-pre-wrap break-words">{draftToSerializedText(draft)}</p>
      {draft.attachments?.map((file) => (
        <div key={file.id} className="truncate text-xs text-muted-foreground">
          {file.name}
        </div>
      ))}
    </div>
  );
}
