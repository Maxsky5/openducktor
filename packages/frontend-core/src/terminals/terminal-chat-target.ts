import { useLayoutEffect, useMemo, useRef } from "react";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerFocusTarget,
  insertTerminalExcerptInDraft,
} from "../drafts/agent-chat-composer-draft";
import type { TerminalExcerpt } from "./terminal-excerpt";

export type TerminalChatTarget = Readonly<{
  bindingKey: string;
  appendExcerpt: (excerpt: TerminalExcerpt) => boolean;
}>;

export type TerminalChatDraftWriter = Readonly<{
  targetKey: string;
  updateDraft: (
    updater: (current: AgentChatComposerDraft) => AgentChatComposerDraft | null,
  ) => boolean;
}>;

const fnv1a32 = (input: string, seed: number): string => {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};

/**
 * Derives a compact, deterministic binding key for a terminal-to-chat destination so WebView and
 * desktop adapters never pass unbounded raw storage keys across channels.
 */
export const createTerminalChatBindingKey = (parts: readonly string[]): string => {
  const joined = parts.map((part) => `${part.length}:${part}`).join("|");
  return `chat-${fnv1a32(joined, 0x811c9dc5)}-${fnv1a32(joined, 0x9e3779b1)}`;
};

/**
 * Builds a live-checked terminal-to-chat target shared by desktop and mobile views. Revalidates
 * editability and target key identity on every append before mutating the destination draft.
 */
export function useGuardedTerminalChatTarget({
  bindingKey,
  draftWriter,
  enabled,
  getInsertionTarget,
  onAppended,
}: {
  bindingKey: string | null;
  draftWriter: TerminalChatDraftWriter | null;
  enabled: boolean;
  getInsertionTarget?: () => AgentChatComposerFocusTarget | null;
  onAppended?: (focusTarget: AgentChatComposerFocusTarget | null) => void;
}): TerminalChatTarget | null {
  const targetKey = draftWriter?.targetKey ?? null;
  const latestRef = useRef({
    enabled,
    bindingKey,
    targetKey,
    draftWriter,
    getInsertionTarget,
    onAppended,
  });
  useLayoutEffect(() => {
    latestRef.current = {
      enabled,
      bindingKey,
      targetKey,
      draftWriter,
      getInsertionTarget,
      onAppended,
    };
  }, [bindingKey, draftWriter, enabled, getInsertionTarget, onAppended, targetKey]);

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
        let nextFocusTarget: AgentChatComposerFocusTarget | null = null;
        const insertionTarget = current.getInsertionTarget?.() ?? null;
        const updated = current.draftWriter.updateDraft((latestDraft) => {
          const result = insertTerminalExcerptInDraft(latestDraft, excerpt, insertionTarget);
          if (!result) return null;
          nextFocusTarget = result.focusTarget;
          return result.draft;
        });
        if (updated) {
          current.onAppended?.(nextFocusTarget);
        }
        return updated;
      },
    };
  }, [bindingKey, enabled, targetKey]);
}
