import { resolveChatFilePath } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { Stack, useLocalSearchParams } from "expo-router";
import type { ReactElement } from "react";
import { WorkHeaderTitle } from "@/features/work-owner/work-header-title";
import { WorkOwnerScreen } from "@/features/work-owner/work-owner-screen";
import { EmptyState, LoadingState } from "@/ui/states";
import { fileActionTarget } from "@openducktor/frontend-core/files/file-actions";
import { FileMenuButton } from "./file-menu";
import { FileViewer } from "./file-viewer";
import { fileScopeOf } from "./file-scope";

const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1) || path;

const directoryOf = (path: string): string | null => {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : null;
};

/** One file of the Files view on a phone. Wide screens show it next to the folder. */
export function FileScreen(): ReactElement {
  const { path } = useLocalSearchParams<{ path?: string }>();
  return (
    <WorkOwnerScreen title={path ? fileName(path) : "File"} diffs={false} needsCheckout>
      {(owner) => {
        if (!path) {
          return (
            <EmptyState
              icon="file-question"
              title="Incomplete Link"
              message="It does not name a file. Open the file again from Files."
            />
          );
        }
        const rootPath = owner.git.workingDirectory;
        const link = resolveChatFilePath(
          path,
          rootPath,
          owner.ref.kind === "task" ? "task" : "workspace",
        );
        if (link.kind !== "file") {
          if (!rootPath && owner.git.workingDirectoryPending)
            return <LoadingState label="Resolving the task worktree" />;
          return (
            <EmptyState
              icon="folder-x"
              title="File Unavailable"
              message={
                owner.git.workingDirectoryUnavailableReason ??
                (link.kind === "invalid" ? link.message : "The link does not name a file.")
              }
            />
          );
        }
        const target = fileActionTarget(
          owner.checkout.runnerId,
          link.file,
          fileScopeOf(owner)?.session,
        );
        const { relativePath, access } = target.file;
        return (
          <>
            <Stack.Screen
              options={{
                title: fileName(relativePath),
                headerTitle: () => (
                  <WorkHeaderTitle
                    title={fileName(relativePath)}
                    subtitle={access === "local" ? target.file.rootPath : directoryOf(relativePath)}
                  />
                ),
                headerRight: () => <FileMenuButton target={target} />,
              }}
            />
            <FileViewer target={target} />
          </>
        );
      }}
    </WorkOwnerScreen>
  );
}
