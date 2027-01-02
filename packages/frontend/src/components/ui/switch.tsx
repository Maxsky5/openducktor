import * as SwitchPrimitives from "@radix-ui/react-switch";
import type * as React from "react";
import { cn } from "@/lib/utils";

const track =
  "peer inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-switch-checked data-[state=mixed]:bg-switch-checked/50 data-[state=unchecked]:bg-muted-foreground/25 dark:data-[state=unchecked]:bg-input";
const thumb =
  "pointer-events-none block size-4 rounded-full bg-switch-thumb shadow-lg ring-0 transition-transform data-[state=checked]:translate-x-4 data-[state=mixed]:translate-x-2 data-[state=unchecked]:translate-x-0";

function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitives.Root>) {
  return (
    <SwitchPrimitives.Root className={cn(track, className)} {...props}>
      <SwitchPrimitives.Thumb className={thumb} />
    </SwitchPrimitives.Root>
  );
}

/** For a row that already acts as the switch. A mixed one controls several that differ. */
function SwitchIndicator({ checked }: { checked: boolean | "mixed" }) {
  const state = checked === "mixed" ? "mixed" : checked ? "checked" : "unchecked";
  return (
    <span aria-hidden="true" data-state={state} className={track}>
      <span data-state={state} className={thumb} />
    </span>
  );
}

export { Switch, SwitchIndicator };
