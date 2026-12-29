import { afterEach, describe, expect, test } from "bun:test";
import { createTextSegment } from "../drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "../drafts/agent-chat-composer-message-parts";
import { AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES } from "../drafts/agent-chat-draft-storage";
import { createMemoryClientStorage } from "../platform/client-storage";
import { runnersListQueryOptions } from "../queries/runners";
import { TEST_RUNNER_ID, testRunnersList } from "../test-support/runner-fixture";
import { createFeedbackFake } from "../test-support/feedback-fake";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import type { ClientConnection } from "./client-connection";
import { createClientConnection } from "./create-client-connection";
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
  test("discovery recovery restores only the embedded runner's drafts and preserves newer edits", async () => {
    const storage = createMemoryClientStorage();
    const session = {
      workspaceId: "workspace",
      workingDirectory: "/repo",
      runtimeKind: "opencode",
    } as const;
    for (const externalSessionId of ["saved", "edited"]) {
      storage.setItem(
        `openducktor:agent-chat:draft:v2:workspace:${externalSessionId}|opencode|%2Frepo`,
        JSON.stringify({
          version: 2,
          ...session,
          externalSessionId,
          taskId: "task-1",
          updatedAt: new Date().toISOString(),
          draft: draftOf("Saved before upgrade"),
        }),
      );
    }
    const local = { ...session, externalSessionId: "saved", runnerId: TEST_RUNNER_ID };
    const edited = { ...local, externalSessionId: "edited" };
    const remote = { ...local, runnerId: crypto.randomUUID() };
    const unregistered = { ...local, runnerId: crypto.randomUUID() };
    const list = testRunnersList();
    list.runners.push({ ...list.runners[0]!, runnerId: remote.runnerId, kind: "remote" });
    let offline = true;
    const connection = createTestClientConnection({
      storage,
      scheduleTask: () => () => {},
      client: {
        runnersList: async () => {
          if (offline) throw new Error("Cannot list runners");
          return list;
        },
      },
    });
    connections.push(connection);
    const {
      queryClient,
      drafts: { chat },
    } = connection;
    await queryClient.prefetchQuery(runnersListQueryOptions());
    const waiting = chat.hydrate(local, "task-1");
    expect(draftHasMeaningfulContent(waiting)).toBe(false);
    // The composer reads the same snapshot until discovery or a user edit changes it.
    expect(chat.hydrate(local, "task-1")).toBe(waiting);
    chat.hydrate(edited, "task-1");
    chat.set(edited, "task-1", draftOf("New content"));

    offline = false;
    await queryClient.fetchQuery(runnersListQueryOptions());
    expect(draftHasMeaningfulContent(chat.hydrate(unregistered, "task-1"))).toBe(false);
    expect(chat.readVersion(unregistered)).not.toBeNull();
    expect(draftHasMeaningfulContent(chat.hydrate(remote, "task-1"))).toBe(false);
    expect(chat.hydrate(local, "task-1")).toEqual(draftOf("Saved before upgrade"));
    expect(chat.hydrate(edited, "task-1")).toEqual(draftOf("New content"));
    await connection.saveDrafts();

    const reopened = createTestClientConnection({ storage });
    connections.push(reopened);
    await reopened.queryClient.fetchQuery(runnersListQueryOptions());
    expect(reopened.drafts.chat.hydrate(edited, "task-1")).toEqual(draftOf("New content"));
  });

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
    // The app reads the runner list before it shows a draft.
    connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, testRunnersList());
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
