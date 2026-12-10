import { REMOTE_MESSAGE_QUEUE_DISMISS_CAPABILITY } from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { ConfirmDialog } from "@/components/features/confirm/confirm-dialog";
import { ShortcutButton } from "@/features/shortcuts/shortcut-controls";
import type { AgentMessageQueueAction, AgentMessageTarget } from "@openducktor/contracts";
import { LoaderCircle, Pause, Play, Trash2 } from "lucide-react";
import { isQueuedDeliveryStarted } from "@openducktor/core";
import { type ReactElement, useRef, useState } from "react";
import { useCommandPalettePageCommand } from "@/features/command-palette/command-palette-context";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { toast } from "sonner";
import { CssPresenceList, useCssPresence } from "@/components/ui/css-presence";
import { TooltipProvider } from "@/components/ui/tooltip";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { AgentChatComposerModel } from "./agent-chat.types";
import type { AgentChatMessageQueueModel } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  type EditingQueuedMessage,
  QueuedMessageEditor,
  type QueuedMessageEditorCatalog,
} from "./agent-chat-queued-message-editor";
import { QueuedMessageStack } from "./agent-chat-queued-message-stack";
import type { QueuedMessageSteerContext } from "@openducktor/frontend-core/sessions/send/agent-chat-steering";
import {
  type QueuedMessageActionRun,
  useQueuedMessageActionRuns,
} from "@openducktor/frontend-core/sessions/send/use-queued-message-action-runs";

/** The composer state that the queue reads, and the catalogs that an entry editor reuses. */
export type AgentChatMessageQueueComposerModel = Pick<
  AgentChatComposerModel,
  "displayedSessionKey"
> &
  QueuedMessageSteerContext &
  QueuedMessageEditorCatalog;

/**
 * Messages that wait for the running turn to end. They stack on the top edge of the composer,
 * and a message that the user edits opens below the stack.
 */
export function AgentChatMessageQueue({
  model,
  composer,
}: {
  model: AgentChatMessageQueueModel;
  composer: AgentChatMessageQueueComposerModel;
}): ReactElement {
  const { running, track } = useQueuedMessageActionRuns();
  const { queue, onAction, onSaveEdit } = model;
  const dismissAvailable = useHostCapability(REMOTE_MESSAGE_QUEUE_DISMISS_CAPABILITY);
  const [dismissTarget, setDismissTarget] = useState<{
    submissionId: string;
    sessionKey: string | null;
  } | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const section = useRef<HTMLElement | null>(null);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const dismissId =
    dismissTarget?.sessionKey === composer.displayedSessionKey ? dismissTarget.submissionId : null;
  const isDismissing = dismissId !== null && running.has(dismissId);

  const run = (
    submissionId: string,
    kind: AgentMessageQueueAction["kind"],
    operation: () => Promise<void>,
    onSuccess?: () => void,
  ): void => {
    void track(submissionId, kind, async () => {
      await operation();
      onSuccess?.();
    }).catch((error: Error) => {
      toast.error("Queued message action failed", { description: errorMessage(error) });
    });
  };

  const editDrafts = useClientConnection().drafts.queuedMessageEdits;
  const entries = queue?.entries ?? [];
  const stacked = entries.filter((entry) => entry.state !== "editing");
  const edited = entries.filter((entry) => entry.state === "editing");

  return (
    // A tooltip closes as soon as the pointer leaves its button. Older cards sit above the newer
    // ones, so a tooltip that waits for the pointer to reach it would stay over the next card.
    <TooltipProvider disableHoverableContent>
      {/* Another chat shows its queue at once. Only later changes animate. */}
      <section
        key={composer.displayedSessionKey ?? "none"}
        ref={section}
        tabIndex={-1}
        aria-label={entries.length > 0 || queue?.pause ? "Message queue" : undefined}
      >
        <QueuedMessageStack
          entries={stacked}
          isPaused={Boolean(queue?.pause)}
          steerContext={composer}
          runningActions={running}
          dismissAvailable={dismissAvailable}
          onAction={(action) => {
            if (action.kind === "dismiss") {
              returnFocus.current =
                document.activeElement instanceof HTMLElement ? document.activeElement : null;
              setDismissError(null);
              setDismissTarget({
                submissionId: action.submissionId,
                sessionKey: composer.displayedSessionKey,
              });
            } else run(action.submissionId, action.kind, () => onAction(action));
          }}
        />
        <AgentChatMessageQueuePauseNotice model={model} />
        <ConfirmDialog
          open={dismissId !== null}
          onOpenChange={(open) => {
            if (!open) setDismissTarget(null);
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = returnFocus.current;
            (trigger?.isConnected ? trigger : section.current)?.focus();
          }}
          title="Dismiss unconfirmed message?"
          description="Confirm to remove this message from the queue without sending it."
          icon={Trash2}
          impact={{
            changes: [],
            warning:
              "OpenDucktor cannot confirm whether the agent received this message. Check the conversation before sending it again.",
          }}
          confirmLabel="Dismiss"
          variant="destructive"
          pending={isDismissing}
          error={dismissError}
          confirmDisabled={!dismissAvailable}
          onConfirm={() => {
            if (!dismissId || !dismissAvailable) return;
            void track(dismissId, "dismiss", async () => {
              await onAction({ kind: "dismiss", submissionId: dismissId });
              setDismissTarget(null);
            }).catch((failure: Error) => setDismissError(errorMessage(failure)));
          }}
        />
        <CssPresenceList>
          {queue
            ? edited.map((entry) => {
                const { submissionId, editId } = entry;
                // An ended edit no longer needs its unsaved draft.
                const endEdit = (): void => editDrafts.clear(queue.target, editId);
                return (
                  <QueuedMessageEditCard
                    key={submissionId}
                    target={queue.target}
                    entry={entry}
                    composer={composer}
                    runningAction={running.get(submissionId)}
                    onSave={(draft) =>
                      run(
                        submissionId,
                        "save_edit",
                        () => onSaveEdit({ submissionId, editId }, draft),
                        endEdit,
                      )
                    }
                    onCancel={() =>
                      run(
                        submissionId,
                        "cancel_edit",
                        () => onAction({ kind: "cancel_edit", submissionId, editId }),
                        endEdit,
                      )
                    }
                    onRemove={() =>
                      run(
                        submissionId,
                        "remove",
                        () => onAction({ kind: "remove", submissionId, editId }),
                        endEdit,
                      )
                    }
                  />
                );
              })
            : []}
        </CssPresenceList>
      </section>
    </TooltipProvider>
  );
}

