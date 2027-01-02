import { Save, X, type LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

type Props = Pick<
  ComponentProps<typeof DialogContent>,
  "ref" | "onCloseAutoFocus" | "className"
> & {
  title: string;
  description?: string;
  children?: ReactNode;
  error?: string | undefined;
  pending: boolean;
  disabled?: boolean;
  canSubmit?: boolean;
  submitLabel: string;
  destructiveIcon?: LucideIcon | undefined;
  onSubmit: () => void;
};

export function SettingsDialogForm({
  title,
  description,
  children,
  error,
  pending,
  disabled = false,
  canSubmit = true,
  submitLabel,
  destructiveIcon,
  onSubmit,
  className,
  ...content
}: Props) {
  const Icon = destructiveIcon ?? Save;
  const locked = pending || disabled;
  const hasBody = !!children || !!error;
  return (
    <DialogContent
      {...content}
      {...(!description && { "aria-describedby": undefined })}
      closeButton={null}
      className={cn("max-w-md overflow-hidden p-0", className)}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          if (!locked && canSubmit) onSubmit();
        }}
      >
        <DialogHeader className={cn("px-4 py-4 sm:px-5", hasBody && "border-b border-border")}>
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
          {description && (
            <DialogDescription className="wrap-anywhere">{description}</DialogDescription>
          )}
        </DialogHeader>
        {hasBody && (
          <DialogBody className="grid min-h-0 gap-3 overflow-y-auto p-4 sm:px-5">
            {children && (
              <fieldset disabled={locked} className="grid min-w-0 gap-4">
                {children}
              </fieldset>
            )}
            {error && (
              <p role="alert" className="wrap-anywhere text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogBody>
        )}
        <DialogFooter className="mt-0 flex-row flex-wrap border-t border-border p-4 sm:px-5 max-sm:[&_button]:px-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={pending}>
              <X /> Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            variant={destructiveIcon ? "destructive" : "default"}
            disabled={locked || !canSubmit}
            aria-busy={pending}
          >
            {pending ? <Spinner className="size-4" /> : <Icon />} {submitLabel}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
