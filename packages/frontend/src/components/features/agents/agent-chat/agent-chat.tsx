import { isChildChat, SideChatContext } from "@openducktor/frontend-core/sessions/side-chats";
import { Button } from "@/components/ui/button";
import { SubagentIcon } from "./subagent-message";
import { ChevronRight, MessageSquare } from "lucide-react";
import { useCommandPalettePageCommand } from "@/features/command-palette/command-palette-context";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import {
  memo,
  use,
  type ReactElement,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useReducer,
  useRef,
} from "react";
import type { AgentChatSurfaceModel } from "./agent-chat.types";
import { AgentChatComposer, type AgentChatComposerHandle } from "./agent-chat-composer";
import { ModelMentionScopeContext } from "./agent-chat-model-mention-context";
import { AgentChatSettingsProvider } from "./agent-chat-settings-context";
import { AgentChatThreads } from "./agent-chat-threads";
import { ChatWorkflowContext } from "./agent-chat-workflow-context";
import { ChatCitationOwnerContext } from "@/features/chat-citations/chat-citation-owner";
import {
  ChatCitationNavigatorContext,
  ChatCitationNavigatorSlotContext,
  useChatCitationNavigatorSlot,
} from "@/features/chat-citations/chat-citation-navigator";

const MemoizedAgentChatThreads = memo(AgentChatThreads);
const MemoizedAgentChatComposer = memo(AgentChatComposer);

const hasDraggedFiles = (dataTransfer: DataTransfer | null | undefined): boolean => {
  if (!dataTransfer) {
    return false;
  }

  if (dataTransfer.files.length > 0) {
    return true;
  }

  if (Array.from(dataTransfer.items ?? []).some((item) => item.kind === "file")) {
    return true;
  }

  return Array.from(dataTransfer.types ?? []).includes("Files");
};

function AgentChatFocusComposerCommand({
  hasComposer,
  child,
  dropTargetRef,
}: {
  hasComposer: boolean;
  child: boolean;
  dropTargetRef: React.RefObject<HTMLDivElement | null>;
}): null {
  const shortcutActive = useSessionViewActive();
  useCommandPalettePageCommand(
    hasComposer && shortcutActive
      ? {
          id: "focus-composer" as const,
          label: "Focus composer",
          icon: MessageSquare,
          keywords: ["message", "input"],
          target: { kind: "session", key: child ? "side-chat" : "main" },
          focusRoot: child
            ? () => dropTargetRef.current?.closest<HTMLElement>("[data-panel-owner]") ?? null
            : undefined,
          run: () => {
            dropTargetRef.current?.querySelector<HTMLElement>("[data-composer-editor]")?.focus();
          },
        }
      : null,
  );
  return null;
}

