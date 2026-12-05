import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { getClientConnectionId } from "@openducktor/frontend-core/lib/per-connection";
import type { TerminalChatTarget } from "@openducktor/frontend-core/terminals/terminal-chat-target";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  use,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

type ComposerTerminalTargetStore = {
  read: () => TerminalChatTarget | null;
  subscribe: (listener: () => void) => () => void;
  publish: (owner: symbol, target: TerminalChatTarget | null) => void;
  setDisabled: (disabled: boolean) => void;
};

type ComposerTerminalTargetChannel = Readonly<{
  connectionId: number;
  store: ComposerTerminalTargetStore;
}>;

const createComposerTerminalTargetStore = (): ComposerTerminalTargetStore => {
  const targetsByOwner = new Map<symbol, TerminalChatTarget>();
  let disabled = false;
  let published: TerminalChatTarget | null = null;
  const listeners = new Set<() => void>();

  const latestTarget = (): TerminalChatTarget | null => {
    if (disabled) return null;
    let latest: TerminalChatTarget | null = null;
    for (const target of targetsByOwner.values()) {
      latest = target;
    }
    return latest;
  };

  const sync = (): void => {
    const next = latestTarget();
    if (next === published) return;
    published = next;
    for (const listener of listeners) listener();
  };

  return {
    read: () => published,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish: (owner, target) => {
      if (target === null) {
        if (!targetsByOwner.delete(owner)) return;
      } else {
        if (targetsByOwner.get(owner) === target) return;
        targetsByOwner.delete(owner);
        targetsByOwner.set(owner, target);
      }
      sync();
    },
    setDisabled: (nextDisabled) => {
      if (disabled === nextDisabled) return;
      disabled = nextDisabled;
      sync();
    },
  };
};

const ComposerTerminalTargetContext = createContext<ComposerTerminalTargetChannel | null>(null);

const NO_SUBSCRIBE = (): (() => void) => () => {};
const READ_NULL = (): TerminalChatTarget | null => null;

/**
 * Provides a session page's composer-to-terminal draft target channel. Pass `disabled` when the
 * composer pane is hidden behind another full-pane view such as a file preview.
 */
export function ComposerTerminalTargetProvider({
  disabled = false,
  children,
}: {
  disabled?: boolean;
  children: ReactNode;
}): ReactElement {
  const connection = useClientConnection();
  const connectionId = getClientConnectionId(connection);
  const [store] = useState(createComposerTerminalTargetStore);

  useLayoutEffect(() => {
    store.setDisabled(disabled);
  }, [disabled, store]);

  const value = useMemo<ComposerTerminalTargetChannel>(
    () => ({ connectionId, store }),
    [connectionId, store],
  );

  return <ComposerTerminalTargetContext value={value}>{children}</ComposerTerminalTargetContext>;
}

/**
 * Returns the surrounding session page's connection ID when the composer is mounted under a
 * `ComposerTerminalTargetProvider`, or `null` for standalone composers without terminal panels.
 */
export const useComposerTerminalTargetConnectionId = (): number | null =>
  use(ComposerTerminalTargetContext)?.connectionId ?? null;

/** Publishes the composer's editable draft target to terminals on the same session page. */
export const usePublishComposerTerminalTarget = (target: TerminalChatTarget | null): void => {
  const channel = use(ComposerTerminalTargetContext);
  const store = channel?.store ?? null;
  const [owner] = useState(() => Symbol("composer-terminal-target-owner"));

  useLayoutEffect(() => {
    if (!store) return;
    store.publish(owner, target);
  }, [owner, store, target]);

  useLayoutEffect(() => {
    if (!store) return;
    return () => store.publish(owner, null);
  }, [owner, store]);
};

/** Reads the editable composer draft target published by the surrounding session page, or null. */
export const useComposerTerminalTarget = (): TerminalChatTarget | null => {
  const store = use(ComposerTerminalTargetContext)?.store ?? null;
  return useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIBE,
    store?.read ?? READ_NULL,
    store?.read ?? READ_NULL,
  );
};
