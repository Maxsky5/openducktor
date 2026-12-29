import { createShellBridgeFixture, withShellPlatform } from "@/test-utils/focused-fixture";
import { describe, expect, mock, spyOn, test } from "bun:test";
import { fireEvent, render as renderView, waitFor, within } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { toast } from "sonner";
import { refreshWorkspaceFileQueries } from "@openducktor/frontend-core/queries/filesystem";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import {
  sessionDirectoryWorkspaceConnection,
  sessionEntryFixture,
} from "@openducktor/frontend-core/test-support/session-directory-fixtures";
import type { LocalImageReadInput } from "@openducktor/contracts";
import { MemoryRouter } from "react-router";
import { QueryProvider } from "@/test-utils/query-provider";
import { ChatFileLinkContext } from "./agent-chat-file-link-context";
import { AgentChatImageSessionContext } from "./agent-chat-image-session-context";
import { AgentChatMarkdownRenderer } from "./agent-chat-markdown-renderer";
import { loadMarkdownModules } from "@/test-utils/markdown-modules";
import {
  seedTestRunner,
  TEST_RUNNER_ID,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";

await loadMarkdownModules();

const render = (element: ReactElement) => renderView(element, { wrapper: QueryProvider });

const chat = (markdown: string, streaming = false): ReactElement => (
  <AgentChatMarkdownRenderer markdown={markdown} streaming={streaming} />
);

type OpenFile = (href: string, trigger: HTMLElement) => void;

const withFiles = (
  open: OpenFile,
  children: ReactNode,
  relativePathsAreWindows = false,
): ReactElement => (
  <ChatFileLinkContext
    value={{
      runnerId: TEST_RUNNER_ID,
      openFile: open,
      openMenu: () => {},
      relativePathsAreWindows,
    }}
  >
    {children}
  </ChatFileLinkContext>
);

describe("AgentChatMarkdownRenderer", () => {
  test("renders a completed reply in its first frame", () => {
    const view = render(chat("Persisted the **canonical spec**.\n\n- First\n- Second"));

    expect(view.container.querySelector(".markdown-body strong")?.textContent).toBe(
      "canonical spec",
    );
    expect(view.container.querySelectorAll("li")).toHaveLength(2);
    expect(document.querySelectorAll("[data-file-type-icon-sprite]")).toHaveLength(0);
  });

  test("renders a streamed reply as the same reply rendered at once", () => {
    const reply = [
      "## Result",
      "",
      "- one\n- `src/tasks/two.ts`\n\n  Continuation.\n- three",
      "",
      "| File | Change |\n| --- | --- |\n| `src/a.ts` | **added** |",
      "",
      "```ts\nconst value = 1;\n```",
      "",
      "Done[^1].\n\n[^1]: A note.",
    ].join("\n");
    const fresh = render(chat(reply));
    const streamed = render(chat(reply.slice(0, 5), true));

    for (let end = 10; end < reply.length; end += 7) {
      streamed.rerender(chat(reply.slice(0, end), true));
    }
    streamed.rerender(chat(reply));

    // The highlighter can write the styles of a token in another form, so compare code as text.
    const renderedReply = (view: ReturnType<typeof render>) => ({
      elements: Array.from(view.container.querySelectorAll("*"))
        .filter((element) => !element.closest("code"))
        .map((element) => element.tagName),
      fileLinks: Array.from(view.container.querySelectorAll("a[data-local-link]"), (link) =>
        link.getAttribute("data-local-link"),
      ),
      text: view.container.textContent,
    });
    expect(renderedReply(streamed)).toEqual(renderedReply(fresh));
  });

  test("keeps one root element while the reply streams", () => {
    const view = render(chat("Plain line", true));
    const root = view.container.firstElementChild;
    const text = view.getByText("Plain line").firstChild;

    view.rerender(chat("Plain line continues", true));
    expect(view.getByText("Plain line continues").firstChild).toBe(text);

    view.rerender(chat("Plain line continues with **emphasis**", true));

    expect(view.container.firstElementChild).toBe(root);
    expect(view.container.querySelector("strong")?.textContent).toBe("emphasis");
  });

  test("shows an open code fence as code while the reply streams", () => {
    const prefix = "Read `src/a.ts`.\n\n```text\nfirst line";
    const view = render(chat(prefix, true));
    const code = view.container.querySelector("pre code");
    expect(code?.textContent).toContain("first line");

    view.rerender(chat(`${prefix}\nsecond line`, true));
    expect(view.container.querySelector("pre code")).toBe(code);
    expect(code?.textContent).toContain("second line");
  });

  test("keeps raw HTML out of the reply", () => {
    const view = render(chat("<script>alert('bad')</script>\n\n**safe**"));

    expect(view.container.querySelector("script")).toBeNull();
    expect(view.getByText("safe")).toBeTruthy();
  });

  test("keeps a drawn diagram while the reply streams and ends", async () => {
    const diagram = "Intro\n\n```mermaid\nflowchart LR\n  A --> B\n```";
    const view = render(chat(`${diagram}\n\nAfter`, true));
    await waitFor(() => expect(view.container.querySelector("svg.pele")).not.toBeNull());
    const svg = view.container.querySelector("svg.pele");

    view.rerender(chat(`${diagram}\n\nAfter the diagram.`, true));
    view.rerender(chat(`${diagram}\n\nAfter the diagram.`));

    expect(view.getByText("After the diagram.")).toBeTruthy();
    expect(view.container.querySelector("svg.pele")).toBe(svg);
  });

  test("shows images of host files through the host, and web images as they are", async () => {
    const localImageRead = mock(async ({ path }: { path: string }) => ({
      mediaType: "image/png" as const,
      bytesBase64: path === "/tmp/shot.png" ? "AAAA" : "BBBB",
    }));
    const view = renderView(
      chat("![Shot](/tmp/shot.png) ![File](file:///tmp/a%20b.png) ![Web](https://x.dev/a.png)"),
      {
        wrapper: ({ children }) => (
          <QueryProvider connection={createTestClientConnection({ client: { localImageRead } })}>
            <LocalImageRunnerContext value={TEST_RUNNER_ID}>{children}</LocalImageRunnerContext>
          </QueryProvider>
        ),
      },
    );

    await waitFor(() =>
      expect(view.getByRole("img", { name: "Shot" }).getAttribute("src")).toMatch(/^blob:/),
    );
    const shotSrc = view.getByRole("img", { name: "Shot" }).getAttribute("src");
    const fileSrc = view.getByRole("img", { name: "File" }).getAttribute("src");
    expect(fileSrc).toMatch(/^blob:/);
    expect(fileSrc).not.toBe(shotSrc);
    expect(view.getByRole("img", { name: "Web" }).getAttribute("src")).toBe("https://x.dev/a.png");
    expect(localImageRead.mock.calls.map(([input]) => input.path).sort()).toEqual([
      "/tmp/a b.png",
      "/tmp/shot.png",
    ]);
  });

  test("does not read a local image without an owner even with one selected runner", () => {
    const localImageRead = mock(async () => ({
      mediaType: "image/png" as const,
      bytesBase64: "AAAA",
    }));
    const connection = createTestClientConnection({ client: { localImageRead } });
    seedTestRunner(connection.queryClient);
    connection.runnerSelection.select(null, TEST_RUNNER_ID);
    const view = renderView(chat("![Shot](/repo/shot.png)"), {
      wrapper: ({ children }) => <QueryProvider connection={connection}>{children}</QueryProvider>,
    });
    expect(view.getByRole("alert").textContent).toContain("Image unavailable");
    expect(localImageRead).not.toHaveBeenCalled();
  });

  test("keeps identical image paths on their owning runner, including when it is offline", async () => {
    const list = testRunnersList();
    const remoteId = "00000000-0000-4000-8000-000000000002";
    const offlineId = "00000000-0000-4000-8000-000000000004";
    const remote = {
      ...list.runners[0]!,
      kind: "remote" as const,
      runnerId: remoteId,
      displayName: "Laptop",
    };
    list.runners.push(remote, {
      ...remote,
      runnerId: offlineId,
      displayName: "VPS",
      status: "offline",
      instanceId: null,
    });
    const localImageRead = mock(async ({ runnerId }: LocalImageReadInput) => ({
      mediaType: "image/png" as const,
      bytesBase64: runnerId === remoteId ? "AAAA" : "BBBB",
      width: runnerId === remoteId ? 320 : 640,
      height: 480,
    }));
    const connection = createTestClientConnection({
      client: { localImageRead, runnersList: async () => list },
    });
    const image = (runnerId: string) => (
      <AgentChatImageSessionContext
        value={{
          runnerId,
          workspaceId: "workspace-1",
          runtimeKind: "codex",
          workingDirectory: "/repo",
          externalSessionId: "thread",
        }}
      >
        {chat("![Shot](./shot.png)")}
      </AgentChatImageSessionContext>
    );
    const view = renderView(chat("![Shot](/repo/shot.png)"), {
      wrapper: ({ children }) => (
        <QueryProvider connection={connection}>
          <LocalImageRunnerContext value={TEST_RUNNER_ID}>{children}</LocalImageRunnerContext>
        </QueryProvider>
      ),
    });
    expect((await view.findByRole("img", { name: "Shot" })).getAttribute("width")).toBe("640");
    view.rerender(image(remoteId));
    expect(view.getByRole("status", { name: "Loading Shot" }).style.aspectRatio).toBe("");
    expect((await view.findByRole("img", { name: "Shot" })).getAttribute("width")).toBe("320");
    view.rerender(image(offlineId));
    expect((await view.findByRole("alert")).textContent).toContain("Reconnect VPS");
    expect(localImageRead.mock.calls.map(([input]) => input)).toEqual([
      { runnerId: TEST_RUNNER_ID, path: "/repo/shot.png" },
      { runnerId: remoteId, path: "/repo/shot.png" },
    ]);
  });

  test("keeps Markdown gallery blob URLs unrevoked across local-image refresh until the gallery closes", async () => {
    const revokeSpy = spyOn(URL, "revokeObjectURL");
    let payload = "AAAA";
    const localImageRead = mock(async () => ({
      mediaType: "image/png" as const,
      bytesBase64: payload,
      width: 640,
      height: 480,
    }));
    const connection = createTestClientConnection({ client: { localImageRead } });
    const view = renderView(
      <LocalImageRunnerContext value={TEST_RUNNER_ID}>
        {chat("![Shot](/repo/shot.png)")}
      </LocalImageRunnerContext>,
      {
        wrapper: ({ children }) => (
          <QueryProvider connection={connection}>{children}</QueryProvider>
        ),
      },
    );

    try {
      await waitFor(() =>
        expect(view.getByRole("img", { name: "Shot" }).getAttribute("src")).toMatch(/^blob:/),
      );
      const inlineImage = view.getByRole("img", { name: "Shot" });
      const firstUrl = inlineImage.getAttribute("src");
      if (!firstUrl) throw new Error("Expected initial blob URL");

      fireEvent.click(inlineImage);
      const dialog = await view.findByRole("dialog");
      expect(within(dialog).getByRole("img", { name: "Shot" }).getAttribute("src")).toBe(firstUrl);

      // Refresh the image on disk while the gallery stays open.
      payload = "BBBB";
      await refreshWorkspaceFileQueries(
        connection.queryClient,
        TEST_RUNNER_ID,
        "/repo",
        "incremental",
      );
      await waitFor(() => {
        const nextSrc = inlineImage.getAttribute("src");
        expect(nextSrc).toMatch(/^blob:/);
        expect(nextSrc).not.toBe(firstUrl);
      });
      expect(revokeSpy).not.toHaveBeenCalledWith(firstUrl);

      // Closing the gallery releases the pinned snapshot URL once the dialog exits.
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith(firstUrl));
    } finally {
      view.unmount();
      connection.queryClient.clear();
      revokeSpy.mockRestore();
    }
  });
});

