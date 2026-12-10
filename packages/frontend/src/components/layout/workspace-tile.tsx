import type { WorkspaceRecord } from "@openducktor/contracts";
import { type ReactElement, useReducer } from "react";
import {
  isLongTileLabel,
  workspaceTileLabel,
} from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";
import { noColorTileClasses, tileColorFaceStyle } from "@/lib/workspace-tile-styles";
import { cn } from "@/lib/utils";

export type WorkspaceTileSource = Pick<
  WorkspaceRecord,
  "workspaceName" | "abbreviation" | "tileColor" | "iconDataUrl"
>;

type TileSize = {
  face: string;
  image: string;
  /** The text of a label of 1 or 2 characters, and of 3 characters, so it fits without a cut. */
  label: { short: string; long: string };
};

const TILE_SIZES = {
  xs: {
    face: "size-5 rounded-md",
    image: "size-3",
    label: { short: "text-[0.5625rem]", long: "text-[0.4375rem]" },
  },
  sm: { face: "size-8", image: "size-4", label: { short: "text-xs", long: "text-[0.625rem]" } },
  md: { face: "size-9", image: "size-5", label: { short: "text-xs", long: "text-[0.625rem]" } },
  lg: { face: "size-10", image: "size-6", label: { short: "text-xs", long: "text-[0.625rem]" } },
} as const satisfies Record<string, TileSize>;

/** The workspace image, or its abbreviation when it has no readable image. */
function WorkspaceTileContent({
  workspace,
  imageClassName,
  labelClassNames,
}: {
  workspace: WorkspaceTileSource;
  imageClassName: string;
  labelClassNames: TileSize["label"];
}): ReactElement {
  const [failedIconDataUrl, markIconDataUrlFailed] = useReducer(
    (_current: string | null, next: string) => next,
    null,
  );
  const iconDataUrl = workspace.iconDataUrl ?? null;

  if (iconDataUrl && failedIconDataUrl !== iconDataUrl) {
    return (
      <img
        src={iconDataUrl}
        alt=""
        aria-hidden="true"
        className={imageClassName}
        onError={() => {
          markIconDataUrlFailed(iconDataUrl);
        }}
      />
    );
  }

  const label = workspaceTileLabel(workspace.abbreviation, workspace.workspaceName);

  return (
    <span
      className={cn(
        "font-semibold leading-none",
        isLongTileLabel(label) ? labelClassNames.long : labelClassNames.short,
      )}
    >
      {label}
    </span>
  );
}

/** The same workspace face in the rail, session rows, and session cards. */
export function WorkspaceTile({
  workspace,
  size = "sm",
  active = false,
  className,
}: {
  workspace: WorkspaceTileSource;
  size?: keyof typeof TILE_SIZES;
  active?: boolean;
  className?: string;
}): ReactElement {
  const dimensions: TileSize = TILE_SIZES[size];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-lg text-foreground shadow-sm",
        dimensions.face,
        !workspace.tileColor && noColorTileClasses(active),
        className,
      )}
      style={workspace.tileColor ? tileColorFaceStyle(workspace.tileColor) : undefined}
    >
      <WorkspaceTileContent
        workspace={workspace}
        imageClassName={cn(dimensions.image, "rounded-md object-cover")}
        labelClassNames={dimensions.label}
      />
    </span>
  );
}