/**
 * The edit of a queued message, lifted out of the stack until the user saves or cancels it. The
 * card grows in and shrinks out like an accordion. It clips its content only while it moves, so
 * the menus of the editor can show above the card once it is open.
 */
function QueuedMessageEditCard({
  target,
  entry,
  composer,
  runningAction,
  onSave,
  onCancel,
  onRemove,
}: {
  target: AgentMessageTarget;
  entry: EditingQueuedMessage;
  composer: AgentChatMessageQueueComposerModel;
  /** The action of this message that runs now, if any. */
  runningAction: QueuedMessageActionRun | undefined;
  onSave: (draft: AgentChatComposerDraft) => void;
  onCancel: () => void;
  onRemove: () => void;
}): ReactElement {
  const { presenceProps, isPresent, animateEntry } = useCssPresence();
  const [isOpen, setOpen] = useState(!animateEntry);
  // The card shows once the host has started the edit, so the Edit action no longer blocks it.
  const isPending = runningAction !== undefined && runningAction.kind !== "begin_edit";
  return (
    <div
      {...presenceProps}
      className="css-presence queued-message-edit"
      data-open={isPresent && isOpen}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget) setOpen(true);
      }}
    >
      <div className="pb-2" aria-busy={isPending}>
        {/* A new edit of the same message starts from its own draft. */}
        <QueuedMessageEditor
          key={entry.editId}
          target={target}
          entry={entry}
          composer={composer}
          isPending={isPending}
          isSaving={runningAction?.kind === "save_edit"}
          onSave={onSave}
          onCancel={onCancel}
          onRemove={onRemove}
        />
        {entry.error ? (
          <p className="px-3 pt-1.5 text-xs text-destructive" role="alert">
            {entry.error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The composer shows a paused queue at its top: why it waits, and the button that releases it.
 */
export function AgentChatMessageQueuePauseNotice({
  model,
}: {
  model: AgentChatMessageQueueModel;
}): ReactElement | null {
  const [isResuming, setResuming] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const active = useSessionViewActive();
  const { queue } = model;
  const pause = queue?.pause;
  const canResume = !queue?.entries.some(
    (entry) => entry.state === "acceptance_unknown" || isQueuedDeliveryStarted(entry),
  );
  const resume = (): void => {
    setResuming(true);
    void model
      .onAction({ kind: "resume" })
      .catch((error: Error) => {
        toast.error("Could not resume the queue", { description: errorMessage(error) });
      })
      .finally(() => setResuming(false));
  };
  useCommandPalettePageCommand(
    active && pause && queue && canResume
      ? {
          id: "session-resume-queue" as const,
          icon: Play,
          keywords: ["resume", "queue", "paused"],
          target: { kind: "session", key: queue.target.externalSessionId },
          isVisible: () => Boolean(button.current?.getClientRects().length),
          disabledReason: () => (isResuming ? "The queue is resuming." : null),
          run: resume,
        }
      : null,
  );
  if (!pause) return null;
  return (
    // It has the layout and button of the interrupted-turn notice above it.
    <div className="mx-(--queue-stack-inset) mt-1.5 mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border bg-chat-surface px-3 py-2">
      <div className="flex min-w-0 flex-[1_1_12rem] items-center gap-3" role="status">
        <Pause className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 text-sm">
          <p className="font-medium text-foreground">Message queue paused</p>
          <p className="text-xs wrap-break-word text-muted-foreground">{pause.message}</p>
        </div>
      </div>
      {canResume ? (
        <ShortcutButton
          shortcutId="session-resume-queue"
          ref={button}
          type="button"
          size="sm"
          variant="outline"
          className="ml-auto h-8 gap-1.5"
          disabled={isResuming}
          onClick={resume}
        >
          {isResuming ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Play className="size-3.5" aria-hidden="true" />
          )}
          Resume queue
        </ShortcutButton>
      ) : null}
    </div>
  );
}
