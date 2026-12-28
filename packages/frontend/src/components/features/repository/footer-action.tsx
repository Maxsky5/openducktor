import type { LucideIcon } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/**
 * A button beside the main action of a repository form, such as Close or Back. A narrow `actions`
 * container shows only its icon, so that the main action, which names the runner, keeps its label.
 */
export function FooterAction({
  icon: Icon,
  label,
  pending = false,
  ...props
}: Pick<ComponentProps<typeof Button>, "disabled" | "onClick"> & {
  icon: LucideIcon;
  label: string;
  pending?: boolean;
}): ReactElement {
  return (
    <Button
      type="button"
      variant="outline"
      title={label}
      className="@max-lg/actions:w-11"
      aria-busy={pending}
      {...props}
    >
      {pending ? <Spinner className="size-4" /> : <Icon data-icon="inline-start" />}{" "}
      <span className="@max-lg/actions:sr-only">{label}</span>
    </Button>
  );
}
