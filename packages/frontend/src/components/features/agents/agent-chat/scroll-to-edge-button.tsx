import { ArrowDown, ArrowUp } from "lucide-react";
import { memo, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const EDGES = {
  top: { Icon: ArrowUp, positionClassName: "top-2", surfaceClassName: "bg-panel" },
  bottom: { Icon: ArrowDown, positionClassName: "bottom-6", surfaceClassName: "bg-card" },
};

type ScrollToEdgeButtonProps = {
  edge: "top" | "bottom";
  onClick: () => void;
  visible: boolean;
};

export const ScrollToEdgeButton = memo(function ScrollToEdgeButton({
  edge,
  onClick,
  visible,
}: ScrollToEdgeButtonProps): ReactElement {
  const { Icon, positionClassName, surfaceClassName } = EDGES[edge];
  return (
    <div
      inert={!visible}
      className={cn(
        "pointer-events-none absolute left-1/2 z-20 -translate-x-1/2 transition-opacity duration-200",
        positionClassName,
        visible && "pointer-events-auto opacity-100",
        !visible && "opacity-0",
      )}
    >
      <Button
        type="button"
        size="icon"
        variant="outline"
        className={cn(
          "size-9 rounded-full border-border text-muted-foreground shadow-md hover:bg-accent hover:text-foreground",
          surfaceClassName,
        )}
        onClick={onClick}
        aria-label={`Scroll to ${edge}`}
      >
        <Icon className="size-4" />
      </Button>
    </div>
  );
});
