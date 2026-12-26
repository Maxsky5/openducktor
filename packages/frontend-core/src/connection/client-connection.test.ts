import { afterEach, describe, expect, test } from "bun:test";
import { createTextSegment } from "../drafts/agent-chat-composer-draft";
import { AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES } from "../drafts/agent-chat-draft-storage";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { createFeedbackFake } from "../test-support/feedback-fake";
import { createMemoryClientStorage } from "../platform/client-storage";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { type ClientConnection, createClientConnection } from "./client-connection";
import { createClientQueryClient } from "./client-query-client";

const identity = { workspaceId: "workspace", workspaceSessionId: "chat-1" };
const draftOf = (text: string) => ({
  segments: [createTextSegment(text, "text-1")],
  attachments: [],
});

const connections: ClientConnection[] = [];
const openConnection = () => {
  const feedback = createFeedbackFake();
  const connection = createTestClientConnection({ feedback, scheduleTask: () => () => {} });
  connections.push(connection);
  return { connection, feedback };
};

afterEach(async () => {
  for (const connection of connections) connection.drafts.chat.clear(identity);
  await Promise.all(connections.splice(0).map((connection) => connection.dispose()));
});

describe("client connection chat drafts", () => {
  test("tells the user on each save that a long draft is not kept", async () => {
    const { connection, feedback } = openConnection();
    const long = "x".repeat(AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES);

    connection.drafts.chat.set(identity, null, draftOf(long));
    await connection.drafts.chat.flush(identity);
    connection.drafts.chat.set(identity, null, draftOf(`${long}y`));
    await connection.drafts.chat.flush(identity);

    const warnings = feedback.shownOf("warning");
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.message).toBe("Draft too long to save");
    expect(warnings[0]?.options?.description).toBe(
      "The app does not save drafts over 20 KB. Shorten the draft or send it before you close the app.",
    );
    // Both saves use one message ID, so the second message replaces the first.
    expect(warnings[1]?.options?.id).toBe(warnings[0]?.options?.id);
    expect(connection.drafts.chat.hydrate(identity, null)).toEqual(draftOf(`${long}y`));
  });

  test("saves a draft under the limit without a message", async () => {
    const { connection, feedback } = openConnection();

    connection.drafts.chat.set(identity, null, draftOf("Short draft"));
    await connection.drafts.chat.flush(identity);

    expect(feedback.shown).toEqual([]);
  });
});

describe("client connection session drafts", () => {
  const disposeWithTerminal = async (saveDraftsOnDispose: boolean) => {
    const released: string[] = [];
    const connection = createClientConnection({
      host: createTestHostConnection({
        client: {
          workspaceSessionDraftRelease: async ({ sessionId }) => {
            released.push(sessionId);
            return true;
          },
        },
      }),
      queryClient: createClientQueryClient(),
      storage: createMemoryClientStorage(),
      feedback: createFeedbackFake(),
      stageAttachment: async () => "/staged/file",
      saveDraftsOnDispose,
      forgetSessionDraftPanels: () => {},
    });
    const drafts = connection.drafts.newWorkspaceSessions;
    const withTerminal = drafts.createDraft("workspace");
    drafts.createDraft("workspace");
    drafts.setToolItems(withTerminal.id, "terminal", new Set(["terminal-1"]));
    const starting = drafts.createDraft("workspace");
    drafts.setToolItems(starting.id, "terminal", new Set(["terminal-2"]));
    connection.startupAttempts.begin({
      origin: {
        workspaceId: "workspace",
        runnerId: TEST_RUNNER_ID,
        scope: { kind: "workspace", draftId: starting.id },
      },
      label: "Ship it",
      presentation: "inline",
    });
    await connection.dispose();
    return { released, ids: [withTerminal.id, starting.id] };
  };

  test("closes the tools of the drafts that a client does not keep, also of a starting draft", async () => {
    const { released, ids } = await disposeWithTerminal(false);
    expect(released).toEqual(ids);
  });

  test("keeps the tools of the drafts that a client saves", async () => {
    expect((await disposeWithTerminal(true)).released).toEqual([]);
  });
});
