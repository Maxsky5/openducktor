import { createShellBridgeFixture, withShellPlatform } from "@/test-utils/focused-fixture";
import { expect, mock, spyOn, test } from "bun:test";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import type { HostClient } from "@openducktor/host-client";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { taskWorktreeQueryOptions } from "@openducktor/frontend-core/queries/build-runtime";
import {
  TEST_RUNNER_ID,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { SentFeedbackRow } from "@/features/feedback/sent-feedback-row";
import { ChatFileLinkProvider } from "./agent-chat-file-link-provider";
import { toast } from "sonner";
import type { ChatFileLinkOwner } from "./agent-chat-file-link-context";
import { AgentChatMarkdownRenderer } from "./agent-chat-markdown-renderer";
import { SessionViewShownContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";

setupTestingLibraryFakeTimers();

const defaultHost: Partial<HostClient> = {
  gitCanonicalizePath: async (_runnerId, path) => path,
  filesystemResolvePath: async (_runnerId, path) => path,
};

test("a passage quote reads its screenshot on the chat runner even when another runner is selected", async () => {
  const list = testRunnersList();
  const runnerId = "00000000-0000-4000-8000-000000000002";
  list.runners.push({ ...list.runners[0]!, runnerId, kind: "remote", displayName: "Laptop" });
  const localImageRead = mock(async () => ({
    mediaType: "image/png" as const,
    bytesBase64: "AAAA",
  }));
  const connection = createTestClientConnection({
    client: { runnersList: async () => list, localImageRead },
  });
  connection.runnerSelection.select(null, TEST_RUNNER_ID);
  const view = render(
    <ClientConnectionProvider connection={connection}>
      <ChatFileLinkProvider
        owner={{
          workspaceId: "workspace-1",
          runnerId,
          repoPath: "/repo",
          taskId: "a",
          ownerKey: "main",
          onSelectFile: () => {},
        }}
      >
        <SentFeedbackRow
          citations={[
            {
              source: { kind: "reply", messageId: "msg-1", textIndex: 0 },
              selector: { quote: "Before.\n\nAfter.", occurrence: 0 },
              markdown: "Before.\n\n![Shot](/tmp/shot.png)\n\nAfter.",
              comment: "Check the screenshot.",
            },
          ]}
        />
      </ChatFileLinkProvider>
    </ClientConnectionProvider>,
  );
  try {
    fireEvent.click(view.getByRole("button", { name: /Comment on Agent message/ }));
    await view.findByRole("img", { name: "Shot" });
    expect(localImageRead).toHaveBeenCalledTimes(1);
    expect(localImageRead).toHaveBeenCalledWith(
      { runnerId, path: "/tmp/shot.png" },
      { signal: expect.any(AbortSignal) },
    );
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test.each([
  { root: "/repo", relativePath: "src\\Dockerfile", typeIcon: null },
  { root: "C:/repo", relativePath: "src/Dockerfile", typeIcon: "#file-tree-builtin-docker" },
])(
  "uses the file preview path rules for icons under $root",
  async ({ root, relativePath, typeIcon }) => {
    const connection = createTestClientConnection({ client: defaultHost });
    const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
    const view = render(
      <ClientConnectionProvider connection={connection}>
        <ChatFileLinkProvider
          owner={{
            kind: "workspace",
            workspaceId: "workspace-1",
            runnerId: TEST_RUNNER_ID,
            repoPath: root,
            workingDirectory: root,
            ownerKey: "main",
            onSelectFile,
          }}
        >
          <AgentChatMarkdownRenderer markdown="[file](src%5CDockerfile)" />
        </ChatFileLinkProvider>
      </ClientConnectionProvider>,
    );
    try {
      const link = view.getByRole("link", { name: "file" });
      if (typeIcon === null) expect(link.querySelector("svg.lucide-file-text")).not.toBeNull();
      else expect(link.querySelector("svg use")?.getAttribute("href")).toBe(typeIcon);

      await act(async () => fireEvent.click(link));
      expect(onSelectFile).toHaveBeenCalledWith({ rootPath: root, relativePath }, link);
    } finally {
      view.unmount();
      connection.queryClient.clear();
    }
  },
);

for (const ownerScope of ["task", "missing-task", "workspace"] as const) {
  test(`absolute transcript links open without a working directory: ${ownerScope}`, async () => {
    const worktree = mock(async () => null);
    const canonicalize = mock(async () => "/private/tmp/screenshot.png");
    const connection = createTestClientConnection({
      client: { taskWorktreeGet: worktree, gitCanonicalizePath: canonicalize },
    });
    const client = connection.queryClient;
    const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
    const owner: ChatFileLinkOwner =
      ownerScope === "workspace"
        ? {
            kind: "workspace",
            workspaceId: "workspace-1",
            runnerId: TEST_RUNNER_ID,
            repoPath: null,
            workingDirectory: null,
            ownerKey: "main",
            onSelectFile,
          }
        : {
            workspaceId: "workspace-1",
            runnerId: TEST_RUNNER_ID,
            repoPath: "/repo",
            taskId: ownerScope === "task" ? "a" : null,
            ownerKey: "main",
            onSelectFile,
          };
    const view = render(
      <ClientConnectionProvider connection={connection}>
        <ChatFileLinkProvider owner={owner}>
          <AgentChatMarkdownRenderer markdown="[image](file:///tmp/screenshot.png)" />
        </ChatFileLinkProvider>
      </ClientConnectionProvider>,
    );
    try {
      await act(async () => fireEvent.click(view.getByRole("link")));
      expect(onSelectFile.mock.calls.at(-1)?.[0]).toEqual({
        rootPath: "/private/tmp",
        relativePath: "screenshot.png",
        access: "local",
      });
      expect(canonicalize).toHaveBeenCalledWith(TEST_RUNNER_ID, "/tmp/screenshot.png");
      expect(worktree).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
    }
  });
}

test("absolute external links open after the recorded worktree is removed", async () => {
  const connection = createTestClientConnection({
    client: {
      gitCanonicalizePath: async (_runnerId, path) => {
        if (path === "/repo/removed-worktree") {
          throw Object.assign(new Error("Worktree no longer exists"), { code: "ENOENT" });
        }
        return path;
      },
      filesystemResolvePath: async () => null,
    },
  });
  const client = connection.queryClient;
  const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
  const view = render(
    <ClientConnectionProvider connection={connection}>
      <ChatFileLinkProvider
        owner={{
          workspaceId: "workspace-1",
          runnerId: TEST_RUNNER_ID,
          repoPath: "/repo",
          taskId: "a",
          workingDirectory: "/repo/removed-worktree",
          ownerKey: "recorded-session",
          onSelectFile,
        }}
      >
        <AgentChatMarkdownRenderer markdown="[image](/tmp/existing.png)" />
      </ChatFileLinkProvider>
    </ClientConnectionProvider>,
  );
  try {
    await act(async () => fireEvent.click(view.getByRole("link")));
    expect(onSelectFile.mock.calls.at(-1)?.[0]).toEqual({
      rootPath: "/tmp",
      relativePath: "existing.png",
      access: "local",
    });
  } finally {
    view.unmount();
    client.clear();
  }
});

test("links use each Task's Build Worktree", async () => {
  const connection = createTestClientConnection({ client: defaultHost });
  const client = connection.queryClient;
  const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
  const content = (taskId: string) => (
    <ClientConnectionProvider connection={connection}>
      <ChatFileLinkProvider
        owner={{
          workspaceId: "workspace-1",
          runnerId: TEST_RUNNER_ID,
          repoPath: "/repo",
          taskId,
          ownerKey: taskId,
          onSelectFile,
        }}
      >
        <AgentChatMarkdownRenderer markdown="[file](src/app.ts:42)" />
      </ChatFileLinkProvider>
    </ClientConnectionProvider>
  );
  for (const taskId of ["a", "b"])
    client.setQueryData(
      taskWorktreeQueryOptions({ workspaceId: "workspace-1", taskId }).queryKey,
      () => ({
        workingDirectory: `/repo/${taskId}`,
      }),
    );
  const view = render(content("a"));
  try {
    expect(onSelectFile).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("link"));
    await waitFor(() =>
      expect(onSelectFile.mock.calls.at(-1)?.[0]).toEqual({
        rootPath: "/repo/a",
        relativePath: "src/app.ts",
      }),
    );
    view.rerender(content("b"));
    fireEvent.click(view.getByRole("link"));
    await waitFor(() =>
      expect(onSelectFile.mock.calls.at(-1)?.[0]).toEqual({
        rootPath: "/repo/b",
        relativePath: "src/app.ts",
      }),
    );
  } finally {
    view.unmount();
    client.clear();
  }
});

for (const departure of ["session", "task", "repository", "close"] as const) {
  test(`late worktree resolution cannot select after ${departure} departure`, async () => {
    const deferred = Promise.withResolvers<{ workingDirectory: string }>();
    const connection = createTestClientConnection({
      client: { ...defaultHost, taskWorktreeGet: () => deferred.promise },
    });
    const client = connection.queryClient;
    const options = taskWorktreeQueryOptions({
      workspaceId: "workspace-1",
      taskId: "a",
    });
    const pending = client.fetchQuery(options);
    const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
    const owner: ChatFileLinkOwner = {
      workspaceId: "workspace-1",
      runnerId: TEST_RUNNER_ID,
      repoPath: "/repo",
      taskId: "a",
      ownerKey: "session-a",
      onSelectFile,
    };
    const content = (value: ChatFileLinkOwner) => (
      <ClientConnectionProvider connection={connection}>
        <ChatFileLinkProvider owner={value}>
          <AgentChatMarkdownRenderer markdown="[file](src/a.ts)" />
        </ChatFileLinkProvider>
      </ClientConnectionProvider>
    );
    const view = render(content(owner));
    try {
      fireEvent.click(view.getByRole("link"));
      if (departure === "close") view.unmount();
      else {
        const next = { ...owner };
        if (departure === "session") next.ownerKey = "session-b";
        if (departure === "task") next.taskId = "b";
        if (departure === "repository") next.repoPath = "/other";
        view.rerender(content(next));
      }
      await act(async () => {
        deferred.resolve({ workingDirectory: "/repo/a" });
        await pending;
      });
      expect(onSelectFile).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
    }
  });
}

for (const [href, message] of [
  ["file://server/repo/task/a", "Use a local file URI without a remote authority."],
  ["C:42", "Drive-relative file paths are not supported."],
  ["README.md:-1", "The file line reference is invalid."],
  ["a?raw", "File links do not support query strings."],
  ["a%00b", "The file path contains control characters."],
  ["a%ZZ", "The file path has invalid percent encoding."],
] as const) {
  test(`malformed Markdown file link reports its target and cause: ${href}`, async () => {
    const error = spyOn(toast, "error").mockReturnValue("error");
    const openExternal = mock(async (_url: string) => {});
    const connection = createTestClientConnection({ client: defaultHost });
    const client = connection.queryClient;
    client.setQueryData(
      taskWorktreeQueryOptions({ workspaceId: "workspace-1", taskId: "a" }).queryKey,
      () => ({ workingDirectory: "/repo/task" }),
    );
    const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
    const view = render(
      withShellPlatform(
        <ClientConnectionProvider connection={connection}>
          <ChatFileLinkProvider
            owner={{
              workspaceId: "workspace-1",
              runnerId: TEST_RUNNER_ID,
              repoPath: "/repo",
              taskId: "a",
              ownerKey: "main",
              onSelectFile,
            }}
          >
            <AgentChatMarkdownRenderer markdown={`[file](${href})`} />
          </ChatFileLinkProvider>
        </ClientConnectionProvider>,
        createShellBridgeFixture({ bridge: { openExternalUrl: openExternal } }),
      ),
    );
    try {
      await act(async () => fireEvent.click(view.getByRole("link")));
      expect(error).toHaveBeenCalledWith(`Cannot open file: ${href}`, { description: message });
      expect(error).toHaveBeenCalledTimes(1);
      expect(onSelectFile).not.toHaveBeenCalled();
      expect(openExternal).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
      error.mockRestore();
    }
  });
}

for (const failure of ["missing-task", "absent-worktree", "rejected-worktree"] as const) {
  test(`unavailable worktree reports the cause without selecting another root: ${failure}`, async () => {
    const error = spyOn(toast, "error").mockReturnValue("error");
    const connection = createTestClientConnection({
      client: {
        ...defaultHost,
        taskWorktreeGet: async () => {
          throw new Error("Worktree lookup timed out");
        },
      },
    });
    const client = connection.queryClient;
    const taskId = failure === "missing-task" ? null : "a";
    const options = taskWorktreeQueryOptions({
      workspaceId: "workspace-1",
      taskId: "a",
    });
    if (failure === "absent-worktree") client.setQueryData(options.queryKey, () => null);
    let pending: Promise<unknown> | undefined;
    if (failure === "rejected-worktree")
      pending = client.fetchQuery(options).catch(() => undefined);
    const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
    const view = render(
      <ClientConnectionProvider connection={connection}>
        <ChatFileLinkProvider
          owner={{
            workspaceId: "workspace-1",
            runnerId: TEST_RUNNER_ID,
            repoPath: "/repo",
            taskId,
            ownerKey: "main",
            onSelectFile,
          }}
        >
          <AgentChatMarkdownRenderer markdown="[file](src/file.ts)" />
        </ChatFileLinkProvider>
      </ClientConnectionProvider>,
    );
    try {
      fireEvent.click(view.getByRole("link"));
      await pending;
      await waitFor(() =>
        expect(error).toHaveBeenCalledWith("Cannot open file: src/file.ts", {
          description:
            failure === "rejected-worktree"
              ? "Worktree lookup timed out"
              : "The Task's Build Worktree is unavailable.",
        }),
      );
      expect(onSelectFile).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
      error.mockRestore();
    }
  });
}

for (const departure of ["session", "task", "repository", "close"] as const) {
  test(`late worktree failure is silent after ${departure}`, async () => {
    const error = spyOn(toast, "error").mockReturnValue("error");
    const deferred = Promise.withResolvers<null>();
    const connection = createTestClientConnection({
      client: { ...defaultHost, taskWorktreeGet: () => deferred.promise },
    });
    const client = connection.queryClient;
    const options = taskWorktreeQueryOptions({
      workspaceId: "workspace-1",
      taskId: "a",
    });
    const pending = client.fetchQuery(options).catch(() => undefined);
    const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
    const owner: ChatFileLinkOwner = {
      workspaceId: "workspace-1",
      runnerId: TEST_RUNNER_ID,
      repoPath: "/repo",
      taskId: "a",
      ownerKey: "main",
      onSelectFile,
    };
    const content = (value: ChatFileLinkOwner) => (
      <ClientConnectionProvider connection={connection}>
        <ChatFileLinkProvider owner={value}>
          <AgentChatMarkdownRenderer markdown="[file](src/file.ts)" />
        </ChatFileLinkProvider>
      </ClientConnectionProvider>
    );
    const view = render(content(owner));
    try {
      fireEvent.click(view.getByRole("link"));
      if (departure === "close") view.unmount();
      else {
        const next = { ...owner };
        if (departure === "session") next.ownerKey = "child";
        if (departure === "task") next.taskId = "b";
        if (departure === "repository") next.repoPath = "/other";
        view.rerender(content(next));
      }
      await act(async () => {
        deferred.reject(new Error("Old lookup failed"));
        await pending;
      });
      expect(error).not.toHaveBeenCalled();
      expect(onSelectFile).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
      error.mockRestore();
    }
  });
}

// The resolver tests cover the full set of paths and suffixes. These cases check which
// destinations Markdown passes through, and that it opens the local file instead of a browser.
for (const [href, rootPath, relativePath] of [
  ["src/app.ts", "/repo/task", "src/app.ts"],
  ["./src/app.ts:42", "/repo/task", "src/app.ts"],
  ["a%20b.ts:42:7", "/repo/task", "a b.ts"],
  ["a%3A42#L42", "/repo/task", "a:42"],
  ["a%23L42#L42-L50", "/repo/task", "a#L42"],
  ["a%2520b", "/repo/task", "a%20b"],
  ["file:///repo/task/src/app.ts", "/repo/task", "src/app.ts"],
  [String.raw`C:\repo\task\src\app.ts`, "C:/Repo/Task", "src/app.ts"],
  ["file:///%43:%5Crepo%5Ctask%5Csrc%5Capp.ts", "C:/repo/task", "src/app.ts"],
] as const) {
  test(`Markdown link opens the exact workspace file: ${href}`, async () => {
    const error = spyOn(toast, "error").mockReturnValue("error");
    const openExternal = mock(async (_url: string) => {});
    const connection = createTestClientConnection({ client: defaultHost });
    const client = connection.queryClient;
    client.setQueryData(
      taskWorktreeQueryOptions({ workspaceId: "workspace-1", taskId: "a" }).queryKey,
      () => ({ workingDirectory: rootPath }),
    );
    const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
    const view = render(
      withShellPlatform(
        <ClientConnectionProvider connection={connection}>
          <ChatFileLinkProvider
            owner={{
              workspaceId: "workspace-1",
              runnerId: TEST_RUNNER_ID,
              repoPath: "C:/repo",
              taskId: "a",
              workingDirectory: rootPath,
              ownerKey: "main",
              onSelectFile,
            }}
          >
            <AgentChatMarkdownRenderer markdown={`[file](${href})`} />
          </ChatFileLinkProvider>
        </ClientConnectionProvider>,
        createShellBridgeFixture({ bridge: { openExternalUrl: openExternal } }),
      ),
    );
    try {
      await act(async () => fireEvent.click(view.getByRole("link")));
      expect(onSelectFile.mock.calls.at(-1)?.[0]).toEqual({ rootPath, relativePath });
      expect(onSelectFile).toHaveBeenCalledTimes(1);
      expect(openExternal).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
      error.mockRestore();
    }
  });
}

for (const [stage, pendingPath, href] of [
  ["root", "/repo/a", "/repo/a/src/file.ts"],
  ["file", "/repo/a/src/file.ts", "/repo/a/src/file.ts"],
  ["outside", "/repo/a/../outside/file.ts", "../outside/file.ts"],
] as const) {
  for (const departure of ["session", "task", "repository", "directory", "close"] as const) {
    test(`late ${stage} canonicalization cannot select after ${departure}`, async () => {
      const deferred = Promise.withResolvers<string>();
      const canonicalize = mock(async (_runnerId: string, path: string) =>
        stage === "file" || (stage === "outside" && path !== "/repo/a") ? deferred.promise : path,
      );
      const resolvePath = mock(async (_runnerId: string, path: string) =>
        stage === "root" ? deferred.promise : path,
      );
      const connection = createTestClientConnection({
        client: { gitCanonicalizePath: canonicalize, filesystemResolvePath: resolvePath },
      });
      const client = connection.queryClient;
      client.setQueryData(
        taskWorktreeQueryOptions({ workspaceId: "workspace-1", taskId: "a" }).queryKey,
        () => ({
          workingDirectory: "/repo/a",
        }),
      );
      const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
      const owner: ChatFileLinkOwner = {
        workspaceId: "workspace-1",
        runnerId: TEST_RUNNER_ID,
        repoPath: "/repo",
        taskId: "a",
        workingDirectory: "/repo/a",
        ownerKey: "main",
        onSelectFile,
      };
      const content = (value: ChatFileLinkOwner) => (
        <ClientConnectionProvider connection={connection}>
          <ChatFileLinkProvider owner={value}>
            <AgentChatMarkdownRenderer markdown={`[file](${href})`} />
          </ChatFileLinkProvider>
        </ClientConnectionProvider>
      );
      const view = render(content(owner));
      try {
        expect(canonicalize).not.toHaveBeenCalled();
        await act(async () => fireEvent.click(view.getByRole("link")));
        expect(stage === "root" ? resolvePath : canonicalize).toHaveBeenCalledWith(
          TEST_RUNNER_ID,
          pendingPath,
        );
        if (departure === "close") view.unmount();
        else {
          const next = { ...owner };
          if (departure === "session") next.ownerKey = "child";
          if (departure === "task") next.taskId = "b";
          if (departure === "repository") next.repoPath = "/other";
          if (departure === "directory") next.workingDirectory = "/repo/b";
          view.rerender(content(next));
        }
        await act(async () => deferred.resolve(pendingPath));
        expect(onSelectFile).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        client.clear();
      }
    });
  }
}

test("relative outside links select the canonical local root", async () => {
  const connection = createTestClientConnection({
    client: {
      gitCanonicalizePath: async (_runnerId, path) =>
        path === "/repo/task/../../tmp/report.md" ? "/private/tmp/report.md" : path,
    },
  });
  const client = connection.queryClient;
  const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
  const view = render(
    <ClientConnectionProvider connection={connection}>
      <ChatFileLinkProvider
        owner={{
          kind: "workspace",
          workspaceId: "workspace-1",
          runnerId: TEST_RUNNER_ID,
          repoPath: "/repo",
          workingDirectory: "/repo/task",
          ownerKey: "main",
          onSelectFile,
        }}
      >
        <AgentChatMarkdownRenderer markdown="[file](../../tmp/report.md)" />
      </ChatFileLinkProvider>
    </ClientConnectionProvider>,
  );
  try {
    await act(async () => fireEvent.click(view.getByRole("link")));
    expect(onSelectFile.mock.calls.at(-1)?.[0]).toEqual({
      rootPath: "/private/tmp",
      relativePath: "report.md",
      access: "local",
    });
  } finally {
    view.unmount();
    client.clear();
  }
});

for (const scope of ["task", "workspace"] as const) {
  for (const [rootPath, target, parent] of [
    ["/repo/task", "/exports/final%20report.md", "/exports"],
    [String.raw`C:\repo\task`, String.raw`D:\exports\final%20report.md`, String.raw`D:\exports`],
  ] as const) {
    test(`relative outside symlinks select the full canonical target: ${scope}, ${rootPath}`, async () => {
      const requestedPath = `${rootPath}/../outside/alias%20report.md`;
      const canonicalize = mock(async (_runnerId: string, path: string) =>
        path === requestedPath ? target : path,
      );
      const connection = createTestClientConnection({
        client: { gitCanonicalizePath: canonicalize },
      });
      const client = connection.queryClient;
      client.setQueryData(
        taskWorktreeQueryOptions({ workspaceId: "workspace-1", taskId: "a" }).queryKey,
        () => ({
          workingDirectory: rootPath,
        }),
      );
      const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
      const common = {
        workspaceId: "workspace-1",
        runnerId: TEST_RUNNER_ID,
        repoPath: "/repo",
        ownerKey: "main",
        workingDirectory: rootPath,
        onSelectFile,
      };
      const owner: ChatFileLinkOwner =
        scope === "workspace" ? { ...common, kind: "workspace" } : { ...common, taskId: "a" };
      const view = render(
        <ClientConnectionProvider connection={connection}>
          <ChatFileLinkProvider owner={owner}>
            <AgentChatMarkdownRenderer markdown="[file](../outside/alias%2520report.md:42)" />
          </ChatFileLinkProvider>
        </ClientConnectionProvider>,
      );
      try {
        await act(async () => fireEvent.click(view.getByRole("link")));
        expect(onSelectFile.mock.calls.at(-1)?.[0]).toEqual({
          rootPath: parent,
          relativePath: "final%20report.md",
          access: "local",
        });
        expect(canonicalize).toHaveBeenCalledWith(TEST_RUNNER_ID, requestedPath);
        expect(onSelectFile).toHaveBeenCalledTimes(1);
      } finally {
        view.unmount();
        client.clear();
      }
    });
  }
}

test("canonical file resolution decodes once and opens an outside symlink target", async () => {
  const error = spyOn(toast, "error").mockReturnValue("error");
  const canonicalize = mock(async (_runnerId: string, path: string) =>
    path === "/alias/a" ? "/real/a" : "/other/a%20b.ts",
  );
  const connection = createTestClientConnection({ client: { gitCanonicalizePath: canonicalize } });
  const client = connection.queryClient;
  client.setQueryData(
    taskWorktreeQueryOptions({ workspaceId: "workspace-1", taskId: "a" }).queryKey,
    () => ({
      workingDirectory: "/alias/a",
    }),
  );
  const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
  const view = render(
    <ClientConnectionProvider connection={connection}>
      <ChatFileLinkProvider
        owner={{
          workspaceId: "workspace-1",
          runnerId: TEST_RUNNER_ID,
          repoPath: "/repo",
          taskId: "a",
          ownerKey: "main",
          onSelectFile,
        }}
      >
        <AgentChatMarkdownRenderer markdown="[file](/alias/a/a%2520b.ts:42)" />
      </ChatFileLinkProvider>
    </ClientConnectionProvider>,
  );
  try {
    await act(async () => fireEvent.click(view.getByRole("link")));
    expect(canonicalize).toHaveBeenCalledWith(TEST_RUNNER_ID, "/alias/a/a%20b.ts");
    expect(error).not.toHaveBeenCalled();
    expect(onSelectFile.mock.calls.at(-1)?.[0]).toEqual({
      rootPath: "/other",
      relativePath: "a%20b.ts",
      access: "local",
    });
  } finally {
    view.unmount();
    client.clear();
    error.mockRestore();
  }
});

for (const [href, failure] of [
  ["src/file.ts", "Task root no longer exists"],
  ["/tmp/screenshot.png", "File no longer exists"],
] as const) {
  for (const departure of [false, true]) {
    test(`canonicalization failure has no raw-path fallback; target=${href}; departed=${departure}`, async () => {
      const error = spyOn(toast, "error").mockReturnValue("error");
      const deferred = Promise.withResolvers<string>();
      const connection = createTestClientConnection({
        client: { gitCanonicalizePath: () => deferred.promise },
      });
      const client = connection.queryClient;
      client.setQueryData(
        taskWorktreeQueryOptions({ workspaceId: "workspace-1", taskId: "a" }).queryKey,
        () => ({
          workingDirectory: "/alias/a",
        }),
      );
      const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
      const view = render(
        <ClientConnectionProvider connection={connection}>
          <ChatFileLinkProvider
            owner={{
              workspaceId: "workspace-1",
              runnerId: TEST_RUNNER_ID,
              repoPath: "/repo",
              taskId: "a",
              ownerKey: "main",
              onSelectFile,
            }}
          >
            <AgentChatMarkdownRenderer markdown={`[file](${href})`} />
          </ChatFileLinkProvider>
        </ClientConnectionProvider>,
      );
      try {
        await act(async () => fireEvent.click(view.getByRole("link")));
        if (departure) view.unmount();
        await act(async () => deferred.reject(new Error(failure)));
        if (departure) expect(error).not.toHaveBeenCalled();
        else
          expect(error).toHaveBeenCalledWith(`Cannot open file: ${href}`, {
            description: failure,
          });
        expect(onSelectFile).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        client.clear();
        error.mockRestore();
      }
    });
  }
}

test("streaming invalid and partial links do not read or report errors before activation", async () => {
  const error = spyOn(toast, "error").mockReturnValue("error");
  const worktree = mock(async () => ({ workingDirectory: "/repo/a" }));
  const canonicalize = mock(async (_runnerId: string, path: string) => path);
  const connection = createTestClientConnection({
    client: {
      taskWorktreeGet: worktree,
      gitCanonicalizePath: canonicalize,
    },
  });
  const client = connection.queryClient;
  const onSelectFile = mock<ChatFileLinkOwner["onSelectFile"]>(() => {});
  const content = (markdown: string) => (
    <ClientConnectionProvider connection={connection}>
      <ChatFileLinkProvider
        owner={{
          workspaceId: "workspace-1",
          runnerId: TEST_RUNNER_ID,
          repoPath: "/repo",
          taskId: "a",
          ownerKey: "main",
          onSelectFile,
        }}
      >
        <AgentChatMarkdownRenderer markdown={markdown} streaming />
      </ChatFileLinkProvider>
    </ClientConnectionProvider>
  );
  const view = render(content("[file](src/"));
  try {
    for (const markdown of ["[file](src/)", "[file](../x)", "[file](src/file.ts)"])
      view.rerender(content(markdown));
    expect(worktree).not.toHaveBeenCalled();
    expect(canonicalize).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(onSelectFile).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(view.getByRole("link")));
    expect(worktree).toHaveBeenCalledTimes(1);
    expect(onSelectFile.mock.calls.at(-1)?.[0]).toEqual({
      rootPath: "/repo/a",
      relativePath: "src/file.ts",
    });
  } finally {
    view.unmount();
    client.clear();
    error.mockRestore();
  }
});

test("the menu of a file link opens without a runner, fails its actions with the reason of a click, and closes when the view hides", async () => {
  const error = spyOn(toast, "error").mockReturnValue("error");
  const connection = createTestClientConnection({ client: defaultHost });
  const tree = (isShown: boolean) => (
    <ClientConnectionProvider connection={connection}>
      <SessionViewShownContext value={isShown}>
        <ChatFileLinkProvider
          owner={{
            kind: "workspace",
            workspaceId: "workspace-1",
            runnerId: null,
            repoPath: "/repo",
            workingDirectory: "/repo",
            ownerKey: "main",
            onSelectFile: () => {},
          }}
        >
          <AgentChatMarkdownRenderer markdown="[file](src/app.ts)" />
        </ChatFileLinkProvider>
      </SessionViewShownContext>
    </ClientConnectionProvider>
  );
  const view = render(tree(true));
  try {
    await act(async () => fireEvent.contextMenu(view.getByRole("link", { name: "file" })));
    await act(async () => fireEvent.click(view.getByRole("menuitem", { name: "Copy file name" })));
    expect(error).toHaveBeenCalledWith("Failed to copy file name", {
      description: "The workspace directory is unavailable.",
    });

    await act(async () => fireEvent.contextMenu(view.getByRole("link", { name: "file" })));
    expect(view.queryByRole("menu")).not.toBeNull();
    await act(async () => view.rerender(tree(false)));
    await act(async () => view.rerender(tree(true)));
    expect(view.queryByRole("menu")).toBeNull();
  } finally {
    view.unmount();
    connection.queryClient.clear();
    error.mockRestore();
  }
});
