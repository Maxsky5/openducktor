import type { CodexMappingContext, CodexMappingResult } from "../codex-canonical-events";
import { emptyCodexMappingResult } from "../codex-canonical-events";
import type { CodexEventMapper, CodexTimedThreadItem } from "../codex-event-mapper";
import { codexSubagentPartsFromItem } from "../codex-subagent-items";
import type { CodexSubagentLinkState } from "../codex-subagent-link-state";

type CodexSubagentItem = Extract<
  CodexTimedThreadItem,
  { type: "collabAgentToolCall" | "subAgentActivity" }
>;

const subagentEvents = (
  item: CodexSubagentItem,
  ctx: CodexMappingContext,
  linkState: CodexSubagentLinkState,
): CodexMappingResult => {
  const parts = codexSubagentPartsFromItem(item, ctx, linkState);
  if (parts.length === 0) {
    if (item.type === "subAgentActivity") {
      return { handled: true, events: [] };
    }
    return emptyCodexMappingResult();
  }
  return {
    handled: true,
    events: parts.map((part) => ({ ...ctx, kind: "stream_part", part })),
  };
};

const isSubagentItem = (item: CodexTimedThreadItem): item is CodexSubagentItem =>
  item.type === "subAgentActivity" || item.type === "collabAgentToolCall";

export const createSubagentMapper = (linkState: CodexSubagentLinkState): CodexEventMapper => ({
  name: "subagent",
  fromLive(input, ctx): CodexMappingResult {
    if (input.kind !== "item_completed" && input.kind !== "item_started") {
      return emptyCodexMappingResult();
    }
    if (!isSubagentItem(input.item)) {
      return emptyCodexMappingResult();
    }
    return subagentEvents(input.item, ctx, linkState);
  },
  fromThreadItem(input, ctx): CodexMappingResult {
    if (!isSubagentItem(input.item)) {
      return emptyCodexMappingResult();
    }
    return subagentEvents(input.item, ctx, linkState);
  },
});
