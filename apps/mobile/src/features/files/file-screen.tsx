import { Stack, useLocalSearchParams } from "expo-router";
import type { ReactElement } from "react";
import { WorkHeaderTitle } from "@/features/work-owner/work-header-title";
import { WorkOwnerScreen } from "@/features/work-owner/work-owner-screen";
import type { CheckedOutWorkOwner } from "@/features/work-owner/work-owner-context";
import { useScreenInView } from "@/navigation/use-screen-in-view";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { canonicalPathQueryOptions } from "@openducktor/frontend-core/queries/git";
import type { ChatFileLink } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { useQuery } from "@tanstack/react-query";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";
import { fileActionTarget } from "@openducktor/frontend-core/files/file-actions";
import { FileMenuButton } from "./file-menu";
import { FileViewer } from "./file-viewer";
import { fileScopeOf, resolveFileScreenLink } from "./file-scope";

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
        const link = resolveFileScreenLink(path, owner.ref.kind, owner.git);
        if (!link) return <LoadingState label="Resolving the task worktree" />;
        if (link.kind === "canonicalize") return <ExternalFile owner={owner} link={link} />;
        return renderFile(owner, link);
      }}
    </WorkOwnerScreen>
  );
}

function ExternalFile({
  owner,
  link,
}: {
  owner: CheckedOutWorkOwner;
  link: Extract<ReturnType<typeof resolveFileScreenLink>, { kind: "canonicalize" }>;
}): ReactElement {
  const resolved = useQuery({
    ...canonicalPathQueryOptions(owner.checkout.runnerId, link.path),
    enabled: useScreenInView(),
    select: link.resolve,
    gcTime: 0,
    retry: false,
  });
  if (resolved.isError)
    return <ErrorState title="Could Not Resolve the File" message={errorMessage(resolved.error)} />;
  if (resolved.isPending || resolved.isFetching) return <LoadingState label="Resolving the file" />;
  return renderFile(owner, resolved.data);
}

function renderFile(owner: CheckedOutWorkOwner, link: ChatFileLink): ReactElement {
  if (link.kind !== "file") {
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
  const target = fileActionTarget(owner.checkout.runnerId, link.file, fileScopeOf(owner)?.session);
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
}
