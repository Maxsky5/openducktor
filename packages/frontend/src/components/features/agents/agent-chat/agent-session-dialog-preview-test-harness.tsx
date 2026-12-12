import { mock, spyOn } from "bun:test";
import { File } from "@pierre/diffs";
import type { EditorType } from "@pierre/diffs/edit";
import type { HostClient } from "@openducktor/host-client";
import { CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  useEffect,
  useRef,
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
} from "react";
import { ThemeProvider } from "@/components/layout/theme-provider";
import * as workers from "@/contexts/DiffWorkerProvider";
import {
  createHostRuntimeStatusContextValue,
  createRuntimeDefinitionsContextValue,
} from "@/pages/agents/agent-studio-test-utils";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  ActiveWorkspaceContext,
  RuntimeDefinitionsContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { runtimeSessionHistoryRefQueryOptions } from "@openducktor/frontend-core/queries/agent-session-history";
import { taskWorktreeQueryOptions } from "@openducktor/frontend-core/queries/build-runtime";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import {
  createWireTaskCardFixture,
  createAgentSessionFixture,
  createHostRuntimeStatusFixture,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
import type { AgentOperationsContextValue } from "@/types/state-slices";
import * as pierre from "../task-execution-file-preview-pierre";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { useAgentSessionTranscriptDialog } from "./agent-session-transcript-dialog-context";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { AgentSessionTranscriptDialogHost } from "./use-agent-session-transcript-dialog";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";

/** Use the real dialog, transcript, controller, Query reader, and editor state. Mock shell I/O and Pierre's DOM renderer. */
export function createDialogPreviewHarness(fileLink = "src/file.ts", children?: ReactNode) {
  const frames = createAnimationFrameTestDriver();
  frames.install();
  const sessions = createAgentSessionsStore("/repo");
  for (const target of Object.values(dialogTargets)) {
    sessions.replaceSession(
      createAgentSessionFixture({
        ...target,
        sessionAssociation: target.sessionScope,
        historyLoadState: "loaded",
        status: target.externalSessionId === "main" ? "running" : "idle",
        messages: createSessionMessagesState(target.externalSessionId, [
          buildMessage(
            "assistant",
            `${target.externalSessionId} conversation. [Open file](${fileLink})`,
            { id: `${target.externalSessionId}-message` },
          ),
        ]),
      }),
    );
  }
  const read = mock<HostClient["filesystemReadTextFile"]>(async ({ rootPath }) =>
    dialogTextFile(rootPath),
  );
  const write = mock<HostClient["filesystemWriteTextFile"]>(async ({ rootPath, contents }) =>
    dialogTextFile(rootPath, contents),
  );
  const canonicalize = mock<HostClient["gitCanonicalizePath"]>(async (_runnerId, path) => path);
  const resolvePath = mock<HostClient["filesystemResolvePath"]>(async (_runnerId, path) => path);
  // The cache holds the worktrees of tasks a and b. A test supplies a read only to make it pending.
  const worktree = mock<HostClient["taskWorktreeGet"]>(async () => {
    throw new Error("Unexpected task worktree read");
  });
  const connection = createTestClientConnection({
    client: {
      tasksListAll: async () => [
        createWireTaskCardFixture({ id: "a" }),
        createWireTaskCardFixture({ id: "b" }),
      ],
      filesystemReadTextFile: read,
      filesystemWriteTextFile: write,
      gitCanonicalizePath: canonicalize,
      filesystemResolvePath: resolvePath,
      taskWorktreeGet: worktree,
    },
  });
  const client = connection.queryClient;
  client.setQueryData(settingsSnapshotQueryOptions().queryKey, createSettingsSnapshotFixture());
  for (const taskId of ["a", "b"])
    client.setQueryData(
      taskWorktreeQueryOptions({ workspaceId: "workspace", taskId }).queryKey,
      () => ({
        workingDirectory: `/repo/${taskId}`,
      }),
    );
  // These file-preview cases start with cached transcript policies and complete histories.
  const policiesReady = Promise.all(
    Object.values(dialogTargets).map((target) =>
      client.ensureQueryData(
        runtimeSessionHistoryRefQueryOptions(
          { ...target, workspaceId: "workspace", sessionScope: target.sessionScope ?? null },
          () => client.ensureQueryData(settingsSnapshotQueryOptions()),
        ),
      ),
    ),
  );
  let createEditor: Parameters<typeof pierre.EditProvider>[0]["createEditor"];
  const spies = [
    spyOn(workers, "DiffWorkerProvider").mockImplementation(({ children }) => <>{children}</>),
    spyOn(pierre, "EditProvider").mockImplementation((props) => {
      createEditor = props.createEditor;
      return <>{props.children}</>;
    }),
    spyOn(pierre, "CodeView").mockImplementation(function TestCodeView(props): ReactElement {
      const input = useRef<HTMLTextAreaElement>(null);
      useEffect(() => {
        if (!props.editorOptions) return;
        const editorType: EditorType = "file";
        const editor = createEditor<EditorType>(editorType, props.editorOptions);
        const focus = spyOn(editor, "focus").mockImplementation(() => input.current?.focus());
        props.editorOptions.onAttach?.(editor, new File());
        return () => focus.mockRestore();
      }, [props.editorOptions]);
      const item = props.items[0];
      if (!item) throw new Error("Expected a file in the editor.");
      return (
        <textarea
          key={`${item.id}:${item.version}`}
          ref={input}
          aria-label="Code editor"
          defaultValue={item.file.contents}
          onChange={(event) =>
            props.onItemEditChange?.(item, { ...item.file, contents: event.target.value })
          }
        />
      );
    }),
  ];
  let actions: ReturnType<typeof useAgentSessionTranscriptDialog>;
  function CaptureActions() {
    actions = useAgentSessionTranscriptDialog();
    return null;
  }
  const definitions = createRuntimeDefinitionsContextValue({
    runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
    availableRuntimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
  });
  const health = createHostRuntimeStatusContextValue({
    statusByKind: {
      opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
      codex: createHostRuntimeStatusFixture({ kind: "codex" }),
    },
  });
  const operations: AgentOperationsContextValue = {
    describeGeneratedImages: async () => {
      throw new Error("Unexpected image metadata read");
    },
    beginGeneratedImageBatch: async () => {
      throw new Error("Unexpected beginGeneratedImageBatch");
    },
    releaseGeneratedImageBatch: async () => {
      throw new Error("Unexpected releaseGeneratedImageBatch");
    },
    readGeneratedImage: async () => {
      throw new Error("Unexpected generated image read");
    },
    readSessionTodos: async () => [],
    readSessionHistory: async () => [],
    readSessionToolPart: async () => {
      throw new Error("Unexpected tool part read");
    },
    loadAgentSessionHistory: async () => null,
    loadAgentSessionContext: async () => undefined,
    sendAgentMessage: async () => null,
    manageAgentMessageQueue: async () => {},
    stopAgentSession: async () => undefined,
    continueInterruptedTurn: async () => undefined,
    cancelUsageLimitAutoResume: async () => {},
    updateAgentSessionModel: async () => undefined,
    replyAgentApproval: async () => undefined,
    answerAgentQuestion: async () => undefined,
    allowDeniedAction: async () => undefined,
  };
  function Providers({ children, repoPath }: PropsWithChildren<{ repoPath: string | null }>) {
    return (
      <ClientConnectionProvider connection={connection}>
        <ThemeProvider>
          <ActiveWorkspaceContext
            value={{
              activeWorkspace: repoPath
                ? {
                    workspaceId: "workspace",
                    workspaceName: "Workspace",
                    checkout: testWorkspaceRecordCheckout(repoPath),
                  }
                : null,
              setActiveWorkspace: () => undefined,
            }}
          >
            <RuntimeDefinitionsContext value={definitions}>
              <HostRuntimeStatusContext value={health}>
                <AgentSessionsContext value={sessions}>
                  <AgentOperationsContext value={operations}>
                    <AgentSessionHistoryLoadContext
                      value={{ loadAgentSessionHistory: operations.loadAgentSessionHistory }}
                    >
                      <AgentSessionReadModelStateContext
                        value={{
                          sessionReadModelLoadState: repoPath
                            ? { kind: "ready", workspaceId: "workspace" }
                            : { kind: "unavailable" },
                          reloadSessionReadModel: () => {},
                          getSessionFault: () => null,
                          workspaceSessionRecordsError: null,
                        }}
                      >
                        {children}
                      </AgentSessionReadModelStateContext>
                    </AgentSessionHistoryLoadContext>
                  </AgentOperationsContext>
                </AgentSessionsContext>
              </HostRuntimeStatusContext>
            </RuntimeDefinitionsContext>
          </ActiveWorkspaceContext>
        </ThemeProvider>
      </ClientConnectionProvider>
    );
  }
  const content = (repoPath: string | null) => (
    <Providers repoPath={repoPath}>
      <AgentSessionTranscriptDialogHost>
        <CaptureActions />
        {children}
      </AgentSessionTranscriptDialogHost>
    </Providers>
  );
  const view = render(content("/repo"));
  // The next test starts after this body calls dispose(), also when the test times out.
  const endBody = restoreAfterTestBody(() => {
    view.unmount();
    for (const spy of spies) spy.mockRestore();
    client.clear();
    frames.restore();
  });
  return {
    client,
    read,
    write,
    canonicalize,
    resolvePath,
    worktree,
    frames,
    async open(target: AgentSessionTranscriptTarget = dialogTargets.main) {
      act(() =>
        actions.openSessionTranscript({
          target,
          title: `Conversation ${target.externalSessionId}`,
        }),
      );
      await policiesReady;
      await frames.flushFrames();
    },
    close() {
      act(() => actions.closeSessionTranscript());
    },
    changeRepo(repoPath: string | null) {
      view.rerender(content(repoPath));
    },
    async selectFile() {
      const link = screen.getByRole("link", { name: "Open file" });
      link.focus();
      fireEvent.click(link);
      await screen.findByLabelText("Code editor");
      return link;
    },
    edit(contents = "Local draft") {
      fireEvent.change(screen.getByLabelText("Code editor"), { target: { value: contents } });
      screen.getByRole("status", { name: "Unsaved changes" });
    },
    /** Ends the test body. Call it at the end of the finally block of the test. */
    dispose() {
      endBody();
    },
  };
}

export const dialogTargets = {
  main: {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "main",
    runtimeKind: "opencode",
    workingDirectory: "/repo/main",
    sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "a", role: "build" },
  },
  child: {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "child",
    runtimeKind: "codex",
    workingDirectory: "/repo/child",
    sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "a", role: "build" },
  },
  other: {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "other",
    runtimeKind: "opencode",
    workingDirectory: "/repo/other",
    sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "b", role: "build" },
  },
} satisfies Record<string, AgentSessionTranscriptTarget>;

export const dialogTextFile = (rootPath: string, contents = `Contents of ${rootPath}`) => ({
  kind: "text" as const,
  rootPath,
  relativePath: "src/file.ts",
  contents,
  size: contents.length,
  mtimeMs: 1,
  revision: `revision:${contents}`,
});
