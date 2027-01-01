import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { QueryProvider } from "@/test-utils/query-provider";
import type { ReactNode } from "react";
import { describe, expect, mock, spyOn, test } from "bun:test";
import { DEFAULT_CHAT_SETTINGS, type AgentMessageSubmitMode } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { fireEvent, render as renderView, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { isApplePlatform } from "@/lib/device-platform";
import { type AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToSerializedText } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import {
  AgentChatComposer,
  attachFile,
  buildModel,
  getEditorRoot,
  queueModel,
  steeredIds,
  typeIntoComposer,
  patchModel,
} from "./agent-chat-composer-test-helpers";
import type { AgentChatMessageQueueAction } from "@openducktor/frontend-core/sessions/send/agent-chat.types";

const render = (element: ReactNode) => renderView(element, { wrapper: QueryProvider });

const pressAlternateShortcut = (container: HTMLElement): void => {
  fireEvent.keyDown(getEditorRoot(container), {
    key: "Enter",
    ...(isApplePlatform() ? { metaKey: true } : { ctrlKey: true }),
  });
};

// The table in agent-chat-steering.test.ts covers each steering rule. These tests cover how the
// composer applies the rules.
describe("AgentChatComposer steering", () => {
  test.each([false, true])(
    "steers an attachment using the running model with default steering %s",
    async (steerMessagesByDefault) => {
      const pdfModel: AgentModelCatalog["models"][number] = catalogModel(
        "openai",
        "OpenAI",
        "gpt-5",
        "GPT-5",
        { attachmentSupport: { image: false, audio: false, video: false, pdf: true } },
      );
      const onSend = mock(
        async (_draft: AgentChatComposerDraft, _mode: AgentMessageSubmitMode) => true,
      );
      const { container } = render(
        <AgentChatComposer
          settings={{ ...DEFAULT_CHAT_SETTINGS, steerMessagesByDefault }}
          model={buildModel({
            activity: { isSessionWorking: true },
            delivery: { runningTurnModel: pdfModel, onSend },
            modelControls: {
              selectedModelDescriptor: {
                ...pdfModel,
                id: "openai/gpt-text",
                modelId: "gpt-text",
                attachmentSupport: { image: false, audio: false, video: false, pdf: false },
              },
            },
          })}
        />,
      );
      attachFile(container, new File(["pdf"], "brief.pdf", { type: "application/pdf" }));
      await screen.findByTitle("brief.pdf");
      typeIntoComposer(container, "see the brief");
      if (steerMessagesByDefault) {
        expect(screen.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(
          false,
        );
        fireEvent.click(screen.getByRole("button", { name: "Send message" }));
      } else {
        pressAlternateShortcut(container);
      }

      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1), { timeout: 300 });
      const [draft, mode] = onSend.mock.calls[0] ?? [];
      expect(mode).toBe("steer");
      expect(draft ? draftToSerializedText(draft) : null).toBe("see the brief");
      expect(draft?.attachments?.map((attachment) => attachment.name)).toEqual(["brief.pdf"]);
    },
  );

  const OLD_RUNTIME = "OpenCode 1.0.0 cannot steer running work.";
  const RUNNING_COMMAND = "A slash command cannot join running work.";
  const blockedText = { text: "change course", steerBlockedReason: OLD_RUNTIME };
  const blockedGoal = { text: "/goal finish the tests", typedGoalIsCommand: true };
  test.each([
    { ...blockedText, reason: OLD_RUNTIME, steerMessagesByDefault: false },
    { ...blockedText, reason: OLD_RUNTIME, steerMessagesByDefault: true },
    { ...blockedGoal, reason: RUNNING_COMMAND, steerMessagesByDefault: false },
    { ...blockedGoal, reason: RUNNING_COMMAND, steerMessagesByDefault: true },
  ])(
    "keeps the blocked steer draft $text with default steering $steerMessagesByDefault",
    ({ text, reason, steerMessagesByDefault, ...delivery }) => {
      const onSend = mock(async () => true);
      const failure = spyOn(toast, "error").mockImplementation(() => "failure");
      const { container, unmount } = render(
        <AgentChatComposer
          settings={{ ...DEFAULT_CHAT_SETTINGS, steerMessagesByDefault }}
          model={buildModel({
            activity: { isSessionWorking: true },
            delivery: { ...delivery, onSend },
          })}
        />,
      );
      try {
        typeIntoComposer(container, text);
        if (steerMessagesByDefault) fireEvent.keyDown(getEditorRoot(container), { key: "Enter" });
        else pressAlternateShortcut(container);
        expect(failure).toHaveBeenCalledWith("Cannot steer this message", {
          description: reason,
        });
        expect(onSend).not.toHaveBeenCalled();
        expect(getEditorRoot(container).textContent).toBe(text);
      } finally {
        unmount();
        failure.mockRestore();
      }
    },
  );

  test("scrolls the transcript to its end before the message goes out", () => {
    const calls: string[] = [];
    const { container } = render(
      <AgentChatComposer
        model={buildModel({
          delivery: {
            onSend: async () => {
              calls.push("send");
              return true;
            },
          },
          conversation: {
            readMessages: () => [],
            scrollToBottomOnSend: () => void calls.push("scroll"),
          },
        })}
      />,
    );
    typeIntoComposer(container, "message");
    fireEvent.keyDown(getEditorRoot(container), { key: "Enter" });
    expect(calls).toEqual(["scroll", "send"]);
  });

  test.each([false, true])(
    "maps Enter, Send, and the alternate shortcut with default steering %s",
    async (steerMessagesByDefault) => {
      const onSend = mock(
        async (_draft: AgentChatComposerDraft, _mode: AgentMessageSubmitMode) => true,
      );
      const { container } = render(
        <AgentChatComposer
          settings={{ ...DEFAULT_CHAT_SETTINGS, steerMessagesByDefault }}
          model={buildModel({ activity: { isSessionWorking: true }, delivery: { onSend } })}
        />,
      );
      for (const [index, action] of ["enter", "button", "alternate"].entries()) {
        typeIntoComposer(container, `message ${index}`);
        if (action === "enter") fireEvent.keyDown(getEditorRoot(container), { key: "Enter" });
        else if (action === "button")
          fireEvent.click(screen.getByRole("button", { name: "Send message" }));
        else pressAlternateShortcut(container);
        await waitFor(() => expect(onSend).toHaveBeenCalledTimes(index + 1));
      }
      expect(onSend.mock.calls.map(([, mode]) => mode)).toEqual(
        steerMessagesByDefault ? ["steer", "steer", "default"] : ["default", "default", "steer"],
      );
    },
  );

  test("applies saved settings to an existing draft without remounting", async () => {
    const onSend = mock(
      async (_draft: AgentChatComposerDraft, _mode: AgentMessageSubmitMode) => true,
    );
    const model = buildModel({ activity: { isSessionWorking: true }, delivery: { onSend } });
    const { container, rerender } = render(<AgentChatComposer model={model} />);
    typeIntoComposer(container, "keep this draft");
    rerender(
      <AgentChatComposer
        settings={{ ...DEFAULT_CHAT_SETTINGS, steerMessagesByDefault: true }}
        model={model}
      />,
    );
    expect(getEditorRoot(container).textContent).toBe("keep this draft");
    fireEvent.keyDown(getEditorRoot(container), { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const [draft, mode] = onSend.mock.calls[0]!;
    expect(draftToSerializedText(draft)).toBe("keep this draft");
    expect(mode).toBe("steer");
  });

  test("blocks new messages until settings load while Stop stays available", () => {
    const onSend = mock(async () => true);
    const onStopSession = mock(() => {});
    const { container } = render(
      <AgentChatComposer
        settings={null}
        model={buildModel({
          activity: { isSessionWorking: true, canStopSession: true, onStopSession },
          delivery: { onSend },
        })}
      />,
    );
    typeIntoComposer(container, "keep this draft");
    fireEvent.keyDown(getEditorRoot(container), { key: "Enter" });
    pressAlternateShortcut(container);
    expect(screen.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop session" }));
    expect(onStopSession).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
    expect(getEditorRoot(container).textContent).toBe("keep this draft");
  });

  test("checks a primary steer against the running model and allows the ordinary shortcut", async () => {
    const selectedModel: AgentModelCatalog["models"][number] = catalogModel(
      "openai",
      "OpenAI",
      "pdf",
      "PDF",
      { attachmentSupport: { image: false, audio: false, video: false, pdf: true } },
    );
    const onSend = mock(
      async (_draft: AgentChatComposerDraft, _mode: AgentMessageSubmitMode) => true,
    );
    const failure = spyOn(toast, "error").mockImplementation(() => "failure");
    const { container, unmount } = render(
      <AgentChatComposer
        settings={{ ...DEFAULT_CHAT_SETTINGS, steerMessagesByDefault: true }}
        model={buildModel({
          activity: { isSessionWorking: true },
          delivery: {
            runningTurnModel: {
              ...selectedModel,
              attachmentSupport: { image: false, audio: false, video: false, pdf: false },
            },
            onSend,
          },
          modelControls: { selectedModelDescriptor: selectedModel },
        })}
      />,
    );
    try {
      attachFile(container, new File(["pdf"], "brief.pdf", { type: "application/pdf" }));
      await screen.findByTitle("brief.pdf");
      typeIntoComposer(container, "read the brief");
      expect(screen.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(
        true,
      );
      fireEvent.keyDown(getEditorRoot(container), { key: "Enter" });
      expect(onSend).not.toHaveBeenCalled();
      expect(failure).toHaveBeenCalledWith("Cannot steer this message", {
        description: "brief.pdf: The model of the running turn does not support pdf attachments.",
      });
      expect(getEditorRoot(container).textContent).toBe("read the brief");
      pressAlternateShortcut(container);
      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      expect(onSend.mock.calls[0]?.[1]).toBe("default");
    } finally {
      unmount();
      failure.mockRestore();
    }
  });

  // use-steer-queued-messages.test.ts covers the order and the stop rules of a steer run.
  test.each([false, true])(
    "steers the queued messages from an empty composer with default steering %s",
    async (steerMessagesByDefault) => {
      const onSend = mock(async () => true);
      const onAction = mock(async (_action: AgentChatMessageQueueAction) => {});
      const { container } = render(
        <AgentChatComposer
          settings={{ ...DEFAULT_CHAT_SETTINGS, steerMessagesByDefault }}
          model={patchModel(queueModel(["a", "b"], onAction), { delivery: { onSend } })}
        />,
      );
      if (steerMessagesByDefault) fireEvent.keyDown(getEditorRoot(container), { key: "Enter" });
      else pressAlternateShortcut(container);
      await waitFor(() => expect(onAction).toHaveBeenCalledTimes(2));
      expect(steeredIds(onAction)).toEqual(["submission-a", "submission-b"]);
      expect(onSend).not.toHaveBeenCalled();
    },
  );

  test("steers no queued message before settings load", () => {
    const onSend = mock(async () => true);
    const onAction = mock(async () => {});
    const { container } = render(
      <AgentChatComposer
        settings={null}
        model={patchModel(queueModel(["a"], onAction), { delivery: { onSend } })}
      />,
    );
    pressAlternateShortcut(container);
    expect(onAction).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  test("queues nothing with the queue key in an empty composer", () => {
    const onSend = mock(async () => true);
    const onAction = mock(async () => {});
    const { container } = render(
      <AgentChatComposer
        model={patchModel(queueModel(["a"], onAction), { delivery: { onSend } })}
      />,
    );
    fireEvent.keyDown(getEditorRoot(container), { key: "Enter" });
    expect(onAction).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  test("steers pending review comments instead of the queue", async () => {
    const onSend = mock(
      async (_draft: AgentChatComposerDraft, _mode: AgentMessageSubmitMode) => true,
    );
    const onAction = mock(async () => {});
    const { container } = render(
      <AgentChatComposer
        model={patchModel(queueModel(["a"], onAction), {
          delivery: {
            onSend,
            pendingSendItems: [
              { key: "review_comments", count: 1, accessibleLabel: "1 pending review comment" },
            ],
          },
        })}
      />,
    );
    pressAlternateShortcut(container);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[1]).toBe("steer");
    expect(onAction).not.toHaveBeenCalled();
  });
});
