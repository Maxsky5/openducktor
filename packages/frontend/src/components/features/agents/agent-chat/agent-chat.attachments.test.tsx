import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { QueryProvider } from "@/test-utils/query-provider";
import type { ReactNode } from "react";
import { describe, expect, test } from "bun:test";
import { fireEvent, render as renderView, screen, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import { AgentChatSurface } from "./agent-chat";
import { buildModel as buildComposer } from "./agent-chat-composer-test-helpers";
import {
  buildBaseModel,
  buildSessionTranscript,
  completeThreadModel,
} from "./agent-chat-test-fixtures";
import { buildSession } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";

const render = (element: ReactNode) => renderView(element, { wrapper: QueryProvider });

const buildModel = () => ({
  chatSettings: createChatSettingsFixture(),
  thread: completeThreadModel({
    ...buildBaseModel(),
    transcript: buildSessionTranscript(buildSession({ status: "running" })),
    isSessionWorking: true,
    emptyState: null,
  }),
  composer: {
    ...buildComposer(),
    selectedModelDescriptor: catalogModel("openai", "OpenAI", "gpt-5.3-codex", "GPT-5.3 Codex", {
      variants: ["high"],
      contextWindow: 400_000,
      outputLimit: 128_000,
      attachmentSupport: { image: false, audio: false, video: false, pdf: true },
    }),
  },
});

describe("AgentChatSurface attachments", () => {
  test("clears a file drag when its chat hides and accepts the next drag", () => {
    const model = buildModel();
    const chat = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <AgentChatSurface model={model} />
      </Activity>
    );
    const view = render(chat("visible"));
    const transfer = {
      types: ["Files"],
      files: [new File(["pdf"], "brief.pdf", { type: "application/pdf" })],
    };
    try {
      const target = view.getByTestId("agent-chat-drop-target");
      fireEvent.dragEnter(target, { dataTransfer: transfer });
      expect(view.getByText("Drop files to attach them")).toBeTruthy();
      view.rerender(chat("hidden"));
      fireEvent.dragEnd(window);
      view.rerender(chat("visible"));
      expect(view.queryByText("Drop files to attach them")).toBeNull();
      fireEvent.dragEnter(target, { dataTransfer: transfer });
      expect(view.getByText("Drop files to attach them")).toBeTruthy();
      fireEvent.dragLeave(target, { dataTransfer: transfer });
      expect(view.queryByText("Drop files to attach them")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("shows the drag overlay and stages dropped files in the composer", async () => {
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    const { getByTestId } = render(<AgentChatSurface model={buildModel()} />);

    const dropTarget = getByTestId("agent-chat-drop-target");
    fireEvent.dragEnter(dropTarget, {
      dataTransfer: {
        types: ["Files"],
        files: [file],
      },
    });

    await screen.findByText("Drop files to attach them");

    fireEvent.drop(dropTarget, {
      dataTransfer: {
        types: ["Files"],
        files: [file],
      },
    });

    await waitFor(() => {
      expect(screen.queryByText("Drop files to attach them")).toBeNull();
    });
    await screen.findByTitle("brief.pdf");
  });
});
