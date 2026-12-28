import type { CodexAppServerThreadItem } from "@openducktor/contracts";
import { codexItemTypeMatches, toStreamPart } from "../codex-app-server-transcript";
import type {
  CodexCanonicalStreamPartEvent,
  CodexMappingContext,
  CodexMappingResult,
} from "../codex-canonical-events";
import { emptyCodexMappingResult } from "../codex-canonical-events";
import type { CodexEventMapper } from "../codex-event-mapper";
import { noCodexMapperState, type CodexTimedThreadItem } from "../codex-event-mapper";
import type { CodexToolTimingOptions } from "../codex-tool-timing";

const streamPartEvents = (
  name: string,
  ctx: CodexMappingContext,
  item: CodexTimedThreadItem,
  messageId: string,
  timestamp?: string,
  timingOptions?: CodexToolTimingOptions,
): CodexMappingResult => ({
  handled: true,
  events: toStreamPart(item, messageId, timingOptions).map((part) => {
    const eventTimestamp = ctx.timestamp ?? timestamp;
    const event: CodexCanonicalStreamPartEvent = {
      kind: "stream_part",
      source: ctx.source,
      mapper: name,
      threadId: ctx.threadId,
      part,
    };
    if (ctx.turnId) {
      event.turnId = ctx.turnId;
    }
    if (eventTimestamp) {
      event.timestamp = eventTimestamp;
    }
    return event;
  }),
});

const streamPartMapper = (
  name: string,
  itemType: CodexAppServerThreadItem["type"],
): CodexEventMapper => ({
  name,
  createState: noCodexMapperState,
  fromLive(input, ctx): CodexMappingResult {
    if (input.kind !== "item_completed" && input.kind !== "item_started") {
      return emptyCodexMappingResult();
    }
    if (!codexItemTypeMatches(input.item, itemType)) {
      return emptyCodexMappingResult();
    }
    const itemId = input.item.id;
    return streamPartEvents(name, ctx, input.item, itemId, undefined, {
      running: input.kind === "item_started",
    });
  },
  fromThreadItem(input, ctx): CodexMappingResult {
    if (!codexItemTypeMatches(input.item, itemType)) {
      return emptyCodexMappingResult();
    }
    const itemId = input.item.id;
    return streamPartEvents(name, ctx, input.item, itemId, input.timestamp, {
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
      return streamPartEvents(this.name, ctx, input.item, input.item.id);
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

    return streamPartEvents(
      this.name,
      ctx,
      {
        type: "fileChange",
        id: itemId,
        changes,
        status: "inProgress",
      },
      itemId,
    );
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