describe("chat file links", () => {
  test("opens an inline backslash path only when complete in a Windows workspace", () => {
    const open = mock<OpenFile>(() => {});
    const path = "src\\main.ts:42";
    const openSpan = `Read \`${path}`;
    const closedSpan = `${openSpan}\``;
    const view = render(withFiles(open, chat(openSpan, true), true));
    expect(view.queryByRole("link", { name: path })).toBeNull();

    view.rerender(withFiles(open, chat(closedSpan, true), true));
    const link = view.getByRole("link", { name: path });
    expect(link.querySelector("svg use")?.getAttribute("href")).toContain("typescript");
    fireEvent.click(link);
    expect(open).toHaveBeenCalledWith(path, link);

    view.rerender(withFiles(open, chat(closedSpan, true)));
    expect(view.queryByRole("link", { name: path })).toBeNull();
  });

  test("links each inline path at its closing backtick and opens the full destination", () => {
    const open = mock<OpenFile>(() => {});
    const path = "apps/api/src/lib/auth.ts:42:3";
    const prefix = `Intro.\n\n- Open \`${path}`;
    const reply = (markdown: string, streaming = true) =>
      withFiles(open, chat(markdown, streaming));
    const view = render(reply(prefix));
    const intro = view.getByText("Intro.");

    expect(view.getByText(path).tagName).toBe("CODE");
    expect(view.queryByRole("link", { name: path })).toBeNull();
    expect(document.querySelector("[data-file-type-icon-sprite]")).toBeNull();

    const partialSecond = `${prefix}\`\n- Then see \`${path}`;
    view.rerender(reply(`${prefix}\``));
    const firstLink = view.getByRole("link", { name: path });
    expect(firstLink.querySelector("code")?.textContent).toBe(path);
    const icon = firstLink.querySelector("svg use");
    expect(icon?.getAttribute("href")).toContain("typescript");
    expect(document.querySelector("[data-file-type-icon-sprite]")).not.toBeNull();
    if (icon) fireEvent.click(icon);
    expect(open).toHaveBeenCalledWith(path, firstLink);

    view.rerender(reply(partialSecond));
    expect(view.getAllByRole("link", { name: path })).toHaveLength(1);
    view.rerender(reply(`${partialSecond}\``));
    const [, secondLink] = view.getAllByRole("link", { name: path });
    expect(secondLink).toBeDefined();
    if (secondLink) fireEvent.keyDown(secondLink, { key: "Enter" });
    expect(open).toHaveBeenLastCalledWith(path, secondLink);

    view.rerender(reply(`${partialSecond}\``, false));
    expect(view.getAllByRole("link", { name: path })).toHaveLength(2);
    expect(view.getByText("Intro.")).toBe(intro);

    const citation = render(withFiles(open, chat(`[Auth](${path})`)));
    expect(citation.getByRole("link", { name: "Auth" }).querySelector("svg use")?.outerHTML).toBe(
      icon?.outerHTML,
    );
  });

  test("keeps ambiguous code and explicit Markdown links as written", () => {
    const view = render(
      chat(
        [
          "`pnpm test` · `GET /api/auth` · `https://example.org/a.ts` · `/api/v1.json`",
          "`../outside.ts` · `src/../outside.ts` · `users.read`",
          "`www.example.org/a.ts` · `./www.example.org/a.ts`",
          "[`src/auth.ts`](https://example.org/a.ts)",
          "```text\n`src/method.ts`\n```",
          "Open `` ./src/auth.ts ``.",
        ].join("\n\n"),
      ),
    );

    expect(view.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "./www.example.org/a.ts",
      "src/auth.ts",
      "./src/auth.ts",
    ]);
    expect(view.getByRole("link", { name: "src/auth.ts" }).getAttribute("href")).toBe(
      "https://example.org/a.ts",
    );
    expect(view.container.querySelector("a a")).toBeNull();
  });

  test("does not link non-file inline code spans such as git ranges and versions", () => {
    const view = render(
      chat(
        [
          "Refactored the branch onto 3 clean commits (`origin/main..HEAD`).",
          "`origin/main...HEAD` · `HTTP/1.1` · `release/1.2.3` · `v1.0/v2.0` · `.../foo.ts`",
        ].join("\n\n"),
      ),
    );

    expect(view.queryAllByRole("link").map((link) => link.textContent)).toEqual([]);
    expect(view.container.querySelectorAll("a[data-file-link-chip]")).toHaveLength(0);
  });

  test("links files with dotfile names, many dots, or digits in the extension", () => {
    const paths = ["src/.env", "src/types/global.d.ts", "data/app.sqlite3", "media/intro.mp4:12"];
    const view = render(chat(paths.map((path) => `\`${path}\``).join(" · ")));

    expect(view.getAllByRole("link").map((link) => link.textContent)).toEqual(paths);
  });

  test("links only the closed occurrences after a late footnote reference", () => {
    const first = "Read `src/a.ts`.";
    const view = render(chat(first, true));
    const definition = `${first}\n\n[^1]: Also see \`src/a.ts\` and \`src/b.ts\`.`;
    view.rerender(chat(definition, true));

    const current = `${definition}\n\nSee [^1]. Then read \`src/a.ts`;
    view.rerender(chat(current, true));

    const links = () =>
      Array.from(view.container.querySelectorAll("a[data-local-link]"), (link) =>
        link.getAttribute("data-local-link"),
      );
    expect(links()).toEqual(["src/a.ts", "src/a.ts", "src/b.ts"]);
    expect(view.container.querySelector("p:nth-of-type(2) code")?.closest("a")).toBeNull();

    view.rerender(chat(`${current}\``, true));
    expect(links()).toEqual(["src/a.ts", "src/a.ts", "src/a.ts", "src/b.ts"]);
    expect(view.container.querySelector("p:nth-of-type(2) code")?.closest("a")).not.toBeNull();
  });

  test.each(["- `\n  src/a.ts\n  ", "> `\n> src/a.ts\n> "])(
    "links an indented path only after the closing backtick in %j",
    (unfinished) => {
      const view = render(chat(unfinished, true));
      expect(view.queryByRole("link", { name: "src/a.ts" })).toBeNull();
      view.rerender(chat(`${unfinished}\``, true));
      expect(view.getByRole("link", { name: "src/a.ts" }).getAttribute("data-local-link")).toBe(
        "src/a.ts",
      );
    },
  );

  test.each([
    {
      label: "apps/web/src/LandingPage.tsx",
      path: "/repo/apps/web/src/LandingPage.tsx",
      visible: "LandingPage.tsx",
    },
    {
      label: "apps/api/__tests__/auth-config.test.ts",
      path: "apps/api/__tests__/auth-config.test.ts",
      visible: "auth-config.test.ts",
    },
    {
      label: "`src/auth-config.ts:42`",
      path: "src/auth-config.ts:42",
      visible: "auth-config.ts:42",
    },
    { label: "**Sign-in** / settings", path: "src/auth-config.ts", visible: "Sign-in / settings" },
  ])("shows $visible and keeps the full link target", ({ label, path, visible }) => {
    const open = mock<OpenFile>(() => {});
    const view = render(withFiles(open, chat(`[${label}](${path})`)));
    const link = view.getByRole("link", { name: visible });

    expect(link.title).toBe(path);
    fireEvent.keyDown(link, { key: "Enter" });
    expect(open).toHaveBeenCalledWith(path, link);
  });

  test.each([
    { name: "a file whose name matches an inherited property", path: "src/constructor" },
    { name: "a long filename", path: `src/${"a".repeat(253)}.ts` },
  ])("shows the generic icon for $name without changing the destination", ({ path }) => {
    const open = mock<OpenFile>(() => {});
    const view = render(withFiles(open, chat(`[file](${path})`)));
    const link = view.getByRole("link", { name: "file" });

    expect(link.querySelector("svg.lucide-file-text")).not.toBeNull();
    fireEvent.click(link);
    expect(open).toHaveBeenCalledWith(path, link);
  });

  test.each([
    "[file](src/a.ts:42)",
    "[`file`](file:///repo/a.ts#L42)",
    "[file][source]\n\n[source]: <src/a b.ts>",
    "[file](src/%E6%96%87.ts)\n\n$x^2$",
    "[file](src/a.ts)\n\n```mermaid\ngraph TD; A-->B;\n```",
  ])("opens %s once per activation", (markdown) => {
    const open = mock<OpenFile>(() => {});
    const view = render(withFiles(open, chat(markdown)));
    const link = view.getByRole("link", { name: "file" });

    expect(link.getAttribute("href")).toBe("#");
    for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) {
      fireEvent.click(link, { [modifier]: true });
    }
    const middle = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
    expect(fireEvent(link, middle)).toBe(false);
    expect(open).not.toHaveBeenCalled();

    expect(fireEvent.click(link)).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(link, { key: "Enter" })).toBe(false);
    fireEvent.keyDown(link, { key: "Enter", repeat: true });
    expect(open).toHaveBeenCalledTimes(2);
  });

  test("opens a streamed link only once it is complete", () => {
    const open = mock<OpenFile>(() => {});
    const prefix = "[Config](config)\n\n[`file`](src/a";
    const view = render(withFiles(open, chat(prefix, true)));

    expect(view.getByRole("link", { name: "Config" })).toBeTruthy();
    expect(view.queryByRole("link", { name: "file" })).toBeNull();
    expect(document.querySelectorAll("[data-file-type-icon-sprite]")).toHaveLength(0);
    view.rerender(withFiles(open, chat(`${prefix}%20b.ts:42)`, true)));
    const link = view.getByRole("link", { name: "file" });
    const icon = link.querySelector('svg[aria-hidden="true"] use');

    expect(icon?.getAttribute("href")).toBe("#file-tree-builtin-typescript");
    expect(document.getElementById("file-tree-builtin-typescript")).not.toBeNull();
    expect(link.querySelector("code")?.textContent).toBe("file");
    expect(link.title).toBe("src/a%20b.ts:42");
    fireEvent.click(icon!);

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("src/a%20b.ts:42", link);
  });

  test("keeps web links on the shell, drops unsafe schemes, and opens file links", () => {
    const openExternal = mock(async (_url: string) => {});
    const openFile = mock<OpenFile>(() => {});
    const view = render(
      withShellPlatform(
        withFiles(
          openFile,
          chat("[web](https://example.com) [unsafe](javascript:42) [file](config) [empty]()"),
        ),
        createShellBridgeFixture({ bridge: { openExternalUrl: openExternal } }),
      ),
    );

    const web = view.getByRole("link", { name: "web" });
    const file = view.getByRole("link", { name: "file" });
    const empty = view.getByRole("link", { name: "empty" });

    expect(web.querySelector("svg")).toBeNull();
    expect(file.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(empty.querySelector("svg")).toBeNull();
    fireEvent.click(web);
    fireEvent.click(view.getByText("unsafe"));
    fireEvent.click(file);
    fireEvent.click(empty);

    expect(openExternal.mock.calls).toEqual([["https://example.com"]]);
    expect(openFile.mock.calls.map(([href]) => href)).toEqual(["config", ""]);
  });

  test("says why a file link cannot open without a worktree", () => {
    const toastError = spyOn(toast, "error").mockImplementation(() => "toast-id");
    try {
      const view = render(chat("[file](src/a.ts)"));
      fireEvent.click(view.getByRole("link", { name: "file" }));

      expect(toastError).toHaveBeenCalledWith("Cannot open file: src/a.ts", {
        description: "The Task's Build Worktree is unavailable.",
      });
    } finally {
      toastError.mockRestore();
    }
  });

  const createSessionLinkFixture = () => {
    const entry = sessionEntryFixture(
      { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-1" },
      "Login decision",
    );
    return {
      link: entry.link,
      connection: sessionDirectoryWorkspaceConnection("ws-1", [entry]),
    };
  };

  test("shows openducktor session links as chips and keeps HTTP session URLs as links", async () => {
    const { link, connection } = createSessionLinkFixture();
    const devServerUrl =
      "http://localhost:57317/sessions?workspace=ws-1&kind=workspace&session=c-1";
    const view = renderView(
      <MemoryRouter>
        <QueryProvider connection={connection}>
          {chat(
            [
              `See [the plan](${link}), ${link}, and (\`${link}\`, delivery \`started\`).`,
              `Not \`see ${link}\`, [\`${link}\`](${devServerUrl} "Dev"), [\`${link}\`][dev], [\`${link}\`][], [\`${link}\`], [Dev server](${devServerUrl}), or ${devServerUrl}.`,
              `\`\`\`\n${link}\n\`\`\``,
              `    \`${link}\``,
              `- \`\`\`\n  \`${link}\`\n  \`\`\``,
              `[dev]: ${devServerUrl}\n[\`${link}\`]: ${devServerUrl}`,
            ].join("\n\n"),
          )}
        </QueryProvider>
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(view.getAllByRole("button", { name: "Open session: Login decision" })).toHaveLength(3),
    );
    expect(view.queryAllByTestId("session-chip")).toHaveLength(3);
    expect(view.container.querySelector("a button")).toBeNull();
    expect(
      Array.from(view.container.querySelectorAll("code"), (code) => code.textContent?.trim()),
    ).toEqual([
      "started",
      `see ${link}`,
      link,
      link,
      link,
      link,
      link,
      `\`${link}\``,
      `\`${link}\``,
    ]);
    expect(
      view.getAllByRole("link").map((anchor) => [anchor.textContent, anchor.getAttribute("href")]),
    ).toEqual([
      [link, devServerUrl],
      [link, devServerUrl],
      [link, devServerUrl],
      [link, devServerUrl],
      ["Dev server", devServerUrl],
      [devServerUrl, devServerUrl],
    ]);
  });

  test("converts a streamed inline-code session link only once its closing backtick arrives", async () => {
    const { link, connection } = createSessionLinkFixture();
    const renderStreamed = (markdown: string) => (
      <MemoryRouter>
        <QueryProvider connection={connection}>{chat(markdown, true)}</QueryProvider>
      </MemoryRouter>
    );

    const view = renderView(renderStreamed(`Check \`${link}`));
    expect(view.queryAllByTestId("session-chip")).toHaveLength(0);
    expect(view.container.querySelector("code")?.textContent).toBe(link);

    view.rerender(renderStreamed(`Check \`${link}\` for its fix`));
    await waitFor(() =>
      expect(view.getByRole("button", { name: "Open session: Login decision" })).toBeTruthy(),
    );
    expect(view.container.querySelector("code")).toBeNull();
  });
});
