import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import {
  type AgentChatComposerDraft,
  appendTextToDraft,
} from "../../drafts/agent-chat-composer-draft";
import type { OwnerRecordWarning } from "../../drafts/owner-record-persistence";
import { type AppVisibility, subscribeAppHide } from "../../platform/app-visibility";
import type { AgentChatSendResult } from "../send/agent-chat-send-result";
import type {
  AgentChatPendingSendGroup,
  AgentChatPendingSendGroupKey,
  AgentChatSend,
} from "../send/agent-chat.types";
import { sendWithPendingItems } from "./agent-chat-pending-send";

/**
 * A store that keeps and saves the pending items of each owner, such as review comments or
 * citations. The next regular message of the owner carries the items as one text block.
 */
export type PendingSendSource = {
  /** Calls the listener after each change of the store. */
  subscribe: (listener: () => void) => () => void;
  /** Reads the saved items of the owner. */
  hydrate: (ownerKey: string) => void;
  /** Writes the unsaved changes of all owners. */
  flush: () => void;
  /** The count of pending items of the owner. */
  count: (ownerKey: string) => number;
  /** The save problem of the owner, or null. */
  warning: (ownerKey: string) => OwnerRecordWarning | null;
  /** The text block of the pending items, and the submission that locks them. A null submission locked no item. */
  lock: (ownerKey: string) => { block: string; submissionId: string | null };
  /** Removes the items of an accepted submission. */
  complete: (submissionId: string) => void;
  /** Makes the items of a failed submission pending again. */
  restore: (submissionId: string) => void;
};

/** The words that the composer uses for one kind of pending item. */
export type PendingSendCopy = {
  key: AgentChatPendingSendGroupKey;
  /** One item in errors, for example "comment". */
  itemName: string;
  /** The accessible label of the group for a count of items. */
  label: (count: number) => string;
  /** The text of each save problem. */
  warnings: Record<OwnerRecordWarning, string>;
};

/**
 * Adds the pending items of the owner to the next regular message. The source reads the saved
 * items of the owner, and it writes its changes when the app hides and on unmount. A system
 * command does not carry the items. After an accepted send, a save problem shows as an error.
 */
export function usePendingSendComposer({
  source,
  ownerKey,
  copy,
  onSend,
  visibility,
}: {
  /** Keep the same object between renders. */
  source: PendingSendSource;
  ownerKey: string | null;
  copy: PendingSendCopy;
  onSend: AgentChatSend["onSend"];
  visibility: AppVisibility;
}): { pendingSendItems: AgentChatPendingSendGroup | null; onSend: AgentChatSend["onSend"] } {
  const { feedback } = useClientConnection();
  const readCount = (): number => (ownerKey === null ? 0 : source.count(ownerKey));
  const readWarning = (): OwnerRecordWarning | null =>
    ownerKey === null ? null : source.warning(ownerKey);
  const count = useSyncExternalStore(source.subscribe, readCount, readCount);
  const warning = useSyncExternalStore(source.subscribe, readWarning, readWarning);

  useEffect(() => {
    if (ownerKey !== null) source.hydrate(ownerKey);
  }, [source, ownerKey]);

  useEffect(() => {
    const stop = subscribeAppHide(visibility, source.flush);
    return () => {
      stop();
      source.flush();
    };
  }, [source, visibility]);

  const pendingSendItems = useMemo(() => {
    if (count <= 0) return null;
    const group: AgentChatPendingSendGroup = {
      key: copy.key,
      count,
      accessibleLabel: copy.label(count),
    };
    if (warning !== null) group.warning = copy.warnings[warning];
    return group;
  }, [copy, count, warning]);

  const submitDraft = useCallback(
    (draft: AgentChatComposerDraft, mode: AgentMessageSubmitMode): Promise<AgentChatSendResult> => {
      if (ownerKey === null) return onSend(draft, mode);
      return sendWithPendingItems(
        draft,
        mode,
        onSend,
        {
          itemName: copy.itemName,
          lock: (current) => {
            const { block, submissionId } = source.lock(ownerKey);
            return {
              message: block.length > 0 ? appendTextToDraft(current, block) : current,
              submissionId,
            };
          },
          complete: (submissionId) => {
            source.complete(submissionId);
            const saveWarning = source.warning(ownerKey);
            if (saveWarning !== null) {
              feedback.show("error", `Could not save ${copy.itemName}s`, {
                description: `The message is sent. ${copy.warnings[saveWarning]}`,
              });
            }
          },
          restore: source.restore,
        },
        feedback,
      );
    },
    [copy, feedback, onSend, ownerKey, source],
  );

  return useMemo(
    () => ({ pendingSendItems, onSend: submitDraft }),
    [pendingSendItems, submitDraft],
  );
}
