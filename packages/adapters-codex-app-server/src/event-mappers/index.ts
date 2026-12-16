import { imageGenerationMapper } from "./image-generation";
import { registerCodexEventMapper, type RegisteredCodexEventMapper } from "../codex-event-mapper";
import type { CodexSubagentLinkState } from "../codex-subagent-link-state";
import { compactionMapper, deltaMapper, lifecycleMapper, tokenUsageMapper } from "./lifecycle";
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
import { todoMapper } from "./todo";

export { todoMapper } from "./todo";

export const createCodexEventMappers = (
  subagents: CodexSubagentLinkState,
): RegisteredCodexEventMapper[] =>
  [
    compactionMapper,
    lifecycleMapper,
    tokenUsageMapper,
    deltaMapper,
    todoMapper,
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
  ].map(registerCodexEventMapper);
