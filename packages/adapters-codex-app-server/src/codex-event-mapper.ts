import type { CodexMappingContext, CodexMappingResult } from "./codex-canonical-events";
import type {
  AgentImageGenerationPart,
  CodexAppServerThreadItem,
  CodexAppServerTurn,
} from "@openducktor/contracts";
import type { CodexNotificationRecord } from "./types";

/** A thread item with the times that Codex recorded or that its live notifications gave. */
export type CodexTimedThreadItem = CodexAppServerThreadItem;

export type CodexLiveInput =
  | { kind: "notification"; notification: CodexNotificationRecord }
  | {
      kind: "item_started";
      item: CodexTimedThreadItem;
      preparedImageGeneration?: AgentImageGenerationPart | undefined;
    }
  | {
      kind: "item_completed";
      item: CodexTimedThreadItem;
      preparedImageGeneration?: AgentImageGenerationPart | undefined;
    };

export type CodexThreadItemInput = {
  item: CodexTimedThreadItem;
  turn?: CodexAppServerTurn;
  isFinalAgentMessage?: boolean;
  preparedImageGeneration?: AgentImageGenerationPart;
};

export type CodexEventMapper = {
  readonly name: string;
  fromLive(input: CodexLiveInput, ctx: CodexMappingContext): CodexMappingResult;
  fromThreadItem(input: CodexThreadItemInput, ctx: CodexMappingContext): CodexMappingResult;
};
