import { extname } from "node:path";
import type { CodexAppServerThreadItem } from "@openducktor/contracts";
import type { AgentUserMessagePart } from "@openducktor/core";
import { CODEX_AUDIO_FORMATS } from "./model-catalog";
import { utf8ByteLength } from "./codex-user-input-display";
import {
  CODEX_ASYNC_QUESTION_SKIP_CARRIER,
  type CodexAsyncQuestionReply,
  encodeCodexAsyncQuestionReplies,
  encodeCodexAsyncQuestionSkips,
} from "./codex-async-questions";
import type { CodexUserInput } from "./types";

type CodexUserMessageItem = Extract<CodexAppServerThreadItem, { type: "userMessage" }>;

export const codexUserInputsFromItem = (item: CodexUserMessageItem): CodexUserInput[] =>
  joinCodexLiteralText(item.content);

const emptySkips = encodeCodexAsyncQuestionSkips([]);

export const joinCodexLiteralText = (content: CodexUserInput[]): CodexUserInput[] => {
  const first = content[0];
  if (
    content.length < 2 ||
    first?.type !== "text" ||
    !first.text_elements?.some((element) => element.placeholder === emptySkips)
  )
    return content;
  const inputs: CodexUserInput[] = [];
  for (const part of content) {
    const previous = inputs.at(-1);
    if (
      previous?.type === "text" &&
      previous.text.endsWith("$") &&
      part.type === "text" &&
      !part.text_elements?.length &&
      /^[a-zA-Z0-9_:-]/.test(part.text)
    ) {
      inputs[inputs.length - 1] = { ...previous, text: previous.text + part.text };
    } else inputs.push(part);
  }
  return inputs;
};

const toCodexUserInput = (part: AgentUserMessagePart): CodexUserInput => {
  if (part.kind === "text") {
    return { type: "text", text: part.text, text_elements: [] };
  }
  if (part.kind === "file_reference") {
    return { type: "mention", name: part.file.name, path: part.file.path };
  }
  if (part.kind === "skill_mention") {
    if (part.skill.name.trim().length === 0 || part.skill.path.trim().length === 0) {
      throw new Error("Codex skill references require a non-empty name and path.");
    }
    return { type: "skill", name: part.skill.name, path: part.skill.path };
  }
  if (part.kind === "attachment" && part.attachment.kind === "audio") {
    const { path } = part.attachment;
    if (!CODEX_AUDIO_FORMATS.has(extname(path).toLowerCase())) {
      throw new Error(
        `Codex supports audio files only as ${[...CODEX_AUDIO_FORMATS.keys()].join(", ")}.`,
      );
    }
    return { type: "localAudio", path };
  }
  if (part.kind === "attachment" && part.attachment.kind === "image") {
    return { type: "localImage", path: part.attachment.path };
  }
  throw new Error(`Codex app-server does not support '${part.kind}' user message parts.`);
};

export const toCodexAsyncQuestionReplyInput = (
  replies: readonly CodexAsyncQuestionReply[],
): CodexUserInput => ({
  type: "text",
  text: encodeCodexAsyncQuestionReplies(replies),
  text_elements: [],
});

const wordlikeTextStartPattern = /[\p{L}\p{N}_]/u;

const codexMarkerNeedsTrailingSpaceBefore = (part: AgentUserMessagePart | undefined): boolean => {
  if (!part) {
    return false;
  }
  if (part.kind === "text") {
    const firstCharacter = part.text.at(0);
    return firstCharacter !== undefined && wordlikeTextStartPattern.test(firstCharacter);
  }
  return part.kind === "file_reference" || part.kind === "skill_mention";
};

const toCodexMarkedTextInput = (
  text: string,
  placeholder: string,
  marker = text,
): CodexUserInput => ({
  type: "text",
  text,
  text_elements: [
    {
      byteRange: { start: 0, end: utf8ByteLength(marker) },
      placeholder,
    },
  ],
});

export const toCodexTurnInputList = (
  parts: AgentUserMessagePart[],
  resolvedQuestionRequestIds?: readonly string[],
  verbatim = false,
): CodexUserInput[] => {
  const inputs = parts.flatMap((part, index): CodexUserInput[] => {
    // Codex scans each text input for $skill even when the skill catalog is hidden.
    // Keep the text intact across input boundaries and rejoin it on the native echo.
    if (verbatim && part.kind === "text") {
      return part.text.split(/(?<=\$)(?=[a-zA-Z0-9_:-])/).map((text) => ({
        type: "text",
        text,
        text_elements: [],
      }));
    }
    if (part.kind === "file_reference") {
      const marker = `@${part.file.path}`;
      const placeholder = `@${part.file.name || part.file.path}`;
      const text = codexMarkerNeedsTrailingSpaceBefore(parts[index + 1]) ? `${marker} ` : marker;
      return [toCodexMarkedTextInput(text, placeholder, marker), toCodexUserInput(part)];
    }
    if (part.kind !== "skill_mention") {
      return [toCodexUserInput(part)];
    }
    const marker = `$${part.skill.name}`;
    const text = codexMarkerNeedsTrailingSpaceBefore(parts[index + 1]) ? `${marker} ` : marker;
    return [toCodexMarkedTextInput(text, marker, marker), toCodexUserInput(part)];
  });
  if (resolvedQuestionRequestIds === undefined) return inputs;

  const placeholder = encodeCodexAsyncQuestionSkips(resolvedQuestionRequestIds);
  const textIndex = inputs.findIndex((input) => input.type === "text");
  if (textIndex >= 0) {
    const textInput = inputs[textIndex];
    if (textInput?.type !== "text") return inputs;
    inputs[textIndex] = {
      ...textInput,
      text_elements: [
        ...textInput.text_elements,
        {
          byteRange: {
            start: utf8ByteLength(textInput.text),
            end: utf8ByteLength(textInput.text),
          },
          placeholder,
        },
      ],
    };
    return inputs;
  }

  // Codex stores text elements only on text input, so an image-only message needs a hidden carrier.
  return [
    {
      type: "text",
      text: CODEX_ASYNC_QUESTION_SKIP_CARRIER,
      text_elements: [
        {
          byteRange: {
            start: utf8ByteLength(CODEX_ASYNC_QUESTION_SKIP_CARRIER),
            end: utf8ByteLength(CODEX_ASYNC_QUESTION_SKIP_CARRIER),
          },
          placeholder,
        },
      ],
    },
    ...inputs,
  ];
};

export const assertCodexUserMessagePartsSupported = (parts: AgentUserMessagePart[]): void => {
  void toCodexTurnInputList(parts);
};
