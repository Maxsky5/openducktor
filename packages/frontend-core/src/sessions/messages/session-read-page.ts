import {
  ODT_READ_SESSION_TOOL_NAME,
  parseSessionLink,
  type ReadSessionMessage,
  readSessionResultSchema,
} from "@openducktor/contracts";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { TOOLS_SENDER_NAME } from "./agent-chat-user-message-content";
import { formatTime } from "./message-formatting";
import { readOdtToolName } from "./odt-tool-call";
import type { SessionToolTarget } from "./session-tool-call";
import { parseToolOutput } from "./tool-output-utils";

/** Who wrote a message of a read session: the user, its agent, an automation, or another agent. */
export type SessionReadSender =
  | { kind: "user" | "agent" | "automation" | "tools"; label: string }
  /** Another agent sent the message from its session, which shows as a chip. */
  | { kind: "session"; label: string; target: SessionToolTarget };

/** One message of a read session, as the tool details show it. */
export type SessionReadMessage = {
  key: string;
  sender: SessionReadSender;
  /** The clock time of the message. */
  time: string;
  /** The Markdown text that the agent got. */
  text: string;
  /** The host cut the text. The agent can read the rest. */
  isCut: boolean;
};

/** The messages that a read of a session got, oldest first, and what stays to read. */
export type SessionReadPage = {
  messages: SessionReadMessage[];
  /** The session has messages before this page. */
  hasEarlier: boolean;
  /** The session has messages after this page. */
  hasLater: boolean;
};

export const SESSION_READ_CUT_NOTE = "Text shortened. The agent can read the rest.";

const readSender = ({ sender }: ReadSessionMessage): SessionReadSender => {
  switch (sender.kind) {
    case "user":
      return { kind: "user", label: "User" };
    case "agent":
      return { kind: "agent", label: "Agent" };
    case "automation":
      return { kind: "automation", label: sender.name };
    case "tools":
      return { kind: "tools", label: TOOLS_SENDER_NAME };
    case "session":
      return {
        kind: "session",
        label: sender.title,
        target: {
          address: parseSessionLink(sender.link),
          sessionId: null,
          label: sender.title,
          title: sender.title,
        },
      };
  }
};

const pages = new WeakMap<ToolMeta, SessionReadPage | null>();

/** The page of a completed read of a session, or null for another call or an unreadable output. */
export const readSessionReadPage = (meta: ToolMeta): SessionReadPage | null => {
  if (readOdtToolName(meta.tool) !== ODT_READ_SESSION_TOOL_NAME) return null;
  const known = pages.get(meta);
  if (known !== undefined) return known;
  const result = parseToolOutput(readSessionResultSchema, meta.output);
  const page = result
    ? {
        // A read names only a cut message, so the list keys each message by its place.
        messages: result.messages.map((message, index) => ({
          key: `${index}:${message.createdAt}`,
          sender: readSender(message),
          time: formatTime(message.createdAt),
          text: message.text,
          isCut: message.nextTextOffset !== undefined,
        })),
        hasEarlier: result.beforePosition !== null,
        hasLater: result.afterPosition !== null,
      }
    : null;
  pages.set(meta, page);
  return page;
};
