import { expect, test } from "bun:test";
import { createElement } from "react";
import { render, waitFor } from "@testing-library/react";
import { createFeedbackFake } from "@openducktor/frontend-core/test-support/feedback-fake";
import { QueryProvider } from "@/test-utils/query-provider";
import type { FirstMessageComment } from "@openducktor/contracts";
import {
  type AgentChatComposerDraft,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToSerializedText } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { toInlineCommentDraftOwnerKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import {
  type ClientStorage,
  createMemoryClientStorage,
} from "@openducktor/frontend-core/platform/client-storage";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  RetireStartedSessionDrafts,
  retireStartedSessionDraft,
} from "./retire-started-session-drafts";

const WORKSPACE_ID = "ws-1";

/** One page load. The host answers when the launch of the draft ends. */
const loadPage = (storage: ClientStorage) => {
  const answer = Promise.withResolvers<FirstMessageComment[] | null>();
  const connection = createTestClientConnection({
    storage,
    scheduleTask: () => () => {},
    client: { workspaceSessionFirstMessageComments: () => answer.promise },
  });
  return { answer, connection };
};

const textMessage = (text: string): AgentChatComposerDraft => ({
  segments: [createTextSegment(text, "text-1")],
  attachments: [],
});

/** A page that sent the first message and reloads after the host saved the session. */
const reloadDuringStart = async () => {
  const storage = createMemoryClientStorage();
  const { connection: first } = loadPage(storage);
  const { id } = first.drafts.newWorkspaceSessions.createDraft(WORKSPACE_ID);
  const owner = { workspaceId: WORKSPACE_ID, sessionId: id };
  const commentOwner = toInlineCommentDraftOwnerKey({ kind: "workspace_session", ...owner });
  if (commentOwner === null) throw new Error("Expected a comment owner.");
  const firstComments = first.drafts.inlineComments.getState();
  const addComment = (text: string) =>
    firstComments.addDraft(commentOwner, {
      filePath: "README.md",
      diffScope: "uncommitted",
      startLine: 1,
      endLine: 1,
      side: "new",
      text,
      codeContext: [{ lineNumber: 1, text: "# Demo", isSelected: true }],
    });
  const sentComments = [{ id: addComment("Before the send"), text: "Before the send" }];
  first.drafts.newWorkspaceSessions.updateComposer(id, textMessage("Ship it"));
  addComment("During the start");
  await first.dispose();

  const open = () => {
    const { answer, connection } = loadPage(storage);
    const { drafts } = connection;
    const chat = { workspaceId: WORKSPACE_ID, workspaceSessionId: id };
    return {
      connection,
      answer,
      retired: retireStartedSessionDraft(connection, owner),
      isListed: () => drafts.newWorkspaceSessions.getDraft(id) !== null,
      editText: (text: string) => drafts.chat.set(chat, null, textMessage(text)),
      addAttachment: () =>
        drafts.chat.update(chat, null, (current) => ({
          ...current,
          attachments: [
            { id: "image-1", name: "new.png", kind: "image", mime: "image/png", path: "/new.png" },
          ],
        })),
      attachments: () =>
        (drafts.chat.hydrate(chat, null).attachments ?? []).map((attachment) => attachment.name),
      editComment: (from: string, to: string) => {
        const comments = drafts.inlineComments.getState();
        comments.hydrate(commentOwner);
        const comment = comments.getPendingDrafts(commentOwner).find((item) => item.text === from);
        if (!comment) throw new Error(`Expected the comment "${from}".`);
        comments.updateDraft(commentOwner, comment.id, to);
      },
      text: () => draftToSerializedText(drafts.chat.hydrate(chat, null)),
      comments: () => {
        drafts.inlineComments.getState().hydrate(commentOwner);
        return drafts.inlineComments
          .getState()
          .getPendingDrafts(commentOwner)
          .map((comment) => comment.text)
          .sort();
      },
    };
  };
  return { open, sentComments };
};

