import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const segmentedControlRootVariants = cva("inline-flex items-center bg-segmented-track p-1", {
  variants: {
    size: {
      sm: "h-9 gap-1",
      md: "h-10 gap-2 rounded-lg",
      lg: "min-h-11 gap-2 rounded-xl bg-segmented-track/70",
    },
  },
  defaultVariants: {
    size: "md",
  },
});

const segmentedControlItemVariants = cva(
  "inline-flex items-center justify-center font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      grow: {
        fill: "flex-1",
        hug: "",
      },
      size: {
        xs: "h-6 rounded-md px-2 text-[11px]",
        sm: "h-7 rounded-sm px-3 text-xs",
        md: "h-8 rounded-md px-3 text-sm",
        lg: "h-9 rounded-lg px-3 text-sm",
      },
      active: {
        true: "bg-selected-control text-selected-control-foreground shadow-sm hover:bg-selected-control/90",
        false: "text-muted-foreground hover:bg-background hover:text-foreground",
      },
    },
    defaultVariants: {
      grow: "fill",
      size: "md",
      active: false,
    },
  },
);

type SegmentedControlRootProps = React.ComponentProps<"div"> &
  VariantProps<typeof segmentedControlRootVariants>;

export function SegmentedControlRoot({
  className,
  role = "group",
  size,
  ...props
}: SegmentedControlRootProps) {
  return (
    <div role={role} className={cn(segmentedControlRootVariants({ size }), className)} {...props} />
  );
}

type SegmentedControlItemProps = React.ComponentProps<"button"> &
  Omit<VariantProps<typeof segmentedControlItemVariants>, "active"> & {
    active: boolean;
    inactiveClassName?: string | undefined;
  };

export function SegmentedControlItem({
  active,
  className,
  inactiveClassName,
  grow,
  role,
  size,
  type = "button",
  ...props
}: SegmentedControlItemProps) {
  return (
    <button
      type={type}
      role={role}
      className={cn(
        segmentedControlItemVariants({ grow, size, active }),
        !active && inactiveClassName,
        className,
      )}
      {...(role === "tab" ? { "aria-selected": active } : { "aria-pressed": active })}
      {...props}
    />
  );
}
