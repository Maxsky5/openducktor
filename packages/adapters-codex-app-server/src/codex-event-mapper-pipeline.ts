import type {
  CodexCanonicalEvent,
  CodexMappingContext,
  CodexMappingResult,
} from "./codex-canonical-events";
import type { CodexEventMapper, CodexLiveInput, CodexThreadItemInput } from "./codex-event-mapper";
import { CodexSubagentLinkState } from "./codex-subagent-link-state";
import { createCodexEventMappers } from "./event-mappers";

export type CodexEventMapperPipeline = {
  runLive(input: CodexLiveInput, ctx: CodexMappingContext): CodexCanonicalEvent[];
  runThreadItem(input: CodexThreadItemInput, ctx: CodexMappingContext): CodexCanonicalEvent[];
};

const eventsOfFirstHandled = (
  mappers: CodexEventMapper[],
  run: (mapper: CodexEventMapper) => CodexMappingResult,
): CodexCanonicalEvent[] => {
  for (const mapper of mappers) {
    const result = run(mapper);
    if (result.handled) {
      return result.events;
    }
  }
  return [];
};

export const createCodexEventMapperPipeline = (
  mappers: CodexEventMapper[] = createCodexEventMappers(new CodexSubagentLinkState()),
): CodexEventMapperPipeline => ({
  runLive: (input, ctx) => eventsOfFirstHandled(mappers, (mapper) => mapper.fromLive(input, ctx)),
  runThreadItem: (input, ctx) =>
    eventsOfFirstHandled(mappers, (mapper) => mapper.fromThreadItem(input, ctx)),
});
