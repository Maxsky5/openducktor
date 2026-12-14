import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";

const steps = [10, 25, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 600, 800];

export function PreviewZoom({
  percent,
  onChange,
  min = 25,
  max = 400,
}: {
  percent: number;
  onChange: (percent: number) => void;
  min?: number;
  max?: number;
}) {
  const lower = steps.findLast((step) => step < percent && step >= min);
  const higher = steps.find((step) => step > percent && step <= max);
  return (
    <div role="group" aria-label="Zoom" className="flex items-center gap-0.5">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label="Zoom out"
        title="Zoom out"
        disabled={!lower}
        onClick={() => lower && onChange(lower)}
      >
        <Minus />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="h-7 w-14 tabular-nums"
        title="Reset zoom to 100%"
        aria-label={`Zoom ${percent}%. Reset to 100%`}
        onClick={() => onChange(100)}
      >
        {percent}%
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label="Zoom in"
        title="Zoom in"
        disabled={!higher}
        onClick={() => higher && onChange(higher)}
      >
        <Plus />
      </Button>
    </div>
  );
}
