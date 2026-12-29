import type { CodexAppServerThreadItem } from "@openducktor/contracts";
import { toStreamPart } from "../codex-app-server-transcript";
import type { CodexMappingContext, CodexMappingResult } from "../codex-canonical-events";
import { emptyCodexMappingResult } from "../codex-canonical-events";
import type { CodexEventMapper, CodexTimedThreadItem } from "../codex-event-mapper";
import type { CodexToolTimingOptions } from "../codex-tool-timing";

const streamPartEvents = (
  ctx: CodexMappingContext,
  item: CodexTimedThreadItem,
  timingOptions?: CodexToolTimingOptions,
): CodexMappingResult => ({
  handled: true,
  events: toStreamPart(item, item.id, timingOptions).map((part) => ({
    ...ctx,
    kind: "stream_part",
    part,
  })),
});

const streamPartMapper = (
  name: string,
  itemType: CodexAppServerThreadItem["type"],
): CodexEventMapper => ({
  name,
  fromLive(input, ctx): CodexMappingResult {
    if (input.kind !== "item_completed" && input.kind !== "item_started") {
      return emptyCodexMappingResult();
    }
    if (input.item.type !== itemType) {
      return emptyCodexMappingResult();
    }
    return streamPartEvents(ctx, input.item, {
      running: input.kind === "item_started",
    });
  },
  fromThreadItem(input, ctx): CodexMappingResult {
    if (input.item.type !== itemType) {
      return emptyCodexMappingResult();
    }
    return streamPartEvents(ctx, input.item, {
      running:
        (itemType === "sleep" ||
          itemType === "reasoning" ||
          (input.item.type === "commandExecution" && input.item.status === "inProgress")) &&
        input.turn?.status === "inProgress" &&
        input.item.completedAtMs == null,
    });
  },
});

export const fileChangeMapper: CodexEventMapper = {
  ...streamPartMapper("file_change", "fileChange"),
  fromLive(input, ctx): CodexMappingResult {
    if (
      (input.kind === "item_started" || input.kind === "item_completed") &&
      input.item.type === "fileChange" &&
      (input.kind === "item_completed" || input.item.changes.length > 0)
    ) {
      return streamPartEvents(ctx, input.item);
    }
    if (
      input.kind !== "notification" ||
      input.notification.method !== "item/fileChange/patchUpdated"
    ) {
      return emptyCodexMappingResult();
    }

    const { changes, itemId } = input.notification.params;
    if (changes.length === 0) {
      return emptyCodexMappingResult();
    }

    return streamPartEvents(ctx, {
      type: "fileChange",
      id: itemId,
      changes,
      status: "inProgress",
    });
  },
};

export const sleepMapper = streamPartMapper("sleep", "sleep");
export const reasoningMapper = streamPartMapper("reasoning", "reasoning");
export const planMapper = streamPartMapper("plan", "plan");
export const commandToolMapper = streamPartMapper("command_tool", "commandExecution");
export const mcpToolMapper = streamPartMapper("mcp_tool", "mcpToolCall");
export const webSearchMapper = streamPartMapper("web_search", "webSearch");
export const imageViewMapper = streamPartMapper("image_view", "imageView");
export const collabToolMapper = streamPartMapper("collab_tool", "collabAgentToolCall");
export const dynamicToolMapper = streamPartMapper("dynamic_tool", "dynamicToolCall");
