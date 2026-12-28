// A model that a message mentions with @, from ModelMention of agent-chat-model-mention.tsx: the
// icon of its runtime and its name in bold, in the line of the text. It looks the same in the
// draft and in the sent message.
import type { ComponentProps, ReactElement } from "react";
import { modelName, type ModelRef } from "../../sample/models";
import { RuntimeIcon } from "../ui/RuntimeIcon";
import "./ModelMention.css";

type ModelMentionProps = Omit<ComponentProps<"span">, "className" | "children"> & {
  target: ModelRef;
};

export function ModelMention({ target, ...attributes }: ModelMentionProps): ReactElement {
  return (
    <span className="model-mention" {...attributes}>
      <RuntimeIcon kind={target.runtime} />
      <span>{modelName(target)}</span>
    </span>
  );
}
