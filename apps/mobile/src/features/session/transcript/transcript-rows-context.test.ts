import "@openducktor/frontend-core/test-support/dom-environment";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import { describe, expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { createElement, type PropsWithChildren, type ReactElement } from "react";
import { createRowStateStore } from "./transcript-row-state";
import {
  TranscriptRowsProvider,
  type TranscriptRowsContextValue,
  useToolPartSession,
} from "./transcript-rows-context";
import { createVisibleRowsStore } from "./transcript-visibility";

const buildContext = (
  overrides: Partial<TranscriptRowsContextValue> = {},
): TranscriptRowsContextValue => ({
  parentSession: {
    runnerId: "runner-1",
    runtimeKind: "codex",
    runtimeProfileId: "codex-work",
    workingDirectory: "/repo",
    sessionScope: { kind: "repository", workspaceId: "ws-1" },
  },
  workspaceId: "ws-1",
  sessionRef: {
    runnerId: "runner-1",
    workspaceId: "ws-1",
    runtimeKind: "codex",
    workingDirectory: "/repo",
    externalSessionId: "ext-1",
  },
  runtimeKind: "codex",
  workingDirectory: "/repo",
  presentToolCall: resolveAgentChatRuntimePresentation({
    runtimeDefinitions: [],
    runtimeKind: null,
  }).presentToolCall,
  modelCatalog: null,
  supportsRunningCommandOutput: false,
  expandFileDiffsByDefault: true,
  imageContext: null,
  visibleRows: createVisibleRowsStore(),
  rowState: createRowStateStore(),
  onOpenSubagent: () => {},
  onOpenTask: () => {},
  onFileLinkPress: undefined,
  onOpenDocument: null,
  onOpenArtifact: () => {},
  openFullView: () => {},
  ...overrides,
});

describe("useToolPartSession", () => {
  test("includes runtimeProfileId and sessionScope from parentSession", () => {
    const context = buildContext();
    const wrapper = ({ children }: PropsWithChildren): ReactElement =>
      createElement(TranscriptRowsProvider, { value: context }, children);
    const { result } = renderHook(() => useToolPartSession(), { wrapper });
    expect(result.current).toEqual({
      runnerId: "runner-1",
      workspaceId: "ws-1",
      runtimeKind: "codex",
      runtimeProfileId: "codex-work",
      workingDirectory: "/repo",
      externalSessionId: "ext-1",
      sessionScope: { kind: "repository", workspaceId: "ws-1" },
    });
  });

  test("omits runtimeProfileId when parentSession uses the default profile", () => {
    const context = buildContext({
      parentSession: {
        runnerId: "runner-1",
        runtimeKind: "codex",
        workingDirectory: "/repo",
      },
    });
    const wrapper = ({ children }: PropsWithChildren): ReactElement =>
      createElement(TranscriptRowsProvider, { value: context }, children);
    const { result } = renderHook(() => useToolPartSession(), { wrapper });
    expect(result.current).toEqual({
      runnerId: "runner-1",
      workspaceId: "ws-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "ext-1",
      sessionScope: null,
    });
    expect("runtimeProfileId" in result.current).toBe(false);
  });
});
