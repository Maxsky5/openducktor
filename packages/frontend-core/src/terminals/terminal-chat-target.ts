import { useLayoutEffect, useMemo, useRef } from "react";
import { fnv1a32 } from "../lib/fnv1a";
import type { TerminalExcerpt } from "./terminal-excerpt";

export type TerminalChatTarget = Readonly<{
  bindingKey: string;
  appendExcerpt: (excerpt: TerminalExcerpt) => boolean;
}>;

/** The draft that gets the excerpts. `insert` returns false when the draft cannot take one. */
export type TerminalChatDraftWriter = Readonly<{
  targetKey: string;
  insert: (excerpt: TerminalExcerpt) => boolean;
}>;

/**
 * Derives a compact, deterministic binding key for a terminal-to-chat destination so WebView and
 * desktop adapters never pass unbounded raw storage keys across channels.
 */
export const createTerminalChatBindingKey = (parts: readonly string[]): string => {
  const joined = parts.map((part) => `${part.length}:${part}`).join("|");
  return `chat-${fnv1a32(joined)}-${fnv1a32(joined, 0x9e3779b1)}`;
};

/**
 * Builds a live-checked terminal-to-chat target shared by desktop and mobile views. Revalidates
 * editability and target key identity on every append before mutating the destination draft.
 */
export function useGuardedTerminalChatTarget({
  bindingKey,
  draftWriter,
  enabled,
  onAppended,
}: {
  bindingKey: string | null;
  draftWriter: TerminalChatDraftWriter | null;
  enabled: boolean;
  onAppended?: () => void;
}): TerminalChatTarget | null {
  const targetKey = draftWriter?.targetKey ?? null;
  const latestRef = useRef({
    enabled,
    bindingKey,
    targetKey,
    draftWriter,
    onAppended,
  });
  useLayoutEffect(() => {
    latestRef.current = {
      enabled,
      bindingKey,
      targetKey,
      draftWriter,
      onAppended,
    };
  }, [bindingKey, draftWriter, enabled, onAppended, targetKey]);

  return useMemo<TerminalChatTarget | null>(() => {
    if (!enabled || !bindingKey || !targetKey) return null;
    return {
      bindingKey,
      appendExcerpt: (excerpt) => {
        const current = latestRef.current;
        if (
          !current.enabled ||
          current.bindingKey !== bindingKey ||
          current.targetKey !== targetKey ||
          !current.draftWriter
        ) {
          return false;
        }
        const inserted = current.draftWriter.insert(excerpt);
        if (inserted) current.onAppended?.();
        return inserted;
      },
    };
  }, [bindingKey, enabled, targetKey]);
}
