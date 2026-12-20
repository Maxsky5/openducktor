import {
  type AgentSessionHistoryMessage,
  type PublicSessionEntry,
  type ReadSessionInput,
  type ReadSessionMessage,
  type ReadSessionResult,
  SESSION_READ_MAX_RESULT_BYTES,
  type SessionMessageSender,
  splitMessageSender,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { parentCanAnswer } from "../subagents/subagent-input";
import { HostValidationError } from "../../effect/host-errors";

/** A message with text, at its position from 0. Its sender and text are read only for a page. */
type ReadableMessage = {
  position: number;
  message: Extract<AgentSessionHistoryMessage, { role: "user" | "assistant" }>;
};

/** A message of a page, its position for the paging fields, and its ID for a cut of its text. */
type PageMessage = { position: number; messageId: string; message: ReadSessionMessage };

/** Room for the note and the position fields of a result. */
const RESULT_OVERHEAD_BYTES = 400;

const jsonBytes = (value: ReadSessionMessage | Pick<ReadSessionResult, "session" | "messages">) =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

const senderOf = (message: Extract<AgentSessionHistoryMessage, { role: "user" }>) => {
  const split = splitMessageSender(message.text);
  if (split) {
    const sender: SessionMessageSender =
      split.sender.kind === "session"
        ? { kind: "session", title: split.sender.displayName, link: split.sender.link }
        : split.sender;
    return { sender, text: split.rest };
  }
  const sender: SessionMessageSender = message.origin
    ? { kind: "automation", name: message.origin.name }
    : { kind: "user" };
  return { sender, text: message.text };
};

/** The user and assistant messages with text, oldest first, at positions from 0. */
const readableMessages = (history: readonly AgentSessionHistoryMessage[]): ReadableMessage[] => {
  const messages: ReadableMessage[] = [];
  for (const message of history) {
    if (message.role === "system" || message.text.trim().length === 0) continue;
    if (
      message.role === "assistant" &&
      message.questionRequest &&
      !parentCanAnswer(message.questionRequest)
    )
      continue;
    messages.push({ position: messages.length, message });
  }
  return messages;
};

/**
 * A message of the page from `offset`, cut at `maxChars`. A user message keeps the text that the
 * agent got, and its sender note becomes `sender`. A cut message names where its rest starts.
 */
const cutText = (
  { position, message }: ReadableMessage,
  offset: number,
  maxChars: number,
): PageMessage => {
  const { sender, text: fullText } =
    message.role === "assistant"
      ? { sender: { kind: "agent" } satisfies SessionMessageSender, text: message.text }
      : senderOf(message);
  const end = offset + maxChars;
  const cut: ReadSessionMessage = {
    sender,
    createdAt: message.timestamp,
    text: fullText.slice(offset, end),
  };
  if (end < fullText.length) {
    cut.messageId = message.messageId;
    cut.nextTextOffset = end;
  }
  return { position, messageId: message.messageId, message: cut };
};

/** Leaves out the messages farthest from the reading start, then cuts one large message. */
const fitPage = (
  session: PublicSessionEntry,
  messages: readonly PageMessage[],
  direction: "forward" | "backward",
  /** Where the text of the messages starts in their full text. */
  textOffset = 0,
) => {
  const kept = [...messages];
  // Each message adds its JSON and a comma, so a dropped message subtracts its own size.
  const sizes = kept.map(({ message }) => jsonBytes(message) + 1);
  const baseBytes = jsonBytes({ session, messages: [] }) + RESULT_OVERHEAD_BYTES;
  let bytes = baseBytes + sizes.reduce((total, size) => total + size, 0);
  let omitted = 0;
  while (kept.length > 1 && bytes > SESSION_READ_MAX_RESULT_BYTES) {
    if (direction === "backward") {
      kept.shift();
      bytes -= sizes.shift() ?? 0;
    } else {
      kept.pop();
      bytes -= sizes.pop() ?? 0;
    }
    omitted += 1;
  }
  const only = kept[0];
  if (only && bytes > SESSION_READ_MAX_RESULT_BYTES) {
    let text = only.message.text;
    while (
      text.length > 0 &&
      baseBytes + jsonBytes({ ...only.message, text }) > SESSION_READ_MAX_RESULT_BYTES
    )
      text = text.slice(0, Math.floor(text.length * 0.8));
    kept[0] = {
      ...only,
      message: {
        ...only.message,
        text,
        messageId: only.messageId,
        nextTextOffset: textOffset + text.length,
      },
    };
  }
  const notes: string[] = [];
  if (omitted > 0)
    notes.push(
      direction === "backward"
        ? `The size limit left out ${omitted} older messages. Read them with beforePosition.`
        : `The size limit left out ${omitted} newer messages. Read them with afterPosition.`,
    );
  if (kept.some(({ message }) => message.nextTextOffset !== undefined))
    notes.push(
      "Some messages are cut. Read the rest with messageId and textOffset=nextTextOffset.",
    );
  return { messages: kept, note: notes.length > 0 ? notes.join(" ") : null };
};

/** The result of a page, with the positions that read the pages around it. */
const pageResult = (
  session: PublicSessionEntry,
  page: ReturnType<typeof fitPage>,
  total: number,
): ReadSessionResult => {
  const first = page.messages[0];
  const last = page.messages.at(-1);
  const result: ReadSessionResult = {
    session,
    messages: page.messages.map(({ message }) => message),
    beforePosition: first && first.position > 0 ? first.position : null,
    afterPosition: last && last.position < total - 1 ? last.position : null,
  };
  if (page.note !== null) result.note = page.note;
  return result;
};

/**
 * One page of a session: the newest messages, an older page before `beforePosition`, a newer page
 * after `afterPosition`, or the rest of one cut message. The result stays within
 * `SESSION_READ_MAX_RESULT_BYTES`, and a note tells what it left out.
 */
export const readSessionPage = (
  session: PublicSessionEntry,
  history: readonly AgentSessionHistoryMessage[],
  input: Omit<ReadSessionInput, "workspaceId" | "session">,
): Effect.Effect<ReadSessionResult, HostValidationError> =>
  Effect.gen(function* () {
    const messages = readableMessages(history);
    const total = messages.length;
    if (input.messageId !== undefined) {
      const message = messages.find(({ message: { messageId } }) => messageId === input.messageId);
      if (!message)
        return yield* new HostValidationError({
          field: "messageId",
          message: `Session ${session.title} has no message ${input.messageId}. Pass the messageId of a cut message.`,
        });
      const textOffset = input.textOffset ?? 0;
      const page = fitPage(
        session,
        [cutText(message, textOffset, input.maxCharsPerMessage)],
        "backward",
        textOffset,
      );
      return pageResult(session, page, total);
    }
    const forward = input.afterPosition !== undefined;
    let selected: ReadableMessage[];
    if (input.afterPosition !== undefined) {
      const start = input.afterPosition + 1;
      selected = messages.slice(start, start + input.limit);
    } else {
      const end = Math.min(input.beforePosition ?? total, total);
      selected = messages.slice(Math.max(0, end - input.limit), end);
    }
    const page = fitPage(
      session,
      selected.map((message) => cutText(message, 0, input.maxCharsPerMessage)),
      forward ? "forward" : "backward",
    );
    return pageResult(session, page, total);
  });
