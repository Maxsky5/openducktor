import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import { CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { type ComponentProps, createElement } from "react";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import { AgentChatMessageCard } from "./agent-chat-message-card";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import { AgentChatSettingsProvider } from "./agent-chat-settings-context";
import {
  AgentSessionTranscriptDialogContext,
  type AgentSessionTranscriptDialogContextValue,
} from "./agent-session-transcript-dialog-context";
import type { ParentSessionRuntimeContext } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

export const LONG_TRANSCRIPT_SAMPLE =
  "supercalifragilisticexpialidocioussupercalifragilisticexpialidocious";

export const createDefaultTestChatSettings = () => createChatSettingsFixture();

const DEFAULT_RUNTIME_PRESENTATION: ComponentProps<
  typeof AgentChatMessageCard
>["runtimePresentation"] = resolveAgentChatRuntimePresentation({
  runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
  runtimeKind: "opencode",
});

const CODEX_RUNTIME_PRESENTATION: ComponentProps<
  typeof AgentChatMessageCard
>["runtimePresentation"] = resolveAgentChatRuntimePresentation({
  runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
  runtimeKind: "codex",
});

const createDefaultTestSessionIdentity = (): ParentSessionRuntimeContext => ({
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "opencode",
  workingDirectory: "/repo",
});

type AgentChatMessageCardTestProps = Omit<
  ComponentProps<typeof AgentChatMessageCard>,
  "sessionIdentity" | "runtimePresentation"
> & {
  chatSettings?: ReturnType<typeof createDefaultTestChatSettings>;
  sessionIdentity?: ParentSessionRuntimeContext | null;
  transcriptDialog?: AgentSessionTranscriptDialogContextValue;
  runtimePresentation?: ComponentProps<typeof AgentChatMessageCard>["runtimePresentation"];
  /** The client connection of the card, such as one whose host knows some sessions. */
  connection?: ClientConnection;
};

export const createCodexMessageCardTestProps = (): Pick<
  AgentChatMessageCardTestProps,
  "sessionIdentity" | "runtimePresentation"
> => ({
  sessionIdentity: {
    ...createDefaultTestSessionIdentity(),
    runtimeKind: "codex",
  },
  runtimePresentation: CODEX_RUNTIME_PRESENTATION,
});

export const createMessageCardElement = ({
  chatSettings = createDefaultTestChatSettings(),
  sessionIdentity = createDefaultTestSessionIdentity(),
  transcriptDialog,
  runtimePresentation = DEFAULT_RUNTIME_PRESENTATION,
  connection,
  ...props
}: AgentChatMessageCardTestProps) => {
  const card = createElement(AgentChatMessageCard, {
    sessionIdentity,
    runtimePresentation,
    ...props,
  });
  const cardWithTranscriptContext = transcriptDialog
    ? createElement(AgentSessionTranscriptDialogContext.Provider, { value: transcriptDialog }, card)
    : card;

  return createElement(
    QueryProvider,
    connection ? { connection } : null,
    createElement(AgentChatSettingsProvider, { value: chatSettings }, cardWithTranscriptContext),
  );
};
