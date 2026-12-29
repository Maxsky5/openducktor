import { extractCodexTokenUsageTotals } from "../codex-app-server-transcript";
import type { CodexCanonicalStreamPartEvent, CodexMappingResult } from "../codex-canonical-events";
import { emptyCodexMappingResult } from "../codex-canonical-events";
import type { CodexEventMapper } from "../codex-event-mapper";
import { CODEX_USAGE_LIMIT_MESSAGE, isCodexUsageLimitTurn } from "../codex-usage-limit";

export const lifecycleMapper: CodexEventMapper = {
  name: "lifecycle",
  fromLive(input, ctx): CodexMappingResult {
    if (input.kind !== "notification" || input.notification.method !== "turn/completed") {
      return emptyCodexMappingResult();
    }
    const { turn } = input.notification.params;
    const status = turn.status;
    const events: CodexMappingResult["events"] = [];

    if (isCodexUsageLimitTurn(turn)) {
      events.push({
        ...ctx,
        kind: "turn_error",
        messageId: turn.id,
        message: turn.error?.message ?? CODEX_USAGE_LIMIT_MESSAGE,
        usageLimit: ctx.usageLimit ?? {},
      });
    } else if (status === "failed") {
      events.push({
        ...ctx,
        kind: "session_error",
        message: turn.error?.message ?? "Codex turn failed.",
      });
    }

    if (status === "inProgress") {
      throw new Error(`Codex reported turn '${turn.id}' as completed while it is in progress.`);
    }
    events.push({ ...ctx, kind: "session_idle", turnOutcome: status });

    return {
      handled: true,
      events,
    };
  },
  fromThreadItem: emptyCodexMappingResult,
};

export const compactionMapper: CodexEventMapper = {
  name: "compaction",
  fromLive(input, ctx): CodexMappingResult {
    if (input.kind === "item_started" && input.item.type === "contextCompaction") {
      return {
        handled: true,
        events: [
          {
            ...ctx,
            kind: "session_compaction_started",
            messageId: input.item.id,
            message: "Session compaction started.",
          },
        ],
      };
    }

    if (input.kind === "item_completed") {
      return this.fromThreadItem({ item: input.item }, ctx);
    }

    return emptyCodexMappingResult();
  },
  fromThreadItem(input, ctx): CodexMappingResult {
    if (input.item.type !== "contextCompaction") {
      return emptyCodexMappingResult();
    }

    return {
      handled: true,
      events: [
        {
          ...ctx,
          kind: "session_compacted",
          messageId: input.item.id,
          message: "Session compacted.",
        },
      ],
    };
  },
};

export const tokenUsageMapper: CodexEventMapper = {
  name: "token_usage",
  fromLive(input, ctx): CodexMappingResult {
    if (
      input.kind !== "notification" ||
      input.notification.method !== "thread/tokenUsage/updated"
    ) {
      return emptyCodexMappingResult();
    }
    const tokenUsage = extractCodexTokenUsageTotals(input.notification.params);
    if (!tokenUsage) {
      return emptyCodexMappingResult();
    }
    const messageId = ctx.turnId ?? ctx.threadId;
    const part: Extract<CodexCanonicalStreamPartEvent["part"], { kind: "step" }> = {
      kind: "step",
      messageId,
      partId: `${messageId}-token-usage`,
      phase: "finish",
      totalTokens: tokenUsage.totalTokens,
    };
    if (tokenUsage.contextWindow !== undefined) {
      part.contextWindow = tokenUsage.contextWindow;
    }
    return {
      handled: true,
      events: [{ ...ctx, kind: "stream_part", part }],
    };
  },
  fromThreadItem: emptyCodexMappingResult,
};
