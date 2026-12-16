import type { RunnerId } from "@openducktor/contracts";
import { normalizePathSeparators, resolveAgainstWorkingDirectory } from "@openducktor/path-support";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { getCachedBase64ImageUrl } from "@/lib/image-object-url";
import type { MarkdownImageProps } from "../task-description-editor/task-description-image-context";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  resolvedPathQueryOptions,
  workspaceImageFileQueryOptions,
} from "@openducktor/frontend-core/queries/filesystem";
import {
  parseChatFileLink,
  resolveChatFileLink,
} from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import type { TaskExecutionSelectedFile } from "./task-execution-file-explorer-model";

export function MarkdownFileImage({
  runnerId,
  file,
  ...image
}: MarkdownImageProps & { runnerId: RunnerId; file: TaskExecutionSelectedFile }) {
  const destination = parseChatFileLink(image.src);
  if (destination.kind !== "path") {
    return (
      <ImageState
        message={
          destination.kind === "invalid"
            ? destination.message
            : "The image path does not name a local file."
        }
      />
    );
  }
  const filePath = normalizePathSeparators(
    resolveAgainstWorkingDirectory(file.rootPath, file.relativePath),
  );
  const directory = filePath.slice(0, filePath.lastIndexOf("/") + 1);
  const path = resolveAgainstWorkingDirectory(directory, destination.path);
  return <LocalImage key={path} runnerId={runnerId} path={path} image={image} />;
}

function LocalImage({
  runnerId,
  path,
  image,
}: {
  runnerId: RunnerId;
  path: string;
  image: MarkdownImageProps;
}) {
  const resolved = useQuery({ ...resolvedPathQueryOptions(runnerId, path), staleTime: 60_000 });
  if (resolved.isError) return <ImageState message={errorMessage(resolved.error)} />;
  if (resolved.isPending) return <ImageState message="Loading image..." />;
  if (resolved.data === null) return <ImageState message={`Image file does not exist: ${path}`} />;
  const link = resolveChatFileLink({ kind: "path", path: resolved.data, absolute: true }, null);
  if (link.kind !== "file")
    return <ImageState message="The image path does not name a local file." />;
  return <ReadImage key={resolved.data} runnerId={runnerId} file={link.file} image={image} />;
}

function ReadImage({
  runnerId,
  file,
  image,
}: {
  runnerId: RunnerId;
  file: TaskExecutionSelectedFile;
  image: MarkdownImageProps;
}) {
  const queryClient = useContext(QueryClientContext);
  const result = useQuery(
    workspaceImageFileQueryOptions(
      runnerId,
      file.rootPath,
      file.relativePath,
      file.access ? { kind: file.access } : undefined,
    ),
  );
  const [failedSource, setFailedSource] = useState<string | null>(null);
  if (result.isError) return <ImageState message={errorMessage(result.error)} />;
  if (result.isPending) return <ImageState message="Loading image..." />;
  if (result.data.kind !== "image")
    return (
      <ImageState
        message={
          result.data.kind === "unsupported"
            ? result.data.message
            : "The linked file is not a supported image."
        }
      />
    );
  const src = getCachedBase64ImageUrl(
    result.data,
    result.data.mime,
    result.data.base64,
    queryClient ? { client: queryClient } : undefined,
  );
  if (failedSource === src)
    return (
      <ImageState message="The image could not be displayed. Check that the file is a supported image." />
    );
  return (
    <img
      {...image}
      src={src}
      width={result.data.width}
      height={result.data.height}
      onError={() => setFailedSource(src)}
    />
  );
}

function ImageState({ message }: { message: string }) {
  return (
    <div
      className="flex min-h-24 items-center justify-center rounded bg-muted/40 px-3 text-sm text-muted-foreground"
      role="status"
    >
      {message}
    </div>
  );
}
