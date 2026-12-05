import {
  createContext,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { Tabs } from "@/components/ui/tabs";
import { TerminalLayer } from "@/features/terminals";
import type { TerminalChatTarget } from "@openducktor/frontend-core/terminals/terminal-chat-target";
import { useComposerTerminalTarget } from "@/components/features/agents/agent-chat/agent-chat-terminal-target";
import type { SessionPanelModel } from "./use-session-panels";
import {
  SessionViewContext,
  useSessionViewShown,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";

type Binding = {
  model: SessionPanelModel;
  anchor: HTMLDivElement | null;
  isShown: boolean;
  isActive: boolean;
  chatTarget: TerminalChatTarget | null;
};
type Surface = {
  key: string;
  viewId: string;
  container: HTMLDivElement;
  bindings: Map<string, Binding>;
};
type SurfaceSnapshot = {
  key: string;
  container: HTMLDivElement;
  model: SessionPanelModel;
  isVisible: boolean;
  isInteractive: boolean;
  focusRequest: number;
  chatTarget: TerminalChatTarget | null;
};
type Host = ReturnType<typeof createHost>;
const TerminalHostContext = createContext<Host | null>(null);

/** Views of one task share terminal roots. Moving a root keeps xterm and its transport. */
export function SessionTerminalHost({
  viewIds,
  children,
}: {
  viewIds: readonly string[];
  children: ReactNode;
}) {
  const parking = useRef<HTMLDivElement>(null);
  const [host] = useState(() => createHost(parking));
  const surfaces = useSyncExternalStore(host.subscribe, host.read, host.read);
  useLayoutEffect(() => host.prune(new Set(viewIds)), [host, viewIds]);
  return (
    <TerminalHostContext value={host}>
      {children}
      <div hidden ref={parking} />
      {surfaces.map((surface) => (
        <TerminalSurfacePortal key={surface.key} surface={surface} />
      ))}
    </TerminalHostContext>
  );
}

export function SessionTerminalSurface({ model }: { model: SessionPanelModel }) {
  const host = useContext(TerminalHostContext);
  const view = useContext(SessionViewContext);
  const isShown = useSessionViewShown();
  const chatTarget = useComposerTerminalTarget();
  const viewId = view?.id ?? null;
  const anchor = useRef<HTMLDivElement | null>(null);
  const scope = model.terminals.scopeKey;
  const key = scope === null ? null : `${scope}:${model.panel}`;
  const bind = useCallback(
    (node: HTMLDivElement | null) => {
      anchor.current = node;
      if (host && key && viewId) host.place(key, viewId, node);
    },
    [host, key, viewId],
  );
  useLayoutEffect(() => {
    if (host && view)
      host.update(key, view.id, {
        model,
        anchor: anchor.current,
        isShown,
        isActive: view.isActive,
        chatTarget,
      });
  }, [chatTarget, host, isShown, key, model, view]);
  if (!host || !view) {
    const isVisible = isShown && model.isVisible;
    const isInteractive = view?.isActive ?? true;
    return (
      <TerminalLayer
        terminals={model.terminals}
        mounts={model.terminalMounts}
        activeKey={model.activeTerminalKey}
        isVisible={isVisible}
        isInteractive={isInteractive}
        focusRequest={isShown && isInteractive ? model.focusRequest : 0}
        tabIdBase={model.tabIdBase}
        chatTarget={isVisible && isInteractive ? chatTarget : null}
      />
    );
  }
  // The anchor and its moved root add no box, so only the terminal layer can cover panel content.
  return <div ref={bind} className="contents" data-terminal-anchor />;
}

// The host keeps an unchanged surface, so a change to one view renders only its terminals.
const TerminalSurfacePortal = memo(function TerminalSurfacePortal({
  surface: { container, model, isVisible, isInteractive, focusRequest, chatTarget },
}: {
  surface: SurfaceSnapshot;
}) {
  // oxlint-disable-next-line architecture/require-page-occluder -- A terminal surface sits in its panel slot. It is not an overlay.
  return createPortal(
    <Tabs value={model.selectedTabId ?? ""} className="contents">
      <TerminalLayer
        terminals={model.terminals}
        mounts={model.terminalMounts.filter((mount) => mount.scopeKey === model.terminals.scopeKey)}
        activeKey={model.activeTerminalKey}
        isVisible={isVisible}
        isInteractive={isInteractive}
        focusRequest={focusRequest}
        tabIdBase={model.tabIdBase}
        chatTarget={chatTarget}
      />
    </Tabs>,
    container,
  );
});

function createHost(parking: RefObject<HTMLDivElement | null>) {
  const entries = new Map<string, Surface>();
  const listeners = new Set<() => void>();
  let snapshot: SurfaceSnapshot[] = [];
  const move = (entry: Surface) => {
    const binding = entry.bindings.get(entry.viewId);
    const target = binding?.anchor ?? parking.current;
    if (target && entry.container.parentNode !== target) target.appendChild(entry.container);
  };
  const notify = () => {
    const previous = new Map(snapshot.map((surface) => [surface.key, surface]));
    const next = [...entries.values()].map((entry): SurfaceSnapshot => {
      const binding = entry.bindings.get(entry.viewId)!;
      const { model } = binding;
      const isShown = binding.anchor !== null && binding.isShown;
      const isVisible = isShown && model.isVisible;
      const isInteractive = isShown && binding.isActive;
      const focusRequest = isInteractive ? model.focusRequest : 0;
      const chatTarget = isVisible && isInteractive ? binding.chatTarget : null;
      const last = previous.get(entry.key);
      if (
        last?.container === entry.container &&
        last.model === model &&
        last.isVisible === isVisible &&
        last.isInteractive === isInteractive &&
        last.focusRequest === focusRequest &&
        last.chatTarget === chatTarget
      )
        return last;
      return {
        key: entry.key,
        container: entry.container,
        model,
        isVisible,
        isInteractive,
        focusRequest,
        chatTarget,
      };
    });
    if (
      next.length === snapshot.length &&
      next.every((surface, index) => surface === snapshot[index])
    )
      return;
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const dropUnused = () => {
    for (const [key, entry] of entries) {
      if (entry.bindings.size === 0) {
        entries.delete(key);
        entry.container.remove();
      } else {
        if (!entry.bindings.has(entry.viewId)) entry.viewId = [...entry.bindings.keys()].at(-1)!;
        move(entry);
      }
    }
  };
  const host = {
    read: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    place(key: string, viewId: string, anchor: HTMLDivElement | null) {
      const entry = entries.get(key);
      const binding = entry?.bindings.get(viewId);
      if (!entry || !binding || binding.anchor === anchor) return;
      binding.anchor = anchor;
      if (entry.viewId === viewId) {
        move(entry);
        notify();
      }
    },
    update(key: string | null, viewId: string, binding: Binding) {
      const { model, isShown } = binding;
      for (const entry of entries.values()) {
        if (entry.key !== key && entry.bindings.get(viewId)?.model.panel === model.panel)
          entry.bindings.delete(viewId);
      }
      if (key !== null) {
        let entry = entries.get(key);
        if (!entry) {
          const container = document.createElement("div");
          container.className = "contents";
          entry = { key, viewId, container, bindings: new Map() };
          entries.set(key, entry);
        }
        entry.bindings.set(viewId, binding);
        if (isShown) entry.viewId = viewId;
      }
      dropUnused();
      notify();
    },
    prune(viewIds: ReadonlySet<string>) {
      let changed = false;
      for (const entry of entries.values())
        for (const id of entry.bindings.keys()) {
          if (!viewIds.has(id)) {
            entry.bindings.delete(id);
            changed = true;
          }
        }
      if (changed) {
        dropUnused();
        notify();
      }
    },
  };
  return host;
}
