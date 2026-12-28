import { useRunners } from "@openducktor/frontend-core/queries/runners";
import {
  type AppPlatform,
  SYSTEM_OPEN_IN_TOOL_KINDS,
  type SystemOpenFileTarget,
  type SystemOpenInToolInfo,
} from "@openducktor/contracts";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { useFileDownloadSupport } from "@openducktor/frontend-core/files/use-file-download-support";
import { FILE_DOWNLOAD_UPDATE_REASON } from "@openducktor/frontend-core/files/file-actions";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { platformQueryOptions } from "@openducktor/frontend-core/queries/system";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { chatLinkedFilePaths } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { getOpenInToolLabel } from "@/components/features/agents/agent-studio-git-panel/open-in-tool-metadata-model";
import { useOpenInTools } from "@/components/features/agents/agent-studio-git-panel/use-open-in-tools";
import { useShellPlatform } from "@/lib/shell-platform";
import { copyWithToast } from "@/lib/use-copy-to-clipboard";
import type { FileActionTarget, FileMenuSource } from "./file-action-target";
import { downloadFile } from "./file-download";

const OUTSIDE_WORKING_DIRECTORY = "The file is outside the working directory.";

/** The file manager that reveals a file on each host platform. */
const FILE_MANAGER_TOOLS = {
  darwin: "finder",
  win32: "explorer",
  linux: "xdg-open",
} as const satisfies Record<AppPlatform, SystemOpenInToolInfo["toolId"]>;

const isEditor = (tool: SystemOpenInToolInfo): boolean =>
  SYSTEM_OPEN_IN_TOOL_KINDS[tool.toolId] === "editor";

/**
 * The editor of `Open in <app>`: the preferred Open In tool when it is an editor, else the first
 * detected editor. The other apps of `Open with` exclude file managers, which only reveal a file.
 */
export const fileOpenTools = (
  tools: readonly SystemOpenInToolInfo[],
  preferredToolId: SystemOpenInToolInfo["toolId"] | undefined,
) => {
  const preferred = tools.find((tool) => tool.toolId === preferredToolId);
  const primary = preferred && isEditor(preferred) ? preferred : (tools.find(isEditor) ?? null);
  const others = tools.filter(
    (tool) =>
      tool.toolId !== primary?.toolId && SYSTEM_OPEN_IN_TOOL_KINDS[tool.toolId] !== "file_manager",
  );
  return { primary, others };
};

/** Runs one action on the file after it resolves. A failed resolve shows its reason. */
const withTarget = async (
  source: FileMenuSource,
  failureTitle: string,
  run: (target: FileActionTarget) => Promise<void>,
): Promise<void> => {
  try {
    await run(source.kind === "file" ? source.target : await source.resolve());
  } catch (cause) {
    toast.error(failureTitle, { description: errorMessage(cause) });
  }
};

/**
 * The items and actions of the file menu. It reads only cached queries and does no file check, so
 * the menu opens at once. The actions act on the saved file on disk, never on an unsaved draft.
 */
export function useFileMenu(source: FileMenuSource) {
  const { remoteConnection, resolveMediaSource } = useShellPlatform();
  // A remote host refuses commands that open an app on its machine.
  const runnerId = source.kind === "file" ? source.target.runnerId : source.runnerId;
  const runner = useRunners().data?.runners.find((row) => row.runnerId === runnerId);
  const opensLocalApps =
    !remoteConnection && runner?.kind === "embedded" && runner.status === "online";
  const host = useHostClient();
  const tools = useOpenInTools({ runnerId, enabled: opensLocalApps });
  // The header of each file tab holds this hook, so it watches only the one setting that it reads.
  const preferredToolId = useQuery({
    ...settingsSnapshotQueryOptions(),
    enabled: opensLocalApps,
    select: (settings) => settings.system.preferredOpenInToolId,
  }).data;
  const platform = useQuery({ ...platformQueryOptions(runnerId), enabled: opensLocalApps });
  const canDownload = useFileDownloadSupport();

  const deleted = source.kind === "file" && source.deleted === true;
  const knownFile = source.kind === "file" ? source.target.file : null;
  const { primary, others } = fileOpenTools(tools.query.data ?? [], preferredToolId);
  const fileManager = platform.data
    ? getOpenInToolLabel(FILE_MANAGER_TOOLS[platform.data])
    : "file manager";

  const open = (target: SystemOpenFileTarget, failureTitle: string): Promise<void> =>
    withTarget(source, failureTitle, (file) =>
      host.systemOpenFile({
        runnerId: file.runnerId,
        filePath: chatLinkedFilePaths(file.file).fullPath,
        target,
      }),
    );

  return {
    /** Open, Open with, and Reveal show only on a local connection and for a file on disk. */
    showsLocalApps: opensLocalApps && !deleted,
    primaryTool: primary,
    otherTools: { ...tools, tools: others },
    revealLabel: `Reveal in ${fileManager}`,
    showsDownload: !deleted,
    downloadDisabledReason: canDownload(knownFile?.access) ? null : FILE_DOWNLOAD_UPDATE_REASON,
    showsRelativePath: knownFile?.access !== "local",
    openInTool: (tool: SystemOpenInToolInfo) => {
      const label = getOpenInToolLabel(tool.toolId);
      return open({ kind: "tool", toolId: tool.toolId }, `Failed to open in ${label}`);
    },
    openWithDefaultApp: () => open({ kind: "default_app" }, "Failed to open with default app"),
    reveal: () => open({ kind: "reveal" }, `Failed to reveal in ${fileManager}`),
    download: () =>
      withTarget(source, "Failed to download", (file) => {
        if (!canDownload(file.file.access)) throw new Error(FILE_DOWNLOAD_UPDATE_REASON);
        return downloadFile(file, { host, resolveMediaSource });
      }),
    copyFileName: () =>
      withTarget(source, "Failed to copy file name", async (file) => {
        await copyWithToast(chatLinkedFilePaths(file.file).fileName, {
          successMessage: "File name copied",
        });
      }),
    copyRelativePath: () =>
      withTarget(source, "Failed to copy relative path", async (file) => {
        const { relativePath } = chatLinkedFilePaths(file.file);
        if (relativePath === null) throw new Error(OUTSIDE_WORKING_DIRECTORY);
        await copyWithToast(relativePath, { successMessage: "Relative path copied" });
      }),
    copyFullPath: () =>
      withTarget(source, "Failed to copy path", async (file) => {
        await copyWithToast(chatLinkedFilePaths(file.file).fullPath, {
          successMessage: "Path copied",
        });
      }),
  };
}

export type FileMenuModel = ReturnType<typeof useFileMenu>;