const BOTH_COMMENTS = ["Before the send", "During the start"];

test("the session has the text and comments until the host confirms the message", async () => {
  const start = await reloadDuringStart();
  const page = start.open();
  expect(page.isListed()).toBe(false);
  expect(page.text()).toBe("Ship it");
  expect(page.comments()).toEqual(BOTH_COMMENTS);

  page.answer.resolve(start.sentComments);
  await page.retired;
  expect(page.text()).toBe("");
  expect(page.comments()).toEqual(["During the start"]);
  await page.connection.dispose();
});

test("a message that the session did not get keeps the text and comments", async () => {
  const start = await reloadDuringStart();
  const page = start.open();
  page.answer.resolve(null);
  await page.retired;
  expect(page.text()).toBe("Ship it");
  expect(page.comments()).toEqual(BOTH_COMMENTS);
  await page.connection.dispose();
  // The text now belongs to the session, so the draft does not come back.
  const next = start.open();
  expect(next.isListed()).toBe(false);
  expect(next.text()).toBe("Ship it");
  await next.connection.dispose();
});

test("a second reload before the answer still clears a sent message", async () => {
  const start = await reloadDuringStart();
  await start.open().connection.dispose();
  const page = start.open();
  expect(page.text()).toBe("Ship it");
  page.answer.resolve(start.sentComments);
  await page.retired;
  expect(page.text()).toBe("");
  expect(page.comments()).toEqual(["During the start"]);
  await page.connection.dispose();
});

test("a text that the user changed after the reload stays", async () => {
  const start = await reloadDuringStart();
  const page = start.open();
  page.editText("Then update the docs");
  page.answer.resolve(start.sentComments);
  await page.retired;
  expect(page.text()).toBe("Then update the docs");
  await page.connection.dispose();
});

test("edits of the recovered message and comments survive a second reload", async () => {
  const start = await reloadDuringStart();
  const first = start.open();
  first.addAttachment();
  first.editComment("Before the send", "Before the send, with a reason");
  await first.connection.drafts.chat.saveAll();
  await first.connection.dispose();

  const page = start.open();
  page.answer.resolve(start.sentComments);
  await page.retired;
  expect(page.text()).toBe("Ship it");
  expect(page.attachments()).toEqual(["new.png"]);
  expect(page.comments()).toEqual(["Before the send, with a reason", "During the start"]);
  await page.connection.dispose();
});

test("a sent message without comments, such as /goal, keeps the comments", async () => {
  const page = (await reloadDuringStart()).open();
  page.answer.resolve([]);
  await page.retired;
  expect(page.text()).toBe("");
  expect(page.comments()).toEqual(BOTH_COMMENTS);
  await page.connection.dispose();
});

test("a failed check tells the user that the recovered message can already be sent", async () => {
  const feedback = createFeedbackFake();
  let draftId = "";
  const connection = createTestClientConnection({
    feedback,
    scheduleTask: () => () => {},
    client: {
      workspaceSessionIdsList: async () => [draftId],
      workspaceSessionFirstMessageComments: async () => {
        throw new Error("The host connection closed.");
      },
    },
  });
  const drafts = connection.drafts.newWorkspaceSessions;
  draftId = drafts.createDraft(WORKSPACE_ID).id;
  drafts.updateComposer(draftId, textMessage("Ship it"));
  const view = render(
    createElement(
      QueryProvider,
      { connection },
      createElement(RetireStartedSessionDrafts, { openWorkspaceIds: [WORKSPACE_ID] }),
    ),
  );
  await waitFor(() =>
    expect(feedback.shownOf("error")).toEqual([
      expect.objectContaining({
        message: "Could not check if your first message was sent",
        options: {
          description:
            "Look for it in the session before you send it again, or reload to check again. The host connection closed.",
        },
      }),
    ]),
  );
  view.unmount();
  await connection.dispose();
});
