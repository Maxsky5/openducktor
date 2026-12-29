import "@xterm/xterm/css/xterm.css";
import type {
  AppPlatform,
  RunnerId,
  TerminalFailure,
  TerminalLifecycle,
} from "@openducktor/contracts";
import { MessageSquarePlus } from "lucide-react";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { cn } from "@/lib/utils";
import { useOpenExternalUrl } from "@/lib/open-external-url";
import type { TerminalChatTarget } from "@openducktor/frontend-core/terminals/terminal-chat-target";
import { type TerminalViewportMount, mountTerminalViewport } from "./terminal-viewport-mount";
import type { TerminalTransportController } from "@openducktor/frontend-core/terminals/terminal-transport-controller";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";

type TerminalViewportProps = {
  /** The runner that runs the terminal. */
  runnerId: RunnerId;
  terminalId: string;
  terminalName: string;
  controller: TerminalTransportController;
  platform: AppPlatform | undefined;
  active: boolean;
  shown: boolean;
  focusRequest: number;
  chatTarget: TerminalChatTarget | null;
  onAttention: (message: string | null) => void;
  onLifecycle: (lifecycle: TerminalLifecycle, exit: string | null) => void;
  onForgotten: (message: string, failure: TerminalFailure | null) => void;
  onTitleChange: (title: string) => void;
};

type TerminalSelectionOffer = Readonly<{
  token: number;
  bindingKey: string;
}>;

export function TerminalViewport({
  runnerId,
  terminalId,
  terminalName,
  controller,
  platform,
  active,
  shown,
  focusRequest,
  chatTarget,
  onAttention,
  onLifecycle,
  onForgotten,
  onTitleChange,
}: TerminalViewportProps): ReactElement {
  const { host, stageAttachment } = useClientConnection();
  const openExternalUrl = useOpenExternalUrl();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mountRef = useRef<TerminalViewportMount | null>(null);
  const platformRef = useRef(platform);
  const callbacksRef = useRef({ onAttention, onLifecycle, onForgotten, onTitleChange });
  const [mountError, setMountError] = useState<string | null>(null);
  const [isImageDragActive, setIsImageDragActive] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const [selectionOffer, setSelectionOffer] = useState<TerminalSelectionOffer | null>(null);
  const isActive = useEffectEvent(() => active);
  const isShown = useEffectEvent(() => shown);
  const handleSelectionOfferChange = useEffectEvent((offerToken: number | null) => {
    if (offerToken === null || !active || !chatTarget) {
      setSelectionOffer(null);
      return;
    }
    setSelectionOffer({ token: offerToken, bindingKey: chatTarget.bindingKey });
  });

  useEffect(() => {
    platformRef.current = platform;
  }, [platform]);

  const chatBindingKey = chatTarget?.bindingKey ?? null;
  useLayoutEffect(() => {
    setSelectionOffer(null);
  }, [active, chatBindingKey, terminalId]);

  useEffect(() => {
    callbacksRef.current = { onAttention, onLifecycle, onForgotten, onTitleChange };
  }, [onAttention, onForgotten, onLifecycle, onTitleChange]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    setIsHydrated(false);
    setIsImageDragActive(false);
    setMountError(null);
    setSelectionOffer(null);
    const interactionToastId = `terminal:${terminalId}:interaction`;
    let interactionToastShown = false;
    try {
      mountRef.current = mountTerminalViewport({
        container,
        runnerId,
        terminalId,
        controller,
        isActive,
        isShown,
        getPlatform: () => platformRef.current,
        openExternalUrl,
        stageFile: (file) => stageAttachment(file, runnerId),
        preparePathInput: async (paths) => {
          const response = await host.client.terminalPreparePathInput({
            runnerId,
            terminalId,
            paths: [...paths],
          });
          return response.text;
        },
        writeClipboard: (text) => navigator.clipboard.writeText(text),
        onAttention: (message) => callbacksRef.current.onAttention(message),
        onLifecycle: (lifecycle, exit) => callbacksRef.current.onLifecycle(lifecycle, exit),
        onForgotten: (message, failure) => callbacksRef.current.onForgotten(message, failure),
        onTitleChange: (title) => callbacksRef.current.onTitleChange(title),
        onHydrated: () => setIsHydrated(true),
        onImageDragActiveChange: setIsImageDragActive,
        onSelectionOfferChange: handleSelectionOfferChange,
        onInteractionFailure: (title, cause) => {
          interactionToastShown = true;
          toast.error(title, { id: interactionToastId, description: errorMessage(cause) });
        },
      });
    } catch (cause) {
      setMountError(errorMessage(cause));
    }
    return () => {
      mountRef.current?.dispose();
      mountRef.current = null;
      if (interactionToastShown) toast.dismiss(interactionToastId);
    };
  }, [controller, host, openExternalUrl, runnerId, stageAttachment, terminalId]);

  useLayoutEffect(() => {
    mountRef.current?.setShown(shown);
  }, [shown]);

  useEffect(() => {
    if (!active || !isHydrated) return;
    const frameId = requestAnimationFrame(() => mountRef.current?.activate(focusRequest > 0));
    return () => cancelAnimationFrame(frameId);
  }, [active, focusRequest, isHydrated]);

  const handleAddToChat = useCallback(() => {
    if (
      !selectionOffer ||
      !active ||
      !chatTarget ||
      selectionOffer.bindingKey !== chatTarget.bindingKey
    ) {
      setSelectionOffer(null);
      return;
    }
    const excerpt =
      mountRef.current?.readSelectionOffer(selectionOffer.token, terminalName) ?? null;
    if (!excerpt) {
      setSelectionOffer(null);
      return;
    }
    if (chatTarget.appendExcerpt(excerpt)) {
      mountRef.current?.clearSelection();
      setSelectionOffer(null);
    }
  }, [active, chatTarget, selectionOffer, terminalName]);

  const canOfferAddToChat =
    isHydrated &&
    mountError === null &&
    active &&
    chatTarget !== null &&
    selectionOffer !== null &&
    selectionOffer.bindingKey === chatTarget.bindingKey;

  return (
    <div className="relative h-full min-h-0 bg-[var(--terminal-panel)]">
      <div
        ref={containerRef}
        className={cn("h-full min-h-0 px-2 py-1", (!isHydrated || mountError) && "invisible")}
        role="application"
        aria-label={`Interactive terminal ${terminalId}`}
      />
      {canOfferAddToChat ? (
        <div
          className="pointer-events-none absolute top-2 right-3 z-20 flex items-center"
          data-testid="terminal-selection-actions"
        >
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="pointer-events-auto gap-1.5 border-border bg-card/95 text-foreground shadow-sm backdrop-blur-xs hover:bg-accent"
            onMouseDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            onClick={handleAddToChat}
          >
            <MessageSquarePlus className="size-3.5" aria-hidden="true" />
            Add to chat
          </Button>
        </div>
      ) : null}
      {isImageDragActive ? (
        <div
          role="status"
          className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-md border border-dashed border-primary bg-background/90 text-sm font-medium text-foreground"
        >
          Drop image to paste its path
        </div>
      ) : null}
      {mountError ? (
        <div className="absolute inset-0 flex items-center justify-center bg-[var(--terminal-panel)] p-6">
          <div role="alert" className="flex max-w-md flex-col items-center gap-2 text-center">
            <p className="text-sm font-semibold text-foreground">Terminal failed to start</p>
            <p className="text-xs text-muted-foreground">
              {mountError} Close and reopen this terminal tab.
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
