import "../../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { formatSessionLink } from "@openducktor/contracts";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import {
  sessionDirectoryWorkspaceConnection,
  sessionEntryFixture,
} from "../../test-support/session-directory-fixtures";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import type {
  AgentChatTranscriptModel,
  AgentChatTranscriptRow,
} from "./agent-chat-transcript-model";
import {
  messageSessionReferences,
  useTranscriptSessionGate,
} from "./transcript-session-references";

const CHAT = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-1" };
const OTHER = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-2" };
const LATER = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-3" };

const message = (overrides: Partial<AgentChatMessage> & Pick<AgentChatMessage, "id">) => ({
  role: "assistant" as const,
  content: "",
  timestamp: "2026-12-01T00:00:00Z",
  ...overrides,
});

const sendCall = (id: string, session: string, output?: string): AgentChatMessage =>
  message({
    id,
    role: "tool",
    content: output ?? "",
    meta: {
      kind: "tool",
      partId: `part-${id}`,
      callId: `call-${id}`,
      tool: "openducktor_odt_send_session_message",
      toolType: "generic",
      status: "running",
      input: { session, message: "Hi" },
    },
  });

const row = (value: AgentChatMessage): AgentChatTranscriptRow => ({
  kind: "message",
  key: value.id,
  message: value,
});

const model = (rows: AgentChatTranscriptRow[]): AgentChatTranscriptModel => ({
  rows,
  turnAnchors: [{ key: "turn-1", startRow: 0, endRowExclusive: rows.length }],
  userMessageAnchors: [],
  hasAttachmentMessages: false,
  lastUserMessageKey: null,
  activeStreamingAssistantMessageId: null,
});

const PLAIN = row(message({ id: "plain", content: "No session here." }));
const LINKED_MESSAGE = message({ id: "linked", content: `Ask ${formatSessionLink(CHAT)}.` });
const LINKED = row(LINKED_MESSAGE);
const SENT = row(sendCall("sent", "chat:c-2"));

const renderGate = (initial: AgentChatTranscriptModel) => {
  const connection = sessionDirectoryWorkspaceConnection("ws-1", [
    sessionEntryFixture(CHAT, "Login decision"),
    sessionEntryFixture(OTHER, "Queue receiver"),
    sessionEntryFixture(LATER, "Release plan"),
  ]);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
  );
  return renderHook(
    ({ value }: { value: AgentChatTranscriptModel }) =>
      useTranscriptSessionGate({
        model: value,
        workspaceId: "ws-1",
        loadKey: "session-1",
      }),
    { wrapper, initialProps: { value: initial } },
  );
};

describe("transcript session gate", () => {
  test("reads the sessions that a message shows as chips, not the text of a tool result", () => {
    expect(messageSessionReferences(LINKED_MESSAGE, "ws-1")).toEqual([CHAT]);
    const inlineCode = message({
      id: "inline-code",
      content: `Check \`${formatSessionLink(CHAT)}\`.\n\n\`\`\`\n${formatSessionLink(LATER)}\n\`\`\``,
    });
    expect(messageSessionReferences(inlineCode, "ws-1")).toEqual([CHAT]);
    const sent = sendCall("listed", "chat:c-2", `Listed ${formatSessionLink(LATER)}`);
    expect(messageSessionReferences(sent, "ws-1")).toEqual([
      { kind: "workspace", workspaceSessionId: "c-2", workspaceId: "ws-1" },
    ]);
  });

  test("shows the first rows together once the sessions of their chips load", async () => {
    const hook = renderGate(model([PLAIN, LINKED, SENT]));
    expect(hook.result.current.waiting).toBe(true);
    expect(hook.result.current.model.rows).toEqual([]);
    expect(hook.result.current.model.turnAnchors).toEqual([]);

    await waitFor(() => expect(hook.result.current.model.rows).toHaveLength(3));
    expect(hook.result.current.waiting).toBe(false);
  });

  test("adds a later row once its session loads, and keeps the rows that show", async () => {
    const hook = renderGate(model([PLAIN, LINKED]));
    await waitFor(() => expect(hook.result.current.model.rows).toHaveLength(2));

    const later = row(message({ id: "later", content: formatSessionLink(LATER) }));
    hook.rerender({ value: model([PLAIN, LINKED, later]) });
    expect(hook.result.current.model.rows.map(({ key }) => key)).toEqual(["plain", "linked"]);
    expect(hook.result.current.model.turnAnchors).toEqual([
      { key: "turn-1", startRow: 0, endRowExclusive: 2 },
    ]);
    expect(hook.result.current.waiting).toBe(false);

    await waitFor(() => expect(hook.result.current.model.rows).toHaveLength(3));
  });

  test("keeps already-shown rows visible when an earlier page prepends an unready session reference", async () => {
    const hook = renderGate(model([PLAIN, LINKED]));
    await waitFor(() => expect(hook.result.current.model.rows).toHaveLength(2));

    const earlier = row(message({ id: "earlier", content: formatSessionLink(LATER) }));
    hook.rerender({ value: model([earlier, PLAIN, LINKED]) });

    // Already-shown rows must stay visible without flashing a skeleton while `earlier` loads.
    expect(hook.result.current.waiting).toBe(false);
    expect(hook.result.current.model.rows.map(({ key }) => key)).toEqual(["plain", "linked"]);

    await waitFor(() => expect(hook.result.current.model.rows).toHaveLength(3));
    expect(hook.result.current.model.rows.map(({ key }) => key)).toEqual([
      "earlier",
      "plain",
      "linked",
    ]);
  });
});
