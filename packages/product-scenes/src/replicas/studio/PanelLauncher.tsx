// The Open a tab launcher of session-panel-launcher.tsx: the file search of file-search.tsx, which
// takes the focus when the tab opens, and one card for each tab kind that a panel can open now, with
// the label and the description of panel-tab-kinds.ts. A New tab shows it. A scene sets `data-hover`
// on the card under the pointer.
import {
  ArrowRight,
  Globe,
  ListTree,
  type LucideIcon,
  MessageSquarePlus,
  Search,
  SquareTerminal,
} from "lucide-react";
import type { ReactElement } from "react";
import "./PanelLauncher.css";

type LaunchKind = { id: string; label: string; description: string; icon: LucideIcon };

/** The placeholder of the file search. */
export const SEARCH_FILES = "Search files";

/** The tab kinds that a panel with its Artifacts, Diffs, and Files tabs can still open. */
export const LAUNCH_KINDS = [
  {
    id: "subagents",
    label: "Subagents",
    description: "Follow the subagents of this session.",
    icon: ListTree,
  },
  {
    id: "terminal",
    label: "Terminal",
    description: "Run commands in a new shell.",
    icon: SquareTerminal,
  },
  { id: "browser", label: "Browser", description: "Open a web page.", icon: Globe },
  {
    id: "side_chat",
    label: "Side chat",
    description: "Ask a side question in a new chat.",
    icon: MessageSquarePlus,
  },
] as const satisfies readonly LaunchKind[];

export function PanelLauncher(): ReactElement {
  return (
    <div className="pl">
      <span className="pl-search">
        <Search />
        <span className="typed" data-typing="" />
        <span className="pl-placeholder">{SEARCH_FILES}</span>
      </span>
      <ul className="pl-grid">
        {LAUNCH_KINDS.map(({ id, label, description, icon: Icon }) => (
          <li className="pl-card" data-launch={id} key={id}>
            <span className="pl-icon">
              <Icon />
            </span>
            <span className="pl-text">
              <span className="pl-label">{label}</span>
              <span className="pl-description">{description}</span>
            </span>
            <ArrowRight className="pl-arrow" />
          </li>
        ))}
      </ul>
    </div>
  );
}