export const AgentChatSurface = memo(function AgentChatSurface({
  model,
  header,
}: {
  model: AgentChatSurfaceModel;
  header?: ReactNode;
}): ReactElement {
  const composerRef = useRef<AgentChatComposerHandle | null>(null);
  const dropTargetRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);
  const isDraggingFilesRef = useRef(false);
  const [isDraggingFiles, dispatchIsDraggingFiles] = useReducer(
    (_current: boolean, next: boolean) => next,
    false,
  );
  const supportsComposer = model.composer !== undefined;
  const scope = use(SideChatContext);
  const composerModel = useMemo(
    () =>
      scope?.canStopDelegation && model.composer && !model.composer.canStopSession
        ? { ...model.composer, canStopSession: true }
        : model.composer,
    [scope?.canStopDelegation, model.composer],
  );
  const citationOwnerKey = composerModel?.citationOwnerKey ?? null;
  const citationNavigators = useChatCitationNavigatorSlot();
  const child = isChildChat(scope);
  const clearDrag = useEffectEvent(() => {
    dragDepthRef.current = 0;
    isDraggingFilesRef.current = false;
    dispatchIsDraggingFiles(false);
  });

  const handleDragEnter = useEffectEvent((event: DragEvent): void => {
    if (!supportsComposer) {
      return;
    }
    if (!hasDraggedFiles(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current += 1;
    isDraggingFilesRef.current = true;
    dispatchIsDraggingFiles(true);
  });

  const handleDragOver = useEffectEvent((event: DragEvent): void => {
    if (!supportsComposer) {
      return;
    }
    if (!hasDraggedFiles(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
    isDraggingFilesRef.current = true;
    dispatchIsDraggingFiles(true);
  });

  const handleDragLeave = useEffectEvent((event: DragEvent): void => {
    if (!supportsComposer) {
      return;
    }
    if (!hasDraggedFiles(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      isDraggingFilesRef.current = false;
      dispatchIsDraggingFiles(false);
    }
  });

  const handleDrop = useEffectEvent((event: DragEvent): void => {
    if (!supportsComposer) {
      return;
    }
    if (!hasDraggedFiles(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    clearDrag();
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) {
      composerRef.current?.addFiles(files);
    }
  });

  useEffect(() => {
    if (!supportsComposer) {
      clearDrag();
      return;
    }
    const node = dropTargetRef.current;
    if (!node) {
      return;
    }

    const onDragEnter = (event: DragEvent): void => {
      handleDragEnter(event);
    };
    const onDragOver = (event: DragEvent): void => {
      handleDragOver(event);
    };
    const onDragLeave = (event: DragEvent): void => {
      handleDragLeave(event);
    };
    const onDrop = (event: DragEvent): void => {
      handleDrop(event);
    };
    const onWindowDragOver = (event: DragEvent): void => {
      if (dragDepthRef.current === 0 && !isDraggingFilesRef.current) {
        return;
      }
      if (!hasDraggedFiles(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
    };
    const onWindowDrop = (event: DragEvent): void => {
      if (hasDraggedFiles(event.dataTransfer)) {
        event.preventDefault();
        event.stopPropagation();
      }
      dragDepthRef.current = 0;
      isDraggingFilesRef.current = false;
      dispatchIsDraggingFiles(false);
    };
    const onWindowDragEnd = (): void => {
      dragDepthRef.current = 0;
      isDraggingFilesRef.current = false;
      dispatchIsDraggingFiles(false);
    };

    node.addEventListener("dragenter", onDragEnter);
    node.addEventListener("dragover", onDragOver);
    node.addEventListener("dragleave", onDragLeave);
    node.addEventListener("drop", onDrop);
    window.addEventListener("dragover", onWindowDragOver);
    window.addEventListener("drop", onWindowDrop);
    window.addEventListener("dragend", onWindowDragEnd);
    return () => {
      clearDrag();
      node.removeEventListener("dragenter", onDragEnter);
      node.removeEventListener("dragover", onDragOver);
      node.removeEventListener("dragleave", onDragLeave);
      node.removeEventListener("drop", onDrop);
      window.removeEventListener("dragover", onWindowDragOver);
      window.removeEventListener("drop", onWindowDrop);
      window.removeEventListener("dragend", onWindowDragEnd);
    };
  }, [supportsComposer]);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <AgentChatFocusComposerCommand
        hasComposer={composerModel !== undefined}
        child={child}
        dropTargetRef={dropTargetRef}
      />
      {header}
      {scope && scope.alerts.length > 0 && (
        <div
          role="status"
          className="flex max-h-24 shrink-0 flex-wrap gap-1.5 overflow-y-auto bg-chat-background px-3 py-1.5"
        >
          {scope.alerts.map((item) => (
            <Button
              key={item.id}
              type="button"
              variant="outline"
              size="sm"
              className="max-w-full bg-chat-surface disabled:opacity-100"
              aria-label={`${item.title} · ${item.label}`}
              disabled={!item.open}
              onClick={item.open}
            >
              <SubagentIcon state="waiting" runtimeKind={item.runtimeKind} />
              <span className="truncate">{item.title}</span>
              <span className="text-muted-foreground">{item.label}</span>
              {item.open && <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden />}
            </Button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 bg-chat-background">
        <div
          ref={dropTargetRef}
          data-testid="agent-chat-drop-target"
          className="relative flex h-full min-h-0 flex-col"
        >
          {isDraggingFiles ? (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-background/85 p-6">
              <div className="rounded-xl border border-primary bg-card px-6 py-5 text-center shadow-xl">
                <p className="text-sm font-semibold text-foreground">Drop files to attach them</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Images, audio, video, and PDF files are supported.
                </p>
              </div>
            </div>
          ) : null}
          <ModelMentionScopeContext value={composerModel?.sessionMentionScope ?? null}>
            <AgentChatSettingsProvider value={model.chatSettings}>
              <ChatWorkflowContext.Provider value={model.thread.workflowTask ?? null}>
                <ChatCitationOwnerContext value={citationOwnerKey}>
                  <ChatCitationNavigatorSlotContext value={citationNavigators.slot}>
                    <MemoizedAgentChatThreads model={model.thread} />
                  </ChatCitationNavigatorSlotContext>
                </ChatCitationOwnerContext>
              </ChatWorkflowContext.Provider>
              {composerModel ? (
                // Queued messages open their citations in the visible transcript.
                <ChatCitationNavigatorContext value={citationNavigators.navigator}>
                  <MemoizedAgentChatComposer
                    ref={composerRef}
                    model={composerModel}
                    autoFocus={!child}
                  />
                </ChatCitationNavigatorContext>
              ) : null}
            </AgentChatSettingsProvider>
          </ModelMentionScopeContext>
        </div>
      </div>
    </div>
  );
});
