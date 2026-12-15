import type { WorkspaceTextFileReadResult } from "@openducktor/contracts";
import { formatFileSize } from "@openducktor/frontend-core/tasks/artifacts/artifact-presentation";
import { QueryClientContext } from "@tanstack/react-query";
import { Scan } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { getCachedBase64ImageUrl } from "@/lib/image-object-url";
import { cn } from "@/lib/utils";
import { PreviewZoom } from "./preview-zoom";

type Size = { width: number; height: number };

const knownDimensionsByResult = new WeakMap<object, Size>();

const initialDimensionsOf = (
  result: Extract<WorkspaceTextFileReadResult, { kind: "image" }>,
): Size | null => {
  if (result.width && result.height) return { width: result.width, height: result.height };
  return knownDimensionsByResult.get(result) ?? null;
};

export function ImageFilePreview({
  result,
}: {
  result: Extract<WorkspaceTextFileReadResult, { kind: "image" }>;
}) {
  const queryClient = useContext(QueryClientContext);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [dimensions, setDimensions] = useState<Size | null>(() => initialDimensionsOf(result));
  const [loaded, setLoaded] = useState(() => initialDimensionsOf(result) !== null);
  const [fitScale, setFitScale] = useState(1);
  const [zoom, setZoom] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  const src = getCachedBase64ImageUrl(
    result,
    result.mime,
    result.base64,
    queryClient ? { client: queryClient } : undefined,
  );

  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || !dimensions) return;
    const fit = () => {
      if (!node.clientWidth || !node.clientHeight) return;
      const next = Math.min(
        1,
        node.clientWidth / dimensions.width,
        node.clientHeight / dimensions.height,
      );
      setFitScale((previous) => (Math.abs(previous - next) < 0.0001 ? previous : next));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [dimensions]);

  const scale = zoom === null ? fitScale : zoom / 100;
  const canPan = scale > fitScale;
  if (failed)
    return (
      <p role="alert" className="p-4 text-sm text-destructive">
        The image could not be displayed. Check that the file is a supported image.
      </p>
    );
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        <span className="min-w-0 flex-1 truncate pl-1 text-xs tabular-nums text-muted-foreground">
          {dimensions && `${dimensions.width} × ${dimensions.height} · `}
          {formatFileSize(result.size)}
        </span>
        <PreviewZoom
          percent={Math.max(1, Math.round(scale * 100))}
          min={10}
          max={800}
          onChange={setZoom}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 aria-pressed:bg-selected-surface"
          title="Fit image"
          aria-label="Fit image"
          aria-pressed={zoom === null}
          onClick={() => setZoom(null)}
        >
          <Scan />
        </Button>
      </div>
      <div className="min-h-0 flex-1 bg-muted/30 p-3">
        <div
          ref={viewport}
          role="region"
          aria-label="Image viewport"
          tabIndex={canPan ? 0 : -1}
          className={cn(
            "flex h-full overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring",
            canPan && "cursor-grab active:cursor-grabbing",
          )}
          onPointerDown={(event) => {
            if (!canPan || event.button !== 0 || event.pointerType !== "mouse") return;
            const node = event.currentTarget;
            drag.current = {
              x: event.clientX + node.scrollLeft,
              y: event.clientY + node.scrollTop,
            };
            node.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!drag.current) return;
            event.currentTarget.scrollLeft = drag.current.x - event.clientX;
            event.currentTarget.scrollTop = drag.current.y - event.clientY;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <img
            src={src}
            alt={result.relativePath}
            width={dimensions?.width}
            height={dimensions?.height}
            draggable={false}
            className="m-auto max-w-none shrink-0 self-start"
            style={
              dimensions
                ? { width: dimensions.width * scale, height: dimensions.height * scale }
                : loaded
                  ? undefined
                  : { opacity: 0 }
            }
            onLoad={({ currentTarget }) => {
              setLoaded(true);
              if (dimensions !== null) return;
              if (currentTarget.naturalWidth > 0 && currentTarget.naturalHeight > 0) {
                const measured = {
                  width: currentTarget.naturalWidth,
                  height: currentTarget.naturalHeight,
                };
                knownDimensionsByResult.set(result, measured);
                setDimensions(measured);
              }
            }}
            onError={() => setFailed(true)}
          />
        </div>
      </div>
    </div>
  );
}
