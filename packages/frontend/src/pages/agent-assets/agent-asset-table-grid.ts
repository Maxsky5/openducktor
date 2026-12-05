import type { RuntimeKind } from "@openducktor/contracts";
import type { CSSProperties } from "react";

export const GRID = "grid gap-x-3";

export const gridColumns = (runtimes: readonly RuntimeKind[]): CSSProperties => ({
  gridTemplateColumns: `minmax(10rem, 3fr) repeat(${runtimes.length}, minmax(3.5rem, 1fr))`,
});
