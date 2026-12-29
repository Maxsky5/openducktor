import { describe, expect, mock, test } from "bun:test";
import {
  EXTERNAL_FILE_STREAMS_CAPABILITY,
  FILE_DOWNLOAD_CAPABILITY,
  type SystemOpenFileRequest,
  type SystemOpenInToolInfo,
} from "@openducktor/contracts";
import {
  platformQueryOptions,
  openInToolsQueryOptions,
} from "@openducktor/frontend-core/queries/system";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createSettingsSnapshotFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { createUnavailableShellBridge, type ShellPlatform } from "@/lib/shell-bridge";
import { ShellPlatformContext } from "@/lib/shell-platform";
import { replaceNavigatorClipboard } from "@/test-utils/mock-clipboard";
import { QueryProvider } from "@/test-utils/query-provider";
import type { FileMenuSource } from "./file-action-target";
import { FileMenuItems } from "./file-menu-items";
import { DROPDOWN_FILE_MENU } from "./file-menu-kits";
import { fileOpenTools } from "./use-file-menu";

const tools: SystemOpenInToolInfo[] = [
  { toolId: "finder", iconDataUrl: null },
  { toolId: "terminal", iconDataUrl: null },
  { toolId: "zed", iconDataUrl: null },
  { toolId: "vscode", iconDataUrl: null },
];

const source: FileMenuSource = {
  kind: "file",
  target: { runnerId: TEST_RUNNER_ID, file: { rootPath: "/repo", relativePath: "src/app.tsx" } },
};

const renderMenu = async ({
  menuSource = source,
  remote = false,
  missing,
}: {
  menuSource?: FileMenuSource;
  remote?: boolean;
  missing?: string | undefined;
} = {}) => {
  const opened: SystemOpenFileRequest[] = [];
  const host = createTestHostConnection({
    client: { systemOpenFile: async (request) => void opened.push(request) },
  });
  host.hasCapability = (name) => name !== missing;
  const connection = createTestClientConnection({ host });
  const settings = createSettingsSnapshotFixture();
  connection.queryClient.setQueryData(workspaceQueryKeys.settingsSnapshot(), {
    ...settings,
    system: { ...settings.system, preferredOpenInToolId: "finder" },
  });
  connection.queryClient.setQueryData(openInToolsQueryOptions(TEST_RUNNER_ID).queryKey, tools);
  connection.queryClient.setQueryData(platformQueryOptions(TEST_RUNNER_ID).queryKey, "darwin");
  const localShell = createUnavailableShellBridge();
  const shell: ShellPlatform = remote
    ? {
        ...localShell,
        // SAFETY: the file menu reads only whether a remote connection exists, never its members.
        remoteConnection: {} as NonNullable<ShellPlatform["remoteConnection"]>,
      }
    : localShell;
  const ui: ReactElement = (
    <QueryProvider connection={connection}>
      <ShellPlatformContext value={shell}>
        <DropdownMenu open>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent>
            <FileMenuItems kit={DROPDOWN_FILE_MENU} source={menuSource} />
          </DropdownMenuContent>
        </DropdownMenu>
      </ShellPlatformContext>
    </QueryProvider>
  );
  // The menu places itself after the first render.
  await act(async () => {
    render(ui);
  });
  return { opened, menu: within(screen.getByRole("menu")) };
};

const labels = (menu: Awaited<ReturnType<typeof renderMenu>>["menu"]) =>
  menu.getAllByRole("menuitem").map((item) => item.textContent);

describe("FileMenuItems", () => {
  test("opens the file in the first editor when the preferred tool is a file manager", async () => {
    const { menu, opened } = await renderMenu();

    expect(labels(menu)).toEqual([
      "Open in Zed",
      "Open with",
      "Open with default app",
      "Reveal in Finder",
      "Download",
      "Copy file name",
      "Copy relative path",
      "Copy full path",
    ]);
    await act(async () => {
      fireEvent.click(menu.getByRole("menuitem", { name: "Open in Zed" }));
    });
    expect(opened).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        filePath: "/repo/src/app.tsx",
        target: { kind: "tool", toolId: "zed" },
      },
    ]);
  });

  test("hides the app items remotely and explains a download that the host cannot run", async () => {
    const { menu } = await renderMenu({ remote: true, missing: FILE_DOWNLOAD_CAPABILITY });

    expect(labels(menu)).toEqual([
      "DownloadUpdate OpenDucktor on the host to download files.",
      "Copy file name",
      "Copy relative path",
      "Copy full path",
    ]);
    expect(
      menu.getByRole("menuitem", { name: /Download/ }).getAttribute("data-disabled"),
    ).not.toBeNull();
  });

  test.each([true, false])("external download support (%s)", async (supported) => {
    const { menu } = await renderMenu({
      remote: true,
      missing: supported ? undefined : EXTERNAL_FILE_STREAMS_CAPABILITY,
      menuSource: {
        kind: "file",
        target: {
          runnerId: TEST_RUNNER_ID,
          file: { rootPath: "/exports", relativePath: "story.jpg", access: "local" },
          scope: { kind: "local" },
        },
      },
    });
    expect(labels(menu)).toEqual([
      supported ? "Download" : "DownloadUpdate OpenDucktor on the host to download files.",
      "Copy file name",
      "Copy full path",
    ]);
    expect(menu.getByRole("menuitem", { name: /Download/ }).hasAttribute("data-disabled")).toBe(
      !supported,
    );
  });

  test("offers only the copy items of a deleted file", async () => {
    const deleted = await renderMenu({ menuSource: { ...source, deleted: true } });
    expect(labels(deleted.menu)).toEqual([
      "Copy file name",
      "Copy relative path",
      "Copy full path",
    ]);
  });

  test("copies nothing as a relative path for a linked file outside the working directory", async () => {
    const writes = mock(async (_value: string) => {});
    const restoreClipboard = replaceNavigatorClipboard(writes);
    const { menu } = await renderMenu({
      menuSource: {
        kind: "link",
        runnerId: TEST_RUNNER_ID,
        resolve: async () => ({
          runnerId: TEST_RUNNER_ID,
          file: { rootPath: "/tmp", relativePath: "shot.png", access: "local" },
        }),
      },
    });

    await act(async () => {
      fireEvent.click(menu.getByRole("menuitem", { name: "Copy relative path" }));
    });
    restoreClipboard();
    expect(writes).not.toHaveBeenCalled();
  });
});

describe("fileOpenTools", () => {
  test("prefers the preferred editor, and leaves file managers out of Open with", () => {
    expect(fileOpenTools(tools, "vscode")).toEqual({
      primary: { toolId: "vscode", iconDataUrl: null },
      others: [
        { toolId: "terminal", iconDataUrl: null },
        { toolId: "zed", iconDataUrl: null },
      ],
    });
    expect(fileOpenTools(tools.slice(0, 2), "finder")).toEqual({
      primary: null,
      others: [{ toolId: "terminal", iconDataUrl: null }],
    });
  });
});
