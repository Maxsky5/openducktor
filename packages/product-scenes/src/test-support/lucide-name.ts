// The names of an icon in lucide-react and in the icon set of Lucide, which the mobile app names
// its icons with.
import * as lucide from "lucide-react";
import type { LucideIcon } from "lucide-react";

/** The Lucide name of a lucide-react icon, such as git-pull-request for GitPullRequest. */
export function lucideName(displayName: string | undefined): string {
  return (displayName ?? "").replace(/[a-z0-9](?=[A-Z])/g, "$&-").toLowerCase();
}

/** The lucide-react name of the Lucide icon `name`, such as CircleCheck for circle-check. */
export function componentName(name: string | undefined): string {
  return (name ?? "")
    .split("-")
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join("");
}

/** The names that lucide-react exports `Icon` under, such as CircleHelp and CircleQuestionMark. */
export function exportNames(Icon: LucideIcon): string[] {
  return Object.entries(lucide).flatMap(([name, value]) => (value === Icon ? [name] : []));
}
