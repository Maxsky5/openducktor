import { createMemoryDraftPersistence } from "@openducktor/frontend-core/test-support/memory-draft-persistence";
import { expect, mock, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentChatComposer, buildModel } from "./agent-chat-composer-test-helpers";
import {
  composerText,
  getEditorRoot,
  typeIntoComposer,
} from "./composer-editor/composer-editor.test-support";

test("a canceled handoff gives the focus back to the composer and keeps its draft", () => {
  const cancel = mock(() => true);
  const model = buildModel({
    draftScope: { key: "draft", persistence: createMemoryDraftPersistence() },
    delivery: {
      handoff: {
        send: async () => true,
        enabled: true,
        identity: null,
        selection: undefined,
        blocked: false,
        waitingForLocalDraft: false,
        releaseLocalDraft: () => {},
        acceptedLink: undefined,
        acceptedModel: undefined,
        committedLink: undefined,
        notice: {
          direction: { from: "codex", to: "claude" },
          destinationModel: "Sonnet",
          title: "Handoff pending",
          details: "Send shares earlier messages with the destination.",
          cancel,
          check: null,
        },
      },
    },
  });
  const { container } = render(<AgentChatComposer model={model} />, { wrapper: QueryProvider });
  typeIntoComposer(container, "My draft");
  const button = screen.getByRole("button", { name: "Cancel handoff" });
  act(() => button.focus());
  fireEvent.click(button);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(getEditorRoot(container).contains(document.activeElement)).toBe(true);
  expect(composerText(container)).toBe("My draft");
});
