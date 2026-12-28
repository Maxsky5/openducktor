// The session of a side chat or of a subagent in a tab of the right panel, from
// session-child-view.tsx: the bar with the actions of the session, and the chat with its own
// composer. A side chat has Mention in parent and Side chat actions, and a subagent has Run
// details. A side chat that starts shows Starting side chat until the runtime has forked the
// parent session. The two scenes of child sessions share it. child-session.ts moves it.
import { AtSign, Ellipsis, Link2, ListChecks, LoaderCircle } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import type { Session } from "../../sample/sessions";
import type { KeyLabels } from "../keys";
import { Button } from "../ui/Button";
import { Thread } from "../transcript/Thread";
import { ChatColumn } from "./ChatColumn";
import { Composer } from "./Composer";
import { composerHints } from "./composer-hints";
import { SessionDetailsIcon } from "./SessionHeader";
import "./ChildSession.css";

/** The words of the panel. The label is SIDE_CHAT_MENTION of workspace-session-menu.ts. */
export const CHILD_LABELS = {
  mention: "Mention in parent",
  mentionTip: "Insert a reference to this side chat in the parent draft.",
  runDetails: "Run details",
  starting: "Starting side chat",
  startingHint: "Preparing context from the parent conversation…",
} as const;

type ChildSessionProps = {
  kind: "side_chat" | "subagent";
  session: Session;
  keys: KeyLabels;
  /** The rows of the chat. */
  children: ReactNode;
};

function ChildBar({ kind }: Pick<ChildSessionProps, "kind">): ReactElement {
  return (
    <div className="cs-bar">
      {kind === "subagent" ? (
        <Button variant="ghost" size="xs">
          <ListChecks />
          {CHILD_LABELS.runDetails}
        </Button>
      ) : (
        <Button variant="ghost" size="xs" className="cs-mention" data-mention-parent="">
          <AtSign />
          {CHILD_LABELS.mention}
        </Button>
      )}
      <span className="cs-tool">
        <Link2 />
      </span>
      <span className="cs-tool">
        <SessionDetailsIcon />
      </span>
      {kind === "side_chat" && (
        <span className="cs-tool">
          <Ellipsis />
        </span>
      )}
    </div>
  );
}

/**
 * The placeholder of the composer of a subagent. The host sends its text as it is, so the composer
 * offers no commands.
 */
function subagentHints(runtime: Session["runtime"]): string {
  return composerHints(runtime)
    .split("; ")
    .filter((hint) => !hint.startsWith("/"))
    .join("; ");
}

export function ChildSession({ kind, session, keys, children }: ChildSessionProps): ReactElement {
  return (
    <div className="cs" data-child={kind} data-runtime={session.runtime}>
      {kind === "side_chat" && (
        <div className="cs-starting" hidden data-child-starting="">
          <LoaderCircle className="i20 spin" />
          <b>{CHILD_LABELS.starting}</b>
          <span>{CHILD_LABELS.startingHint}</span>
        </div>
      )}
      <div className="cs-session" data-child-session="">
        <ChildBar kind={kind} />
        <ChatColumn className="cs-chat">
          <Thread>{children}</Thread>
          <Composer
            session={session}
            keys={keys}
            hints={kind === "subagent" ? subagentHints(session.runtime) : undefined}
          />
        </ChatColumn>
      </div>
    </div>
  );
}
