import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import type { ReactNode } from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render as renderView, screen } from "@testing-library/react";
import { useChatPendingItems } from "@openducktor/frontend-core/sessions/composer/use-chat-pending-items";
import { createAgentStudioChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import { createWorkspaceSessionChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/workspace-session-chat-draft";
import { toInlineCommentDraftOwnerKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import type { InlineCommentOwner } from "@openducktor/frontend-core/drafts/inline-comment-owner";
import type { AgentChatComposerModel } from "./agent-chat.types";
import { VISIBLE_APP } from "@openducktor/frontend-core/test-support/app-visibility-fake";
import { AgentChatComposer } from "./agent-chat-composer-test-helpers";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToSerializedText } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { buildModel } from "./agent-chat-composer-test-helpers";
import { typeIntoComposer } from "./composer-editor/composer-editor.test-support";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createMemoryClientStorage } from "@openducktor/frontend-core/platform/client-storage";

const openConnections = new Set<ClientConnection>();

const render = (element: ReactNode, connection: ClientConnection) =>
  renderView(element, {
    wrapper: ({ children }) => <QueryProvider connection={connection}>{children}</QueryProvider>,
  });

describe("AgentChatComposer review comments", () => {
  afterEach(async () => {
    for (const connection of openConnections) await connection.dispose();
    openConnections.clear();
  });

  test.each([
    ["task", "accepted"],
    ["task", "rejected"],
    ["task", "rejected-newer"],
    ["workspace_session", "accepted"],
    ["workspace_session", "rejected"],
    ["workspace_session", "rejected-newer"],
  ] as const)(
    "settles %s comments and the original composer draft after %s",
    async (kind, outcome) => {
      const storage = createMemoryClientStorage();
      const connection = createTestClientConnection({
        storage,
        stageAttachment: async () => "/tmp/brief.pdf",
        scheduleTask: () => () => {},
      });
      openConnections.add(connection);
      const { chat: chatDrafts, inlineComments } = connection.drafts;
      const owner: InlineCommentOwner =
        kind === "task"
          ? { kind, workspaceId: "workspace-repo", taskId: "task-1" }
          : { kind, workspaceId: "workspace-repo", sessionId: "chat-1" };
      const ownerKey = toInlineCommentDraftOwnerKey(owner);
      if (!ownerKey) throw new Error("Expected comment owner");
      const persistence =
        kind === "task"
          ? createAgentStudioChatDraftPersistence({
              drafts: chatDrafts,
              workspaceId: "workspace-repo",
              taskId: "task-1",
              session: {
                runnerId: TEST_RUNNER_ID,
                runtimeKind: "opencode",
                externalSessionId: "native-1",
                workingDirectory: "/repo",
              },
            })
          : createWorkspaceSessionChatDraftPersistence(chatDrafts, "workspace-repo", "chat-1");
      if (!persistence) throw new Error("Expected draft persistence");
      const originalDraft = {
        segments: [createTextSegment("Original text")],
        attachments: [
          createComposerAttachment(
            {
              name: "brief.pdf",
              kind: "pdf",
              mime: "application/pdf",
              file: new File(["pdf"], "brief.pdf", { type: "application/pdf" }),
            },
            "pdf-1",
          ),
        ],
      };
      persistence.set(originalDraft);
      inlineComments.getState().addDraft(ownerKey, {
        filePath: "src/a.ts",
        diffScope: "uncommitted",
        startLine: 2,
        endLine: 2,
        side: "new",
        text: "Review instruction",
        codeContext: [{ lineNumber: 2, text: "new code", isSelected: true }],
      });
      const acceptance = Promise.withResolvers<boolean>();
      const send = mock((_draft: AgentChatComposerDraft) => acceptance.promise);
      function CommentComposer({ selectedOwner }: { selectedOwner: InlineCommentOwner }) {
        const review = useChatPendingItems({
          commentOwner: selectedOwner,
          citationOwner: null,
          onSend: send,
          // The test page never hides.
          visibility: VISIBLE_APP,
        });
        const selectedPersistence =
          selectedOwner === owner
            ? persistence
            : createWorkspaceSessionChatDraftPersistence(
                chatDrafts,
                "workspace-repo",
                "other-chat",
              );
        if (!selectedPersistence) throw new Error("Expected selected draft persistence");
        const model: AgentChatComposerModel = buildModel({
          draftScope: { key: selectedPersistence.targetKey, persistence: selectedPersistence },
          delivery: { onSend: review.onSend, pendingSendItems: review.pendingSendItems },
          modelControls: {
            selectedModelDescriptor: catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", {
              contextWindow: 200_000,
              outputLimit: 8_192,
              attachmentSupport: { image: false, audio: false, video: false, pdf: true },
            }),
          },
        });
        return <AgentChatComposer model={model} />;
      }
      const view = render(<CommentComposer selectedOwner={owner} />, connection);
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
      expect(send).toHaveBeenCalledTimes(1);
      const sent = send.mock.calls[0]?.[0];
      if (!sent) throw new Error("Expected submitted draft");
      expect(draftToSerializedText(sent)).toContain("Original text");
      expect(draftToSerializedText(sent).split("## Git Diff Comments")).toHaveLength(2);
      expect(sent.attachments?.[0]?.id).toBe("pdf-1");
      if (outcome === "rejected-newer") typeIntoComposer(view.container, "Newer original edit");
      const otherOwner: InlineCommentOwner = {
        kind: "workspace_session",
        workspaceId: "workspace-repo",
        sessionId: "other-chat",
      };
      view.rerender(<CommentComposer selectedOwner={otherOwner} />);
      typeIntoComposer(view.container, "Other chat text");
      await act(async () => acceptance.resolve(outcome === "accepted"));
      expect(inlineComments.getState().draftsByOwner[ownerKey]?.[0]?.status ?? "cleared").toBe(
        outcome === "accepted" ? "cleared" : "pending",
      );
      expect(view.container.textContent).toContain("Other chat text");
      view.rerender(<CommentComposer selectedOwner={owner} />);
      const restoredText = draftToSerializedText(persistence.hydrate());
      expect(restoredText).toBe(
        {
          accepted: "",
          rejected: "Original text",
          "rejected-newer": "Original text\n\nNewer original edit",
        }[outcome],
      );
      expect(restoredText).not.toContain("Git Diff Comments");
      if (outcome !== "accepted") expect(persistence.hydrate().attachments?.[0]?.id).toBe("pdf-1");
      view.unmount();
    },
  );
});
