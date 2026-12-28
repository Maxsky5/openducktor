// A chip that mentions a session in a draft and in a sent message, from
// agent-chat-session-chip-markup.ts and buildComposerSessionMentionChipMarkup of
// agent-chat-composer-chip-markup.ts: an indigo chip with the runtime of the session and its title.
import type { ComponentProps, ReactElement } from "react";
import type { RuntimeKind } from "../../sample/models";
import { RuntimeIcon } from "../ui/RuntimeIcon";
import "./SessionChip.css";

type SessionChipProps = Omit<ComponentProps<"span">, "className" | "children"> & {
  runtime: RuntimeKind;
  title: string;
};

export function SessionChip({ runtime, title, ...attributes }: SessionChipProps): ReactElement {
  return (
    <span className="session-chip" {...attributes}>
      <RuntimeIcon kind={runtime} />
      <span>{title}</span>
    </span>
  );
}
