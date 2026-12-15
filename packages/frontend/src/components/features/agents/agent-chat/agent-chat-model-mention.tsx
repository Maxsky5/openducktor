import { type ModelTarget, modelMentionLabel } from "@openducktor/contracts";
import { use } from "react";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import type { SessionChipDisplay } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import {
  MODEL_UNAVAILABLE_GUIDANCE,
  useModelMentionDisplay,
} from "@openducktor/frontend-core/sessions/composer/model-mentions";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentRuntimeIcon } from "../agent-runtime-icon";
import { ModelMentionScopeContext } from "./agent-chat-model-mention-context";

type MentionProps = { target: ModelTarget; compact?: boolean };

export function MessageModelMention(props: MentionProps) {
  const scope = use(ModelMentionScopeContext);
  return scope?.modelCheckout ? (
    <CheckedModelMention {...props} scope={scope} />
  ) : (
    <ModelMention {...props} />
  );
}

function CheckedModelMention({ scope, ...props }: MentionProps & { scope: SessionMentionScope }) {
  const display = useModelMentionDisplay(scope, props.target);
  return <ModelMention {...props} display={display} />;
}

export function ModelMention({
  target,
  segmentId,
  compact,
  display,
}: MentionProps & {
  segmentId?: string;
  display?: SessionChipDisplay | undefined;
}) {
  const unavailable = display?.unavailable;
  const label = modelMentionLabel(target);
  const description = unavailable ? `${label}. ${MODEL_UNAVAILABLE_GUIDANCE}` : label;
  const mention = (
    <span
      contentEditable={false}
      data-chip-segment-id={segmentId}
      data-segment-id={segmentId}
      data-model-mention={segmentId}
      data-model-label={display?.label}
      data-model-unavailable={unavailable || undefined}
      data-chip-tooltip={segmentId ? description : undefined}
      tabIndex={0}
      aria-label={description}
      className={cn(
        "group/model inline-flex w-max items-baseline gap-1 text-sm leading-[inherit] font-bold focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        unavailable ? "text-warning-muted" : "text-transcript-file-link-foreground",
        // The editor keeps a one-pixel caret position on each side of the mention.
        segmentId ? "max-w-[calc(100%-2px)] align-middle" : "max-w-full cursor-help",
        compact && "text-xs",
      )}
    >
      <AgentRuntimeIcon runtimeKind={target.runtimeKind} className="h-[1lh] w-[1em] self-start" />
      <span className="min-w-0 text-balance wrap-anywhere whitespace-normal underline-offset-2 group-hover/model:underline">
        {unavailable ? "Unavailable · " : null}
        {display?.label ?? target.modelId}
      </span>
    </span>
  );
  if (segmentId) return mention;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{mention}</TooltipTrigger>
        <TooltipContent
          collisionPadding={8}
          className="max-w-[min(20rem,calc(100vw-1rem))] wrap-anywhere"
        >
          {description}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
