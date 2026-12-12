import { useLayoutEffect, useRef, type ReactElement } from "react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DiffWorkerProvider } from "@/contexts/DiffWorkerProvider";
import { focusDialogContent } from "@/lib/focus-dialog-content";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { UseTaskExecutionFilePreviewControllerResult } from "../file-preview/use-task-execution-file-preview-controller";
import { TaskExecutionSelectedFilePreview } from "../task-execution-file-preview";
import { ChatFileLinkProvider } from "./agent-chat-file-link-provider";
import { AgentChatSurface } from "./agent-chat";
import { resolveAgentSessionDialogTitle } from "./agent-session-dialog-title";
import { SessionDetailsOverlay } from "../session-details-overlay";
import { extractSessionSubagents } from "../session-details-data";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { useSessionTranscriptSurfaceModel } from "./readonly-transcript/use-session-transcript-surface-model";

type AgentSessionTranscriptDialogProps = {
  preview: UseTaskExecutionFilePreviewControllerResult;
  workspaceId: string | null;
  /** The repository folder of the workspace, or null when the workspace has no checkout. */
  workspaceRepoPath: string | null;
  target: AgentSessionTranscriptTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  onFileSaved: (workspaceId: string, taskId: string) => void;
};

type TranscriptContentProps = Omit<
  AgentSessionTranscriptDialogProps,
  "open" | "onOpenChange" | "target"
> & { target: AgentSessionTranscriptTarget };

export function AgentSessionTranscriptDialog({
  preview,
  workspaceId,
  workspaceRepoPath,
  target,
  open,
  onOpenChange,
  title,
  description,
  onFileSaved,
}: AgentSessionTranscriptDialogProps): ReactElement {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(88vh,960px)] max-w-[min(96vw,1100px)] flex-col gap-0 overflow-hidden p-0"
        // The transcript mounts with the dialog. The dialog takes focus itself, so the first row
        // control, such as a copy button, does not take focus and open its tooltip.
        onOpenAutoFocus={focusDialogContent}
        onEscapeKeyDown={(event) => {
          if (!preview.model.selectedFile) return;
          event.preventDefault();
          preview.model.onClose();
        }}
      >
        {target ? (
          <TranscriptContent
            // Another session gets its own content, with its own reads and its own focus return.
            key={agentSessionIdentityKey(target)}
            preview={preview}
            workspaceId={workspaceId}
            workspaceRepoPath={workspaceRepoPath}
            target={target}
            title={title}
            description={description}
            onFileSaved={onFileSaved}
          />
        ) : (
          <TranscriptHeader title={title} description={description} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TranscriptContent({
  preview,
  workspaceId,
  workspaceRepoPath,
  target,
  title,
  description,
  onFileSaved,
}: TranscriptContentProps): ReactElement {
  // The transcript shows its own load: a skeleton after a short delay, then its rows.
  const model = useSessionTranscriptSurfaceModel({
    isOpen: true,
    workspaceId,
    target,
  });
  const linkRef = useRef<HTMLElement | null>(null);
  const hasPreview = preview.model.selectedFile !== null;
  useLayoutEffect(() => {
    if (!hasPreview && linkRef.current?.isConnected) {
      linkRef.current.focus({ preventScroll: true });
      linkRef.current = null;
    }
  }, [hasPreview]);
  const resolvedTitle = resolveAgentSessionDialogTitle(
    title,
    model.thread.transcript.session?.title,
  );
  const transcriptSession = model.thread.transcript.session;
  const headerActions = workspaceId ? (
    <SessionDetailsOverlay
      workingDirectory={target.workingDirectory}
      subagents={extractSessionSubagents(transcriptSession?.messages.items)}
      externalSessionId={target.externalSessionId}
      mcp={{
        mode: "readonly",
        session: {
          runnerId: target.runnerId,
          workspaceId,
          runtimeKind: target.runtimeKind,
          workingDirectory: target.workingDirectory,
          externalSessionId: target.externalSessionId,
        },
      }}
    />
  ) : null;

  return (
    <>
      <TranscriptHeader title={resolvedTitle} description={description} actions={headerActions} />

      <DialogBody className="relative flex min-h-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
          <div
            className="h-full min-h-0 bg-background"
            style={{ visibility: hasPreview ? "hidden" : undefined }}
            inert={hasPreview}
          >
            <ChatFileLinkProvider
              owner={{
                workspaceId:
                  target.sessionScope?.kind === "workflow" ? target.sessionScope.workspaceId : null,
                runnerId: target.runnerId,
                repoPath: workspaceRepoPath,
                taskId:
                  target.sessionScope?.kind === "workflow" ? target.sessionScope.taskId : null,
                workingDirectory: target.workingDirectory,
                ownerKey: agentSessionIdentityKey(target),
                onSelectFile: (file, trigger) => {
                  linkRef.current = trigger;
                  preview.onSelectFile(file);
                },
              }}
            >
              <AgentChatSurface model={model} />
            </ChatFileLinkProvider>
          </div>
          {hasPreview ? (
            <DiffWorkerProvider>
              <div className="absolute inset-0 min-h-0 bg-background">
                <TaskExecutionSelectedFilePreview
                  key={preview.sessionKey}
                  runnerId={target.runnerId}
                  {...preview.model}
                  store={preview.store}
                  onFileSaved={() => {
                    if (target.sessionScope?.kind === "workflow")
                      onFileSaved(target.sessionScope.workspaceId, target.sessionScope.taskId);
                  }}
                />
              </div>
            </DiffWorkerProvider>
          ) : null}
        </div>
      </DialogBody>
    </>
  );
}

function TranscriptHeader({
  title,
  description,
  actions = null,
}: Pick<TranscriptContentProps, "title" | "description"> & {
  actions?: ReactElement | null;
}): ReactElement {
  return (
    <DialogHeader className="border-b border-border bg-card px-6 py-4">
      <div className="flex items-start justify-between gap-3 pr-8">
        <div className="min-w-0 space-y-1">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </div>
        {actions ? <div className="shrink-0">{actions}</div> : null}
      </div>
    </DialogHeader>
  );
}
