import { describe, expect, mock, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { createRef } from "react";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { buildComposerConfig, buildModelSelection } from "./agent-chat-test-fixtures";
import {
  type AgentChatComposerConfig,
  useAgentChatComposerModel,
} from "./use-agent-chat-composer-model";

const renderComposerModel = (composer: AgentChatComposerConfig) => {
  const composerFormRef = createRef<HTMLFormElement>();
  const composerEditorRef = createRef<HTMLDivElement>();
  const scrollToBottomOnSendRef = createRef<() => void>();
  return renderHook(() =>
    useAgentChatComposerModel({
      composer,
      interactionEnabled: true,
      composerFormRef,
      composerEditorRef,
      resizeComposerEditor: () => {},
      scrollToBottomOnSendRef,
    }),
  );
};

describe("useAgentChatComposerModel", () => {
  test.each([
    ["opencode", "var(--odt-runtime-accent-opencode)"],
    ["codex", "var(--odt-runtime-accent-codex)"],
    ["claude", "var(--odt-runtime-accent-claude)"],
  ] as const)(
    "uses the %s draft model accent before a session is selected",
    (runtimeKind, accentColor) => {
      const composer = buildComposerConfig({
        selectedModelSelection: { ...buildModelSelection(), runtimeKind },
      });
      const { result } = renderComposerModel(composer);

      expect(result.current?.accentColor).toBe(accentColor);
    },
  );

  test("accepts a stop that fails, because the stop operation shows its own error", async () => {
    const session: AgentSessionIdentity = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    };
    const stopAgentSession = mock(async () => {
      throw new Error("stop failed");
    });
    const { result } = renderComposerModel(
      buildComposerConfig({ selectedSession: session, stopAgentSession }),
    );

    // The test runner reports a rejection that the model does not handle.
    result.current?.onStopSession();
    await Promise.resolve();

    expect(stopAgentSession).toHaveBeenCalledWith(session);
  });
});
