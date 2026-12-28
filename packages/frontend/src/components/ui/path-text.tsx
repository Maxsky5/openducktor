import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

/** A path on one line. A long path is cut in the middle, so its start and its last folder show. */
export function PathText({
  path,
  className,
}: {
  path: string;
  className?: string | undefined;
}): ReactElement {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"), 0);
  return (
    <span title={path} className={cn("flex min-w-0", className)}>
      <span className="truncate">{path.slice(0, cut)}</span>
      <span className="max-w-full shrink-0 truncate">{path.slice(cut)}</span>
    </span>
  );
}
