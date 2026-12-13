import {
  Check,
  ChevronDown,
  Monitor,
  MoveHorizontal,
  RotateCw,
  Smartphone,
  Tablet,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PreviewZoom } from "./preview-zoom";

const viewports = [
  { label: "Responsive", width: null, Icon: MoveHorizontal },
  { label: "Phone", width: 390, Icon: Smartphone },
  { label: "Tablet", width: 768, Icon: Tablet },
  { label: "Desktop", width: 1280, Icon: Monitor },
] as const;

export function HtmlPreviewViewport({ children }: { children: ReactNode }) {
  const [viewport, setViewport] = useState<(typeof viewports)[number]>(viewports[0]);
  const [percent, setPercent] = useState(100);
  const [generation, setGeneration] = useState(0);
  const scale = percent / 100;
  const { width, Icon } = viewport;
  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-border px-2 py-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 gap-1.5"
              aria-label={`Preview width: ${viewport.label}`}
            >
              <Icon />
              <span className="hidden @min-[320px]:inline">
                {width ? `${width} px` : viewport.label}
              </span>
              <ChevronDown className="size-3 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {viewports.map((option) => (
              <DropdownMenuItem key={option.label} onSelect={() => setViewport(option)}>
                <option.Icon />
                {option.label}
                <span className="ml-auto text-xs text-muted-foreground">
                  {option.width ? `${option.width} px` : "Auto"}
                </span>
                {viewport === option ? <Check /> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <PreviewZoom percent={percent} onChange={setPercent} />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7"
          title="Reload preview"
          aria-label="Reload preview"
          onClick={() => setGeneration((value) => value + 1)}
        >
          <RotateCw />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-muted/40">
        <div
          className="mx-auto h-full overflow-hidden"
          style={{ width: width ? width * scale : "100%" }}
        >
          <div
            key={generation}
            className="flex origin-top-left flex-col"
            style={{
              width: width ?? `${100 / scale}%`,
              height: `${100 / scale}%`,
              transform: `scale(${scale})`,
            }}
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
