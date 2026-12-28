import { imageGenerationMapper } from "./image-generation";
import type { CodexEventMapper } from "../codex-event-mapper";
import type { CodexSubagentLinkState } from "../codex-subagent-link-state";
import { compactionMapper, lifecycleMapper, tokenUsageMapper } from "./lifecycle";
import { assistantMessageMapper, userMessageMapper } from "./messages";
import {
  collabToolMapper,
  commandToolMapper,
  dynamicToolMapper,
  fileChangeMapper,
  imageViewMapper,
  mcpToolMapper,
  planMapper,
  reasoningMapper,
  sleepMapper,
  webSearchMapper,
} from "./stream-parts";
import { createSubagentMapper } from "./subagents";
import { createTodoMapper } from "./todo";

export const createCodexEventMappers = (subagents: CodexSubagentLinkState): CodexEventMapper[] => [
  compactionMapper,
  lifecycleMapper,
  tokenUsageMapper,
  createTodoMapper(),
  userMessageMapper,
  assistantMessageMapper,
  imageGenerationMapper,
  reasoningMapper,
  sleepMapper,
  planMapper,
  commandToolMapper,
  fileChangeMapper,
  mcpToolMapper,
  webSearchMapper,
  imageViewMapper,
  createSubagentMapper(subagents),
  collabToolMapper,
  dynamicToolMapper,
];
