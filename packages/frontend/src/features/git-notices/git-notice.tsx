import { Check, ChevronDown, Copy, X, type LucideIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineCodeText } from "@/components/ui/inline-code-text";
import { NOTICE_TONES, type NoticeTone } from "@/components/ui/notice-tones";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { useIsClamped } from "@/lib/use-is-clamped";
import { cn } from "@/lib/utils";

type GitNoticeProps = {
  tone: NoticeTone;
  text: string;
  id?: string | undefined;
  testId?: string | undefined;
  className?: string | undefined;
  /** Icon actions that help with the cause, before the actions of the text. */
  actions?: ReactNode;
  /** Hides the notice. Without it, the notice stays until its cause ends. */
  onDismiss?: (() => void) | undefined;
};

/**
 * A notice about Git. Git and server output can be long, so the notice shows three lines and
 * opens the rest on request.
 */
export function GitNotice({
  tone,
  text,
  id,
  testId,
  className,
  actions,
  onDismiss,
}: GitNoticeProps): ReactElement {
  const generatedId = useId();
  const textId = id ?? generatedId;
  const [isExpanded, setExpanded] = useState(false);
  const clamp = useIsClamped(text);
  const { copied, copyToClipboard } = useCopyToClipboard({ errorLogContext: "GitNotice" });
  return (
    <div
      className={cn(
        "flex items-start gap-1 border-b border-border px-3 py-1.5 text-xs",
        NOTICE_TONES[tone],
        className,
      )}
    >
      <p
        ref={clamp.ref}
        id={textId}
        role={tone === "error" ? "alert" : "status"}
        className={cn(
          "min-w-0 flex-1 py-0.5 whitespace-pre-wrap wrap-anywhere",
          isExpanded ? "max-h-48 overflow-y-auto" : "line-clamp-3",
        )}
        data-testid={testId}
      >
        <InlineCodeText text={text} />
      </p>
      {actions}
      {clamp.isClamped || isExpanded ? (
        <GitNoticeButton
          icon={ChevronDown}
          label={isExpanded ? "Show less" : "Show full message"}
          iconClassName={isExpanded ? "rotate-180" : undefined}
          aria-expanded={isExpanded}
          aria-controls={textId}
          onClick={() => setExpanded((current) => !current)}
        />
      ) : null}
      {tone === "error" ? (
        <GitNoticeButton
          icon={copied ? Check : Copy}
          label="Copy message"
          onClick={() => void copyToClipboard(text)}
        />
      ) : null}
      {onDismiss ? <GitNoticeButton icon={X} label="Dismiss" onClick={onDismiss} /> : null}
    </div>
  );
}

/** An icon action of a notice, in the color of the notice. */
export function GitNoticeButton({
  icon: Icon,
  label,
  iconClassName,
  onClick,
  disabled,
  ...aria
}: {
  icon: LucideIcon;
  label: string;
  iconClassName?: string | undefined;
  onClick: () => void;
  disabled?: boolean;
  "aria-expanded"?: boolean;
  "aria-controls"?: string;
}): ReactElement {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-5 shrink-0 text-current hover:bg-current/10 hover:text-current"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      {...aria}
    >
      <Icon className={cn("size-3.5", iconClassName)} />
    </Button>
  );
}
