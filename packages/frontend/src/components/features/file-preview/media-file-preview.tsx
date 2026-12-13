import { useShellPlatform } from "@/lib/shell-platform";
import type { WorkspaceTextFileReadResult } from "@openducktor/contracts";
import { formatFileSize } from "@openducktor/frontend-core/tasks/artifacts/artifact-presentation";
import { AudioLines } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

type MediaFile = Extract<WorkspaceTextFileReadResult, { kind: "media" }>;

export function MediaFilePreview({ result, active }: { result: MediaFile; active: boolean }) {
  const player = useRef<HTMLMediaElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [resolution, setResolution] = useState("");
  const { mime, streamId, relativePath, size } = result;
  const { resolveMediaSource } = useShellPlatform();
  const video = mime.startsWith("video/");
  useEffect(() => {
    const node = player.current;
    if (!node || failed || !streamId) return;
    let disposed = false;
    void resolveMediaSource(streamId).then(
      ({ src, crossOrigin }) => {
        if (disposed) return;
        node.crossOrigin = crossOrigin;
        node.src = src;
      },
      () => {
        if (!disposed) setFailed(true);
      },
    );
    return () => {
      disposed = true;
      node.removeAttribute("src");
      node.load();
    };
  }, [streamId, resolveMediaSource, failed]);

  useLayoutEffect(() => {
    if (!active) return;
    const node = player.current;
    return () => node?.pause();
  }, [active]);

  if (!streamId)
    return (
      <p role="alert" className="p-4 text-sm text-destructive">
        Update the host and reopen this media preview.
      </p>
    );
  if (failed)
    return (
      <p role="alert" className="p-4 text-sm text-destructive">
        Cannot play this {video ? "video" : "audio file"}. Reopen the file. Check the host
        connection and the codec if playback still fails.
      </p>
    );

  const Player = video ? "video" : "audio";
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-muted/30 p-3">
      {!video && (
        <AudioLines
          aria-hidden
          className="size-12 shrink text-muted-foreground"
          strokeWidth={1.5}
        />
      )}
      <Player
        ref={(node) => {
          player.current = node;
        }}
        controls
        playsInline={video}
        preload="metadata"
        aria-label={relativePath}
        className={video ? "min-h-0 max-w-full rounded-md" : "w-full max-w-md shrink-0"}
        onError={() => setFailed(true)}
        onLoadedMetadata={({ currentTarget }) => {
          if (currentTarget instanceof HTMLVideoElement)
            setResolution(`${currentTarget.videoWidth} × ${currentTarget.videoHeight} · `);
        }}
      />
      <span className="text-xs tabular-nums text-muted-foreground">
        {resolution}
        {mime} · {formatFileSize(size)}
      </span>
    </div>
  );
}
