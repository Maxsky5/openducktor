import { Check, Copy } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";

export function ErrorNote({ children }: { children: ReactNode }): ReactElement {
  return (
    <p
      role="alert"
      className="min-w-0 break-words rounded-md border border-destructive-border bg-destructive-surface p-3 text-xs text-destructive-surface-foreground"
    >
      {children}
    </p>
  );
}

/** The one-time code of a browser sign-in, with its copy button. */
export function DeviceCodeBox({
  userCode,
  disabled = false,
  errorLogContext,
}: {
  userCode: string;
  disabled?: boolean;
  errorLogContext: string;
}): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard({
    successMessage: "Sign-in code copied",
    errorLogContext,
  });
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-border bg-well-30 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <p className="text-xs text-muted-foreground">One-time code</p>
        <p className="break-all font-mono text-base font-semibold tracking-wide text-foreground">
          {userCode}
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => void copyToClipboard(userCode)}
      >
        {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
        {copied ? "Copied" : "Copy code"}
      </Button>
    </div>
  );
}
