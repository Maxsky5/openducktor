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
  children: ReactNode;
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
        <DialogHeader className="border-b border-border px-4 py-4 sm:px-5">
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
          {description && (
            <DialogDescription className="wrap-anywhere">{description}</DialogDescription>
          )}
        </DialogHeader>
        <DialogBody className="min-h-0 overflow-y-auto p-4 sm:px-5">
          <fieldset disabled={locked} className="grid min-w-0 gap-4">
            {children}
          </fieldset>
          {error && (
            <p role="alert" className="mt-3 wrap-anywhere text-sm text-destructive">
              {error}
            </p>
          )}
        </DialogBody>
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
