import type { AgentSkillReference, AgentUserMessageDisplayPart } from "@openducktor/core";
import type { AgentChatMessage, SessionMessagesState } from "../../types/agent-orchestrator";
import {
  getSessionMessagesSingleChange,
  recordDerivedSessionMessagesSingleChange,
} from "../agent-orchestrator/support/messages";
import type { AgentChatTranscriptSession } from "./agent-chat-transcript.types";

const REFERENCE_START_BOUNDARY_PATTERN = /[\s([{"']/u;
const REFERENCE_END_BOUNDARY_PATTERN = /[\s,.;!?)}\]}"']/u;
const EMPTY_REVISION_KEYS: readonly string[] = [];

type SkillMention = Extract<AgentUserMessageDisplayPart, { kind: "skill_mention" }>;
type SkillToken = { skill: AgentSkillReference; value: string };
type MessageProjection = { message: AgentChatMessage; revisionKeys: string[] };
type StateProjection = {
  messages: SessionMessagesState | null;
  revisionKeys: readonly string[];
};
type CatalogCache = {
  tokens: SkillToken[];
  messages: WeakMap<AgentChatMessage, MessageProjection>;
  states: WeakMap<SessionMessagesState, StateProjection>;
};

const catalogs = new WeakMap<readonly AgentSkillReference[], CatalogCache>();

/** Keep unchanged message objects so streaming updates can reuse transcript rows. */
export const withClaudeSkillMentions = (
  session: AgentChatTranscriptSession,
  skills: readonly AgentSkillReference[],
): AgentChatTranscriptSession => {
  if (session.runtimeKind !== "claude" || skills.length === 0) {
    return session;
  }

  let catalog = catalogs.get(skills);
  if (!catalog) {
    catalog = {
      tokens: skills
        .map((skill) => ({ skill, value: `/${skill.name}` }))
        .sort((left, right) => right.value.length - left.value.length),
      messages: new WeakMap(),
      states: new WeakMap(),
    };
    catalogs.set(skills, catalog);
  }

  const cachedState = catalog.states.get(session.messages);
  if (cachedState !== undefined) {
    return cachedState.messages ? { ...session, messages: cachedState.messages } : session;
  }

  const singleChange = getSessionMessagesSingleChange(session.messages);
  if (singleChange !== null) {
    const previousState = catalog.states.get(singleChange.parent);
    const changedMessage = session.messages.items[singleChange.index];
    const previousMessage = singleChange.parent.items[singleChange.index];
    if (
      previousState !== undefined &&
      changedMessage !== undefined &&
      changedMessage.role !== "user" &&
      previousMessage?.role !== "user"
    ) {
      if (previousState.messages === null) {
        catalog.states.set(session.messages, previousState);
        return session;
      }
      const nextItems = previousState.messages.items.slice();
      nextItems[singleChange.index] = changedMessage;
      let version = session.messages.version;
      for (let index = 0; index < previousState.revisionKeys.length; index += 1) {
        version = hashText(version, previousState.revisionKeys[index]!);
      }
      const projectedMessages: SessionMessagesState = {
        ...session.messages,
        items: nextItems,
        version,
      };
      recordDerivedSessionMessagesSingleChange(
        previousState.messages,
        projectedMessages,
        singleChange.index,
      );
      catalog.states.set(session.messages, {
        messages: projectedMessages,
        revisionKeys: previousState.revisionKeys,
      });
      return { ...session, messages: projectedMessages };
    }
  }

  let nextItems: AgentChatMessage[] | null = null;
  let version = session.messages.version;
  let revisionKeys: string[] | null = null;
  const sourceItems = session.messages.items;
  for (let index = 0; index < sourceItems.length; index += 1) {
    const message = sourceItems[index]!;
    if (message.role !== "user") {
      continue;
    }
    const projection = projectMessage(message, catalog);
    if (projection.message === message) {
      continue;
    }
    if (nextItems === null) {
      nextItems = sourceItems.slice();
      revisionKeys = [];
    }
    nextItems[index] = projection.message;
    for (const key of projection.revisionKeys) {
      version = hashText(version, key);
      revisionKeys!.push(key);
    }
  }

  if (nextItems === null) {
    catalog.states.set(session.messages, {
      messages: null,
      revisionKeys: EMPTY_REVISION_KEYS,
    });
    return session;
  }

  const projectedMessages: SessionMessagesState = {
    ...session.messages,
    items: nextItems,
    version,
  };
  catalog.states.set(session.messages, {
    messages: projectedMessages,
    revisionKeys: revisionKeys ?? EMPTY_REVISION_KEYS,
  });
  return {
    ...session,
    messages: projectedMessages,
  };
};

const projectMessage = (message: AgentChatMessage, catalog: CatalogCache): MessageProjection => {
  const cached = catalog.messages.get(message);
  if (cached) return cached;

  const mentions = readSkillMentions(message, catalog.tokens);
  const projection: MessageProjection = { message, revisionKeys: [] };
  if (mentions.length > 0 && message.meta?.kind === "user") {
    projection.message = {
      ...message,
      meta: { ...message.meta, parts: [...(message.meta.parts ?? []), ...mentions] },
    };
    projection.revisionKeys = mentions.map((mention) => {
      // Cache the skill hash so streaming updates do not hash its metadata again.
      const skillHash = hashText(
        0,
        JSON.stringify([
          mention.skill.id,
          mention.skill.name,
          mention.skill.path,
          mention.skill.title,
          mention.skill.displayName,
          mention.skill.description,
          mention.skill.color,
        ]),
      );
      return `${message.id}:${mention.skill.id}:${mention.sourceText?.start}:${mention.sourceText?.end}:${skillHash}`;
    });
  }
  catalog.messages.set(message, projection);
  return projection;
};

const readSkillMentions = (
  message: AgentChatMessage,
  tokens: readonly SkillToken[],
): SkillMention[] => {
  if (message.role !== "user" || message.meta?.kind !== "user") {
    return [];
  }

  const existingRanges: { start: number; end: number }[] = [];
  for (const part of message.meta.parts ?? []) {
    if (
      (part.kind === "file_reference" ||
        part.kind === "skill_mention" ||
        part.kind === "subagent_reference") &&
      part.sourceText
    ) {
      existingRanges.push({
        start: part.sourceText.start,
        end: part.sourceText.end,
      });
    }
  }
  const mentions: SkillMention[] = [];

  for (let start = 0; start < message.content.length; start += 1) {
    if (message.content[start] !== "/" || !hasStartBoundary(message.content, start)) {
      continue;
    }
    const match = tokens.find(({ value }) => {
      const end = start + value.length;
      return message.content.startsWith(value, start) && hasEndBoundary(message.content, end);
    });
    if (!match) {
      continue;
    }
    const end = start + match.value.length;
    const overlapsExistingRange = existingRanges.some(
      (range) => start < range.end && end > range.start,
    );
    if (!overlapsExistingRange) {
      mentions.push({
        kind: "skill_mention",
        skill: match.skill,
        sourceText: {
          value: match.value,
          start,
          end,
        },
      });
    }
    start = end - 1;
  }

  return mentions;
};

const hasStartBoundary = (text: string, start: number): boolean =>
  start === 0 || REFERENCE_START_BOUNDARY_PATTERN.test(text[start - 1] ?? "");

const hasEndBoundary = (text: string, end: number): boolean =>
  end === text.length || REFERENCE_END_BOUNDARY_PATTERN.test(text[end] ?? "");

const hashText = (seed: number, value: string): number => {
  let hash = seed;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return hash;
};
